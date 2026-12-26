// TurfScope address search helpers: clean up what people type or paste, read the answers from
// the address services, and sort them into exact matches and close matches.
// Plain script: defines window.TurfSearch (npm test loads it too).
(function (root) {
  'use strict';

  // Pasted addresses (Apple Maps, Contacts, texts) carry line breaks, non-breaking spaces and
  // invisible direction marks; they look fine on screen but the locator can't match them.
  function cleanAddress(text) {
    return String(text || '')
      .normalize('NFKC')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')   // invisible marks
      .replace(/[\r\n\t\u00A0\u2028\u2029]+/g, ', ')                     // line breaks and odd spaces → separators
      .replace(/[\u2010-\u2015]/g, '-')                                  // fancy dashes in Queens house numbers
      .replace(/\s*,\s*(,\s*)+/g, ', ')
      .replace(/(?:,\s*|\s+)(united states( of america)?|u\.?s\.?a?\.?)\s*$/i, '') // trailing country (a separate word, so “Columbus” is safe)
      .replace(/\s+/g, ' ')
      .replace(/^[\s,]+|[\s,]+$/g, '');
  }

  // What to try, in order, until a locator finds something:
  //   1. the whole cleaned address (adds ", NY" if no state is given)
  //   2. without the ZIP
  //   3. just house number + street, anywhere in the turf area
  function searchVariants(text) {
    const full = cleanAddress(text);
    if (!full) return [];
    const withState = (s) => (/\bNY\b|\bNew York\b/i.test(s) ? s : `${s}, NY`);
    const noZip = full.replace(/\s*\b\d{5}(-\d{4})?\b\s*$/, '').replace(/[\s,]+$/, '');
    const street = full.split(',')[0].trim();
    const out = [withState(full), withState(noZip), `${street}, NY`];
    return [...new Set(out.filter((s) => s.replace(/, NY$/, '').length >= 4))];
  }

  // The house number at the start of an address ("134-20", "45", "12A"), dashes ignored so
  // "134-20" and "13420" compare equal. null when there isn't one.
  function houseNumber(text) {
    const m = String(text || '').trim().match(/^(\d+(?:\s*-\s*\d+)?[A-Z]?)\b/i);
    return m ? m[1].replace(/[\s-]/g, '').toUpperCase() : null;
  }

  // What the rep typed: house number, town (the part after the first comma) and ZIP.
  function typedParts(text) {
    const full = cleanAddress(text);
    const zipM = full.match(/\b(\d{5})(?:-\d{4})?\s*$/);
    const segs = full.split(',').map((s) => s.trim());
    const town = (segs[1] || '').replace(/\b(NY|New York)\b/gi, '').replace(/\b\d{5}(-\d{4})?\b/g, '').replace(/\s+/g, ' ').trim();
    return { number: houseNumber(full), town: town || null, zip: zipM ? zipM[1] : null };
  }

  // NYC GeoSearch answers in GeoJSON. Turn it into the shape the ArcGIS locators give:
  // { address, location: { x: lon, y: lat }, score 0-100 }, plus `place` (its ZIP and place
  // names) because it only knows NYC: a Long Island address can match a lookalike NYC street.
  function fromGeoSearch(json) {
    return ((json && json.features) || []).filter((f) => f && f.geometry && Array.isArray(f.geometry.coordinates))
      .map((f) => {
        const p = f.properties || {};
        const zip = p.postalcode ? ` ${p.postalcode}` : '';
        const place = p.locality || p.borough || '';
        const address = p.name && place ? `${p.name}, ${place}, NY${zip}` : (p.label || p.name || '');
        return { address, location: { x: f.geometry.coordinates[0], y: f.geometry.coordinates[1] },
          score: Math.round((p.confidence == null ? 0 : p.confidence) * 100),
          place: { zip: p.postalcode || null, names: [p.locality, p.borough, p.neighbourhood].filter(Boolean) } };
      })
      .filter((c) => c.address);
  }

  // Answers that are a street, a ZIP or a town, not a house.
  const NOT_A_HOUSE = new Set(['StreetName', 'StreetMidBlock', 'Postal', 'PostalExt', 'PostalLoc', 'Locality', 'POI', 'District', 'Region', 'Zone', 'StreetInt']);

  // How close an answer is to what was typed:
  //   exact  - same house number (and, for GeoSearch, the right town or ZIP)
  //   nearby - a different house number on that street
  //   street - only the street or area, no house
  //   null   - drop it (GeoSearch in a different ZIP than the one typed)
  function classify(c, typed) {
    const t = typeof typed === 'string' ? typedParts(typed) : typed;
    if (c.place && t.zip && c.place.zip && c.place.zip !== t.zip) return null;
    const cn = houseNumber(c.address);
    if ((c.addrType && NOT_A_HOUSE.has(c.addrType)) || !cn) return 'street';
    if (!t.number) return 'exact';
    if (cn !== t.number) return 'nearby';
    if (c.place) {
      const placeOk = t.zip ? c.place.zip === t.zip
        : t.town ? c.place.names.some((n) => n.toLowerCase() === t.town.toLowerCase()) : false;
      return placeOk ? 'exact' : 'nearby';
    }
    return 'exact';
  }

  const KIND_ORDER = { exact: 0, nearby: 1, street: 2 };
  // Label each answer, drop repeats (same address text), best first: exact, then nearby, then street.
  function rankCandidates(cands, typed) {
    const t = typeof typed === 'string' ? typedParts(typed) : typed;
    const seen = new Set();
    return (cands || [])
      .map((c) => ({ ...c, kind: classify(c, t) }))
      .filter((c) => c.kind && c.location)
      .sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.score - a.score)
      .filter((c) => { const k = c.address.toLowerCase().replace(/\s+/g, ' '); if (seen.has(k)) return false; seen.add(k); return true; });
  }

  // Jump straight to the house only when there is one clear exact match; otherwise show the list.
  function pickOne(ranked) {
    const ex = (ranked || []).filter((c) => c.kind === 'exact');
    if (ex.length === 1) return ex[0];
    if (ex.length > 1 && ex[0].score === 100 && ex[1].score < 100) return ex[0];
    return null;
  }

  // ---------- Reverse lookup: the address of a spot (door pins) ----------
  // sources.json → geocoder.reverse, tried in order. Only a house number counts, and only within
  // max_metres of the spot; otherwise the rep types the address.
  const metresBetween = (lat1, lon1, lat2, lon2) => {
    const r = Math.PI / 180, x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
    return Math.sqrt(x * x + y * y) * 6371000;
  };
  function reverseUrl(sv, lat, lon) {
    if (sv.type === 'geosearch') return `${sv.url}?${new URLSearchParams({ 'point.lat': String(lat), 'point.lon': String(lon), size: '1', layers: 'address' })}`;
    const params = new URLSearchParams({ location: JSON.stringify({ x: lon, y: lat, spatialReference: { wkid: 4326 } }), outSR: '4326', f: 'json', forStorage: 'false' });
    if (sv.key) params.set('token', sv.key);
    return `${sv.url}?${params}`;
  }
  // { address, metres } or null.
  function fromReverse(sv, json, lat, lon) {
    const max = sv.max_metres || 40;
    let address = null, at = null;
    if (sv.type === 'geosearch') {
      const c = fromGeoSearch(json)[0];
      if (c) { address = c.address; at = c.location; }
    } else if (json && json.address && json.location) {
      const a = json.address;
      if (a.Addr_type && NOT_A_HOUSE.has(a.Addr_type)) return null;
      address = (a.Match_addr || a.LongLabel || a.Address || '').replace(/, USA$/, '').replace(/, (\d{5})$/, ' $1');
      at = json.location;
    }
    if (!address || !at || !houseNumber(address)) return null;
    const m = metresBetween(lat, lon, at.y, at.x);
    return m <= max ? { address: address.slice(0, 100), metres: Math.round(m) } : null;
  }

  root.TurfSearch = { cleanAddress, searchVariants, houseNumber, typedParts, fromGeoSearch, classify, rankCandidates, pickOne, reverseUrl, fromReverse };
})(typeof window !== 'undefined' ? window : globalThis);
