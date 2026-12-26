// TurfScope door pins and turf cuts: small pure helpers (no map, no network).
// Plain script: defines window.TurfCut (npm test loads it too).
//
// A shape is a list of [lat, lon] corners, the way supabase/018 stores a turf cut.
(function (root) {
  'use strict';

  const BOX = { latMin: 40, latMax: 42, lonMin: -75, lonMax: -71 };   // same box the database checks
  const inBox = (lat, lon) => Number.isFinite(lat) && Number.isFinite(lon) && lat >= BOX.latMin && lat <= BOX.latMax && lon >= BOX.lonMin && lon <= BOX.lonMax;

  // A pinned house's key (stored in knocks.bbl): its spot to 5 decimals, about 1 metre.
  const houseKey = (lat, lon) => `P ${Number(lat).toFixed(5)} ${Number(lon).toFixed(5)}`;

  // Straight-line distance in metres (fine for a few blocks).
  function metres(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const x = (lon2 - lon1) * r * Math.cos(((lat1 + lat2) / 2) * r), y = (lat2 - lat1) * r;
    return Math.sqrt(x * x + y * y) * 6371000;
  }

  // The closest pin within max metres of a press, or null. Pins are { lat, lon, ... }.
  function nearestPin(pins, lat, lon, max) {
    let best = null, bestD = Infinity;
    for (const p of pins || []) {
      if (p.lat == null || p.lon == null) continue;
      const d = metres(lat, lon, p.lat, p.lon);
      if (d <= max && d < bestD) { best = p; bestD = d; }
    }
    return best;
  }

  // Is a point inside the shape? (ray casting; points on the edge may go either way)
  function pointInShape(lat, lon, shape) {
    let inside = false;
    for (let i = 0, j = shape.length - 1; i < shape.length; j = i++) {
      const [yi, xi] = shape[i], [yj, xj] = shape[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // Do segments a-b and c-d cross (not just touch at a shared corner)?
  function cross(a, b, c, d) {
    const o = (p, q, s) => Math.sign((q[1] - p[1]) * (s[0] - p[0]) - (q[0] - p[0]) * (s[1] - p[1]));
    return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
  }

  // Why a drawn shape can't be saved, or null when it's fine.
  function shapeProblem(shape, maxPoints = 60) {
    if (!Array.isArray(shape) || shape.length < 3) return 'Tap at least 3 corners.';
    if (shape.length > maxPoints) return `Use at most ${maxPoints} corners.`;
    if (!shape.every((p) => Array.isArray(p) && p.length === 2 && inBox(p[0], p[1]))) return 'Keep every corner inside the turf area.';
    const n = shape.length;
    for (let i = 0; i < n; i++)
      for (let j = i + 2; j < n; j++) {
        if (i === 0 && j === n - 1) continue;              // neighbours through the closing edge
        if (cross(shape[i], shape[(i + 1) % n], shape[j], shape[(j + 1) % n])) return 'The lines cross. Tap the corners in order around the area.';
      }
    return null;
  }

  // Round corners to 6 decimals (about 10 cm) before saving.
  const cleanShape = (shape) => shape.map(([a, b]) => [Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6]);

  // The middle of a shape (average of its corners), for the label.
  const center = (shape) => [shape.reduce((s, p) => s + p[0], 0) / shape.length, shape.reduce((s, p) => s + p[1], 0) / shape.length];

  // Cuts still in place that contain a point. Cuts are { shape, ended_at, ... }.
  const cutsAt = (cuts, lat, lon) => (cuts || []).filter((c) => !c.ended_at && Array.isArray(c.shape) && pointInShape(lat, lon, c.shape));

  root.TurfCut = { houseKey, metres, nearestPin, pointInShape, shapeProblem, cleanShape, center, cutsAt, inBox };
})(typeof window !== 'undefined' ? window : globalThis);
