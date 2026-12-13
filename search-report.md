# Address search diagnostic

Run: 2026-12-13 02:10-02:20 UTC, from a cloud container (curl through an egress proxy). Every request carried `Origin: https://nyc-turfscope.vercel.app`. No app code was changed.

Raw request settings, matching `runSearch` in `m3-map/index.html`: `SingleLine`, `outSR=4326`, `maxLocations=5`, `outFields=Score` (plus `Addr_type` for Esri), `f=json`, `searchExtent={"xmin":-74.3,"ymin":40.45,"xmax":-71.8,"ymax":41.2,"spatialReference":{"wkid":4326}}`.

"Best answer" per address is the most precise point any service returned (rooftop / address-point beats interpolated, which beats street centroid). Distances are in metres from that point.

| # | Address | Best answer used as reference |
|---|---|---|
| A | 134-20 Springfield Blvd, Springfield Gardens, NY 11413 | Census, interpolated on the street (-73.754404, 40.678655). No service had a rooftop point. |
| B | 138-04 109 Ave, Jamaica, NY | Esri, PointAddress (-73.807180, 40.687154) |
| C | 45 E Maple St, Valley Stream, NY 11580 | Esri, PointAddress (-73.695500, 40.665097) |
| D | 100 Merrick Rd, Lynbrook, NY 11563 | Esri, PointAddress (-73.661223, 40.658240) |
| E | 25 Main St, Huntington, NY 11743 | Esri, StreetAddress (interpolated) (-73.416125, 40.875246) |

## Summary

- **NYS locator: down from outside.** The host accepts the connection, then drops it without answering (curl "Empty reply from server"; over plain http the edge returns 503 "upstream connect error ... connection termination"). A second, independent fetch path also got HTTP 503 twice. The service directory itself (`/arcgis/rest/services?f=json`, `/Locators?f=json`) fails the same way, so it is the whole server, not one locator. It is not moved: the same path is still what NYS documents. But NYS published a newer combined locator in April 2026 (see section 1); I could not test it from here.
- **NYC GeoSearch: up, CORS open, but unreliable for houses.** It never returned 134-20 Springfield Blvd at all. It returned five *other* house numbers all at one identical "fallback point", and the app would jump straight to the wrong one (134-34). Without a ZIP it lands in Cambria Heights, 2.4 km away. For Long Island addresses it returns Manhattan/Brooklyn/Staten Island lookalikes (the app's ZIP filter correctly throws those away).
- **Esri World geocoder: up, no token needed, CORS allows our origin.** Rooftop-accurate (PointAddress) on 3 of 5, including all Long Island ones with a house point. But for 134-20 Springfield Blvd it only knew the street and returned a street-centroid answer at score 96, which passes the app's `min_score: 80` and would put the pin 1.5 km off. Usable only if the app filters on `Addr_type`.
- **US Census geocoder: up, accurate (interpolated), but no CORS header.** It was the only service that matched 134-20 Springfield Blvd. iPhone Safari cannot call it directly from the page.
- **Live site** is current: it has `getJson`, `AbortController`, `geocoder.fallback` and `fromGeoSearch`.

## 1. NYS locator (`config/sources.json -> geocoder.url`)

| Request | HTTP | Time | Content-Type | Access-Control-Allow-Origin | Result |
|---|---|---|---|---|---|
| `.../Locators?f=json` | none (000) | 0.40 s | - | - | Empty reply from server |
| `.../Locators/Street_and_Address_Composite/GeocodeServer?f=json` | none (000) | 0.27 s | - | - | Empty reply from server |
| `.../arcgis/rest/services?f=json` (root) | none (000) | 0.23 s | - | - | Empty reply from server |
| `http://` (not https) `.../Locators?f=json` | 503 | 0.33 s | text/plain | - | `upstream connect error or disconnect/reset before headers ... connection termination` |
| Same with an iPhone Safari User-Agent | none (000) | 0.18 s | - | - | Empty reply (not a user-agent block) |
| App request, address A | none (000) | 0.30 s | - | - | Empty reply |
| App request, address B | none (000) | 0.27 s | - | - | Empty reply |
| App request, address C | none (000) | 0.22 s | - | - | Empty reply |
| App request, address D | none (000) | 0.21 s | - | - | Empty reply |
| App request, address E | none (000) | 0.37 s | - | - | Empty reply |
| Second fetch path (different network), `GeocodeServer?f=pjson` | 503 | - | - | - | Service Unavailable, twice |

**Down, timing out, erroring, or moved?** Erroring fast (about 0.3 s), not timing out. DNS resolves (`gisservices.its.ny.gov -> 161.11.222.10`, alias `gisservices.its.svc.ny.gov`); the TLS tunnel opens; the server behind it resets before sending headers. That pattern, on every path including the directory root and from two networks, means the ArcGIS server behind NYS's front door is down or refusing outside traffic. In the app this shows as a fast fetch failure, which `runSearch` handles (it falls through to GeoSearch), so the user sees no 8-second wait.

**Possible replacement (not tested):** NYS's April 2026 release note ([nys-geocoder-release-notes_2.pdf](https://gis.ny.gov/system/files/documents/2026/04/nys-geocoder-release-notes_2.pdf)) describes a single combined **NYS_Geocoder** ("combination of all 9 locators"), and an address-point or street-segment match there is equivalent to a Street_and_Address_Composite match. It is published at:

`https://nysgeohub.ny.gov/arcgis/rest/services/Geocoder/NYS_Geocoder/GeocodeServer/findAddressCandidates`

This session's network settings block `nysgeohub.ny.gov`, and the second fetch path could not resolve it either, so I could not confirm it answers, what its candidate fields are, or whether it sends CORS headers. **Test that URL from a phone or laptop before switching `geocoder.url` to it.** It is an ArcGIS locator, so the app's request format should work unchanged.

Sources: [NYS address geocoder page](https://gis.ny.gov/address-geocoder), [Street_and_Address_Composite item info](https://gisservices.its.ny.gov/arcgis/rest/services/Locators/Street_and_Address_Composite/GeocodeServer/info/iteminfo), [NYS_Geocoder item info](https://nysgeohub.ny.gov/arcgis/rest/services/Geocoder/NYS_Geocoder/GeocodeServer/info/iteminfo).

## 2. NYC GeoSearch (`geocoder.fallback.url`)

`https://geosearch.planninglabs.nyc/v2/search?text=<address>&size=5`. All five: HTTP 200, 0.18-0.28 s, `application/json; charset=utf-8`, `Access-Control-Allow-Origin: *` (CORS yes).

Every feature below came back with `confidence 0.8`, `match_type: fallback`, `accuracy: point`. Every one passes the app's `min_confidence: 0.8`.

**A. 134-20 Springfield Blvd, Springfield Gardens, NY 11413**

| name | borough | postalcode | confidence | label | coordinates | BBL |
|---|---|---|---|---|---|---|
| 134-34 SPRINGFIELD BOULEVARD | Queens | 11413 | 0.8 | 134-34 SPRINGFIELD BOULEVARD, Springfield Gardens, NY, USA | -73.755944, 40.679211 | 4129990220 |
| 134-46 SPRINGFIELD BOULEVARD | Queens | 11413 | 0.8 | 134-46 SPRINGFIELD BOULEVARD, Springfield Gardens, NY, USA | -73.755944, 40.679211 | 4129990220 |
| 134-50 SPRINGFIELD BOULEVARD | Queens | 11413 | 0.8 | 134-50 SPRINGFIELD BOULEVARD, Springfield Gardens, NY, USA | -73.755944, 40.679211 | 4129990220 |
| 134-38 SPRINGFIELD BOULEVARD | Queens | 11413 | 0.8 | 134-38 SPRINGFIELD BOULEVARD, Springfield Gardens, NY, USA | -73.755944, 40.679211 | 4129990220 |
| 134-40 SPRINGFIELD BOULEVARD | Queens | 11413 | 0.8 | 134-40 SPRINGFIELD BOULEVARD, Springfield Gardens, NY, USA | -73.755944, 40.679211 | 4129990220 |

134-20 itself is not in the list. 144 m from the reference.

**B. 138-04 109 Ave, Jamaica, NY**

| name | borough | postalcode | confidence | label | coordinates | BBL |
|---|---|---|---|---|---|---|
| 138-04 109 AVENUE | Queens | 11435 | 0.8 | 138-04 109 AVENUE, Jamaica, NY, USA | -73.807183, 40.687111 | 4100670071 |
| 138-19 109 AVENUE | Queens | 11435 | 0.8 | 138-19 109 AVENUE, Jamaica, NY, USA | -73.806882, 40.687637 | 4100640050 |
| 138-07 109 AVENUE | Queens | 11435 | 0.8 | 138-07 109 AVENUE, Jamaica, NY, USA | -73.807257, 40.687510 | 4100640056 |
| 138-02 109 AVENUE | Queens | 11435 | 0.8 | 138-02 109 AVENUE, Jamaica, NY, USA | -73.807190, 40.687090 | 4100670071 |
| 138-14 109 AVENUE | Queens | 11435 | 0.8 | 138-14 109 AVENUE, Jamaica, NY, USA | -73.806843, 40.687225 | 4100670076 |

Correct house first. 5 m from the reference.

**C. 45 E Maple St, Valley Stream, NY 11580** (Long Island; GeoSearch is NYC-only)

| name | borough | postalcode | confidence | label | coordinates |
|---|---|---|---|---|---|
| 45 EAST 45 STREET | Manhattan | 10017 | 0.8 | 45 EAST 45 STREET, New York, NY, USA | -73.977180, 40.754851 |
| 45 EAST 126 STREET | Manhattan | 10035 | 0.8 | 45 EAST 126 STREET, New York, NY, USA | -73.939620, 40.806420 |
| 45 EAST 130 STREET | Manhattan | 10037 | 0.8 | 45 EAST 130 STREET, New York, NY, USA | -73.938028, 40.809016 |
| 45 EAST 131 STREET | Manhattan | 10037 | 0.8 | 45 EAST 131 STREET, New York, NY, USA | -73.937192, 40.809428 |
| 45 EAST 98 STREET | Brooklyn | 11212 | 0.8 | 45 EAST 98 STREET, Brooklyn, NY, USA | -73.923280, 40.665690 |

**D. 100 Merrick Rd, Lynbrook, NY 11563**

| name | borough | postalcode | confidence | label | coordinates |
|---|---|---|---|---|---|
| 100 MARLBOROUGH ROAD | Brooklyn | 11226 | 0.8 | 100 MARLBOROUGH ROAD, Brooklyn, NY, USA | -73.965936, 40.647677 |
| 100 SILVRLK ROAD | Staten Island | 10301 | 0.8 | 100 SILVRLK ROAD, Staten Island, NY, USA | -74.094364, 40.632176 |
| 100 SIGNS ROAD | Staten Island | 10314 | 0.8 | 100 SIGNS ROAD, Staten Island, NY, USA | -74.166680, 40.601793 |
| 100 CIRCLE ROAD | Staten Island | 10304 | 0.8 | 100 CIRCLE ROAD, Staten Island, NY, USA | -74.106420, 40.598190 |
| 100 HARBOR ROAD | Staten Island | 10303 | 0.8 | 100 HARBOR ROAD, Staten Island, NY, USA | -74.160509, 40.634413 |

**E. 25 Main St, Huntington, NY 11743**

| name | borough | postalcode | confidence | label | coordinates |
|---|---|---|---|---|---|
| 25 MAIN STREET | Brooklyn | 11201 | 0.8 | 25 MAIN STREET, Brooklyn, NY, USA | -73.990211, 40.703564 |
| 37-25 MAIN STREET | Queens | 11354 | 0.8 | 37-25 MAIN STREET, Flushing, NY, USA | -73.830545, 40.761114 |
| 38-25 MAIN STREET | Queens | 11354 | 0.8 | 38-25 MAIN STREET, Flushing, NY, USA | -73.829658, 40.760690 |
| 73-25 MAIN STREET | Queens | 11367 | 0.8 | 73-25 MAIN STREET, Kew Gardens Hills, NY, USA | -73.820280, 40.724415 |
| 63-25 MAIN STREET | Queens | 11367 | 0.8 | 63-25 MAIN STREET, Flushing, NY, USA | -73.823932, 40.738159 |

For C, D, E the app's ZIP filter (`c.address.endsWith(zip)`) drops all five, so the user gets "No match" instead of a wrong place. That filter works. If a rep types a Long Island address without a ZIP, nothing protects them: they would be offered Manhattan or Brooklyn.

## 3. Shared points

GeoSearch's "fallback point" for a house it does not know exactly is the lot's single centroid. On a big lot (BBL 4129990220 above, a 99xx "lot" which is typically a street-front strip or large parcel), many house numbers share that one point. GeoSearch fills its five slots with neighbouring numbers it does know, all at the identical coordinate, and does not include the number that was typed.

Raw example (address A, all five features):

```
134-34 SPRINGFIELD BOULEVARD  11413  0.8  [-73.755944, 40.679211]  bbl 4129990220  fallback/point
134-46 SPRINGFIELD BOULEVARD  11413  0.8  [-73.755944, 40.679211]  bbl 4129990220  fallback/point
134-50 SPRINGFIELD BOULEVARD  11413  0.8  [-73.755944, 40.679211]  bbl 4129990220  fallback/point
134-38 SPRINGFIELD BOULEVARD  11413  0.8  [-73.755944, 40.679211]  bbl 4129990220  fallback/point
134-40 SPRINGFIELD BOULEVARD  11413  0.8  [-73.755944, 40.679211]  bbl 4129990220  fallback/point
```

Typing it without the ZIP (`134-20 Springfield Blvd`, which is the app's third variant but GeoSearch is only sent `tries[0]`) is worse: ten different numbers (134-07 to 134-95) all at `[-73.742314, 40.69866]` in Cambria Heights 11411, BBL 4112980008, 2.4 km from the right house.

**What the app does with that.** `runSearch` sorts by score (all 80, so order is unchanged), then keeps a result only if neither its lower-cased address nor its `lon.toFixed(4),lat.toFixed(4)` key has been seen:

1. 134-34 SPRINGFIELD BOULEVARD, Queens, NY 11413: kept (key `-73.7559,40.6792`)
2. 134-46: dropped (same point)
3. 134-50: dropped
4. 134-38: dropped
5. 134-40: dropped

One candidate survives, so `cands.length === 1` and the app jumps there automatically without showing a list. The pin and the label say **134-34**, the rep typed **134-20**, and the right house never appeared in the data. The point is 144 m from where Census puts 134-20, more than double `near_house_metres: 60`, so "Here it is" will not find the right house in the walk list either.

The same rounding can merge two real neighbours: for address B, 138-04 (`-73.80718, 40.68711`) and 138-02 (`-73.80719, 40.68709`) both round to `-73.8072,40.6871`. 138-04 came first so the right one survived, but which one survives depends on GeoSearch's order, not on which matches the typed number.

**Does the right house survive?** For B, yes. For A, no: it was never returned, and the dedupe then hides the fact that GeoSearch was only guessing.

## 4. Esri World geocoder

`https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates`, same params plus `forStorage=false` and `outFields=Score,Addr_type`. All five: HTTP 200, 0.15-0.41 s, `application/json;charset=UTF-8`, `Access-Control-Allow-Origin: https://nyc-turfscope.vercel.app` (CORS yes; it echoes our origin). **No token was needed.** Whether Esri's terms allow anonymous use in a production app should be checked; the documented route is a free ArcGIS Location Platform API key, which the app could carry like the Supabase publishable key.

| # | address | score | location (lon, lat) | Addr_type |
|---|---|---|---|---|
| A | Springfield Blvd, Springfield Gardens, New York, 11413 | 96.11 | -73.758242, 40.665650 | StreetName |
| A | Springfield Blvd, Cambria Heights, New York, 11411 | 92.63 | -73.741199, 40.701837 | StreetName |
| A | Springfield Blvd, Queens Village, New York, 11429 | 92.63 | -73.735282, 40.718443 | StreetName |
| A | Springfield Ln, Springfield Gardens, New York, 11413 | 90.80 | -73.760010, 40.659844 | StreetName |
| A | 11413, Springfield Gardens, New York | 88.89 | -73.750170, 40.671426 | Postal |
| B | 138-04 109th Ave, Jamaica, New York, 11435 | 100 | -73.807180, 40.687154 | PointAddress |
| C | 45 E Maple St, Valley Stream, New York, 11580 | 100 | -73.695500, 40.665097 | PointAddress |
| C | 45 W Maple St, Valley Stream, New York, 11580 | 98.21 | -73.699425, 40.666066 | StreetAddress |
| D | 100 Merrick Rd, Lynbrook, New York, 11563 | 100 | -73.661223, 40.658240 | PointAddress |
| E | 25 Main St, Huntington, New York, 11743 | 100 | -73.416125, 40.875246 | StreetAddress |
| E | 25 E Main St, Huntington, New York, 11743 | 99.55 | -73.413683, 40.876025 | StreetAddress |
| E | 25 Main St, Cold Spring Harbor, New York, 11724 | 97.13 | -73.459701, 40.870221 | StreetAddress |

Rooftop / address-point accurate (PointAddress): B, C, D. Interpolated along the street (StreetAddress): E. Street only, no house (StreetName): A. Retrying A as "134-20 Springfield Blvd, Queens, NY 11413" gave the same StreetName results (score 94.7).

Important: A's top answer scores 96 but is the middle of Springfield Blvd, 1.5 km from the house. With today's `min_score: 80` the app would accept it. Any use of Esri needs a filter like `Addr_type in (PointAddress, Subaddress, StreetAddress, StreetInt)`.

## 5. US Census geocoder

`https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=...&benchmark=Public_AR_Current&format=json`. All five: HTTP 200, 0.24-0.38 s, `application/json`, **no Access-Control-Allow-Origin header (CORS no)**. A browser page cannot read these answers; the app would need a small server-side relay (for example a Vercel function) to use it.

| # | matchedAddress | location (lon, lat) | side | distance from reference |
|---|---|---|---|---|
| A | 134-20 SPRINGFIELD BLVD, SPRINGFIELD GARDENS, NY, 11413 | -73.754404, 40.678655 | R | reference |
| B | 138-04 109TH AVE, JAMAICA, NY, 11435 | -73.807345, 40.687211 | R | 15 m |
| C | 45 E MAPLE ST, VALLEY STREAM, NY, 11580 | -73.695861, 40.665074 | L | 31 m |
| D | 100 MERRICK RD, LYNBROOK, NY, 11563 | -73.661172, 40.658360 | L | 14 m |
| E | 25 E MAIN ST, HUNTINGTON, NY, 11743 | -73.413443, 40.876175 | L | 248 m (matched E Main St, not Main St) |

Census positions are interpolated along the street centreline and offset to one side, so they are typically 10-30 m off the house: good enough to find the block, close to the limit for `near_house_metres: 60`.

## 6. Results table, per service per address

| Address | NYS locator | NYC GeoSearch | Esri World | US Census |
|---|---|---|---|---|
| A 134-20 Springfield Blvd | fails (no reply) | wrong house: 134-34, 144 m (auto-jumps) | street only, 1.5 km (passes min_score) | **works**, reference point |
| B 138-04 109 Ave | fails | works, 138-04, 5 m | **works**, PointAddress, reference | works, 15 m |
| C 45 E Maple St, Valley Stream | fails | no LI coverage (Manhattan lookalikes, 25.8 km; dropped by ZIP filter) | **works**, PointAddress, reference | works, 31 m |
| D 100 Merrick Rd, Lynbrook | fails | no LI coverage (Brooklyn, 25.7 km; dropped) | **works**, PointAddress, reference | works, 14 m |
| E 25 Main St, Huntington | fails | no LI coverage (Brooklyn, 52 km; dropped) | **works**, interpolated, reference | different street (E Main), 248 m |
| CORS for iPhone Safari | unknown (no reply) | yes (`*`) | yes (echoes our origin) | **no** |
| Speed | 0.2-0.4 s to fail | 0.18-0.47 s | 0.15-0.44 s | 0.24-0.38 s |

## 7. Live site (https://nyc-turfscope.vercel.app/)

| File | HTTP | Content-Type | Cache-Control | Check |
|---|---|---|---|---|
| `/` (index.html) | 200 | text/html | `public, max-age=0, must-revalidate` (Age 76267 s, served from Vercel's cache but revalidated) | contains `getJson` (3 times) and `AbortController` (1): yes |
| `/data/app.json` | 200 | application/json | same | `geocoder.fallback` present: url GeoSearch, size 5, min_confidence 0.8. `geocoder.url` is still the NYS composite. |
| `/search.js` | 200 | application/javascript | same | contains `fromGeoSearch`: yes |

The deployed app is the current code. `max-age=0, must-revalidate` means phones re-check on every load, so a config change reaches the team on their next open (a home-screen app may hold a page open until it is closed and reopened).

## Recommendation

**Order for both NYC and Long Island:**

1. **Esri World geocoder first**, with an `Addr_type` filter (accept PointAddress, Subaddress, StreetAddress; treat StreetName / Postal / Locality as "no match"). It was the only service that answered every address, it is rooftop-accurate where it has a point, it covers Long Island, it is fast, and CORS works from our origin. Before relying on it, decide on Esri's terms: the clean route is a free ArcGIS Location Platform API key in `config/sources.json` (it is meant to be public in a browser app, like the Supabase publishable key). This is a config change plus an `Addr_type` check in `runSearch`.
2. **NYS geocoder second**, once someone confirms `https://nysgeohub.ny.gov/arcgis/rest/services/Geocoder/NYS_Geocoder/GeocodeServer` answers with CORS from a phone. It is free, keyless, built on NYS's own address points, and it is the official replacement for the dead URL. If it works well, it could go first instead of Esri. Keep the old `gisservices.its.ny.gov` URL out: it has been failing for every request.
3. **NYC GeoSearch last, and only as a list, never an auto-jump.** Only for NYC ZIPs, keep the ZIP filter, and change the dedupe so it does not hide shared points: when several house numbers share one coordinate, or the returned name's house number differs from the typed one, show "Near <street> (approximate)" instead of jumping to a different house number. Never treat a GeoSearch `fallback` match as exact.
4. **Census** is the most reliable for hard Queens addresses like A, but it has no CORS. Use it only if a small server relay is added (one Vercel function), as the last resort. That is a new piece of infrastructure, so ask Giovani first.

**For NYC specifically:** Esri, then NYS_Geocoder, then GeoSearch (list only). **For Long Island:** Esri, then NYS_Geocoder; GeoSearch has nothing there, and the app already handles that correctly with the ZIP filter.

**Quick safety fix worth doing regardless** (not done here; this was a read-only check): in `runSearch`, do not auto-jump when the only surviving GeoSearch candidate's house number differs from the typed one. That alone stops reps from being sent to 134-34 when they typed 134-20.

## Limits of this check

- All probes ran from a cloud data centre. NYS might block cloud IP ranges while answering home and phone networks; the 503 from a second network makes "down" more likely, but a test from an iPhone on cellular would settle it.
- `nysgeohub.ny.gov` is blocked by this container's network settings, so the replacement locator is untested.
- Reference points are from these services, not from a survey: A's reference is a Census interpolation, E's is an Esri interpolation (and whether the rep meant Main St or E Main St in Huntington is ambiguous).
