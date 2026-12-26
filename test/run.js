// Offline end-to-end test: builds fake raw data, runs m2 + m4, checks outputs.
// No network. Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../lib/util.js';
import { pre1980Codes, languageCodes, birthplaceCodes, MAIN_VARS, RACE_VARS, RETIRED_VARS, MORTGAGE_VARS, MORTGAGE } from '../m1-ingest/acs.js';
import { tallyHmda } from '../m1-ingest/hmda.js';
import { plutoTractGeoid } from '../m1-ingest/pluto.js';
import { isDac, detectDacFields, parseRelationship } from '../m1-ingest/dac.js';
import { incomeBand, dacFor2020, lotUtility, lotScore, ownerAgeShares, sizeBand, homeAgeBand, lotBusiness, tractPeople, shortName, votesByTract, voteShares, financingParts, financingLevels } from '../m2-score/score.js';
import { addrKey, compareLots, packWalk, unpackWalk, tractLocator } from '../m4-walklists/build.js';
import { fuelKey, parcelToLot, statRange } from '../m1-ingest/li_parcels.js';
import { featureSplitter, precinctFromFeature } from '../m1-ingest/elections.js';
import { csvFields, parseEdResults } from '../m1-ingest/elections_nyc.js';
import { parseSuffolkResults } from '../m1-ingest/elections_suffolk.js';
import { pointInFeatureCollection, shareInside } from '../lib/geo.js';
import { checkSupabase, buildAppConfig } from '../scripts/app-config.js';
import vm from 'node:vm';
import { fakeSupabase, memoryStorage } from './fake-supabase.js';

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const readCfg = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'config', n), 'utf8'));

console.log('unit');
t('pre1980 codes from labels', () => {
  const vars = {
    B25034_001E: { label: 'Estimate!!Total:' },
    B25034_002E: { label: 'Estimate!!Total:!!Built 2020 or later' },
    B25034_006E: { label: 'Estimate!!Total:!!Built 1980 to 1989' },
    B25034_007E: { label: 'Estimate!!Total:!!Built 1970 to 1979' },
    B25034_011E: { label: 'Estimate!!Total:!!Built 1939 or earlier' },
    B25034_007M: { label: 'Margin of Error' },
  };
  assert.deepEqual(pre1980Codes(vars), ['B25034_007E', 'B25034_011E']);
});
// Census labels the way the API's groups/<table>.json returns them.
const LANG_LABELS = {
  B16001_001E: { label: 'Estimate!!Total:' },
  B16001_002E: { label: 'Estimate!!Total:!!Speak only English' },
  B16001_003E: { label: 'Estimate!!Total:!!Spanish:' },
  B16001_004E: { label: 'Estimate!!Total:!!Spanish:!!Speak English "very well"' },
  B16001_005E: { label: 'Estimate!!Total:!!Spanish:!!Speak English less than "very well"' },
  B16001_066E: { label: 'Estimate!!Total:!!Bengali:' },
  B16001_068E: { label: 'Estimate!!Total:!!Bengali:!!Speak English less than "very well"' },
  B16001_075E: { label: 'Estimate!!Total:!!Chinese (incl. Mandarin, Cantonese):' },
  B16001_077E: { label: 'Estimate!!Total:!!Chinese (incl. Mandarin, Cantonese):!!Speak English less than "very well"' },
  B16001_003M: { label: 'Margin of Error!!Total:!!Spanish:' },
};
const BIRTH_LABELS = {
  B05006_001E: { label: 'Estimate!!Total:' },
  B05006_124E: { label: 'Estimate!!Total:!!Americas:' },
  B05006_140E: { label: 'Estimate!!Total:!!Americas:!!Latin America:!!Caribbean:' },
  B05006_145E: { label: 'Estimate!!Total:!!Americas:!!Latin America:!!Caribbean:!!Dominican Republic' },
  B05006_147E: { label: 'Estimate!!Total:!!Americas:!!Latin America:!!Caribbean:!!Jamaica' },
  B05006_151E: { label: 'Estimate!!Total:!!Americas:!!Latin America:!!Caribbean:!!Other Caribbean' },
  B05006_172E: { label: 'Estimate!!Total:!!Americas:!!Latin America:!!South America:!!Guyana' },
  B05006_050E: { label: 'Estimate!!Total:!!Asia:!!Eastern Asia:!!China:' },
  B05006_051E: { label: 'Estimate!!Total:!!Asia:!!Eastern Asia:!!China:!!China, excluding Hong Kong and Taiwan' },
  B05006_052E: { label: 'Estimate!!Total:!!Asia:!!Eastern Asia:!!China:!!Hong Kong' },
};
t('languages and birthplaces read from Census labels', () => {
  const L = languageCodes(LANG_LABELS, 'B16001');
  assert.equal(L.total, 'B16001_001E');
  assert.equal(L.english, 'B16001_002E');
  assert.deepEqual(L.items.map((x) => [x.name, x.total, x.lep]), [
    ['Spanish', 'B16001_003E', 'B16001_005E'], ['Bengali', 'B16001_066E', 'B16001_068E'],
    ['Chinese (incl. Mandarin, Cantonese)', 'B16001_075E', 'B16001_077E']]);
  const B = birthplaceCodes(BIRTH_LABELS);
  assert.equal(B.total, 'B05006_001E');
  assert.deepEqual(B.items.map((x) => x.name), ['China, excluding Hong Kong and Taiwan', 'Hong Kong', 'Dominican Republic', 'Jamaica', 'Guyana']);
  assert.equal(shortName('Chinese (incl. Mandarin, Cantonese)'), 'Chinese');
  assert.equal(shortName('China, excluding Hong Kong and Taiwan'), 'China');
  assert.equal(shortName('Ukrainian or other Slavic languages'), 'Ukrainian & related');
  assert.equal(shortName('Other Indo-European languages'), 'Other Indo-European languages');
  assert.equal(shortName('Tagalog (incl. Filipino)', { Tagalog: 'Tagalog/Filipino' }), 'Tagalog/Filipino');
  const names = readCfg('scoring.json').targeting.people.names;
  assert.equal(shortName('Other Indo-European languages', names), 'Bengali, Hindi, Urdu, Italian, Greek…');   // C16001 group, offered in the filter
  assert.equal(shortName('Russian, Polish, or other Slavic languages', names), 'Russian & related');
  assert.equal(shortName('Other and unspecified languages', names), 'Other languages');
});
t('who lives here: languages, born abroad, race mix (display only)', () => {
  const meta = { languages: languageCodes(LANG_LABELS, 'B16001'), birthplaces: birthplaceCodes(BIRTH_LABELS) };
  const v = { B03002_001E: 1000, B03002_003E: 200, B03002_004E: 100, B03002_006E: 300, B03002_009E: 50, B03002_012E: 350,
    B16001_001E: 900, B16001_002E: 360, B16001_003E: 270, B16001_005E: 90, B16001_066E: 180, B16001_068E: 72, B16001_075E: 9, B16001_077E: 0,
    B05006_001E: 450, B05006_145E: 150, B05006_147E: 10, B05006_172E: 60, B05006_051E: 5, B05006_052E: 0 };
  const p = tractPeople(v, meta, { language_list_min_share: 0.02, birthplace_min_share: 0.02, birthplace_max: 3 });
  assert.deepEqual({ ...p.race }, { hispanic: 0.35, white: 0.2, black: 0.1, asian: 0.3, other: 0.05 });
  assert.equal(p.english_only, 0.4);
  assert.equal(p.limited_english, 0.18);
  assert.deepEqual(JSON.parse(JSON.stringify(p.languages)), [['Spanish', 0.3], ['Bengali', 0.2]]);   // Chinese 1% is under the list cut-off
  assert.equal(p.born_abroad, 0.45);
  assert.deepEqual(JSON.parse(JSON.stringify(p.birthplaces)), [['Dominican Republic', 0.15], ['Guyana', 0.06]]);
  assert.equal(p.retired, null);   // no B19059 in this sample
  assert.deepEqual({ ...tractPeople({ B19059_001E: 400, B19059_002E: 120, B19055_001E: 400, B19055_002E: 160 }, {}, {}).retired }, { retirement_income: 0.3, social_security: 0.4 });
  const none = tractPeople({}, {}, {});
  assert.equal(none.race, null); assert.equal(none.languages, null); assert.equal(none.born_abroad, null);
  assert.ok(RACE_VARS.includes('B03002_012E'));
  for (const vars of [MAIN_VARS, [...RACE_VARS, ...RETIRED_VARS, ...MORTGAGE_VARS]]) assert.ok(vars.length + 1 <= 50, `Census allows 50 variables per request (with NAME), got ${vars.length + 1}`);
});
t('elections: stream features out of a huge file, keep our counties, split votes over tracts', () => {
  const box = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
  const feat = (id, d, r, g) => ({ type: 'Feature', properties: { GEOID: id, votes_dem: d, votes_rep: r, votes_total: d + r + 10, note: 'has {braces} and "quotes"' }, geometry: g });
  const text = JSON.stringify({ type: 'FeatureCollection', features: [
    feat('36081-0034025', 600, 100, box(0, 0, 2, 1)), feat('06001-12', 5, 5, box(9, 9, 10, 10)), { ...feat('36081-0099', 0, 0, box(0, 0, 1, 1)), properties: { GEOID: '36081-0099', votes_dem: 0, votes_rep: 0, votes_total: 0 } }, feat('36059-1', 100, 300, box(0, 0, 1, 1)),
  ] });
  const got = [];
  const split = featureSplitter((s) => got.push(JSON.parse(s)));
  for (let i = 0; i < text.length; i += 7) split(text.slice(i, i + 7));   // tiny chunks: features cut mid-string
  assert.equal(got.length, 4);
  const counties = new Set(['36081', '36047']);
  const kept = got.map((f) => precinctFromFeature(f, counties)).filter(Boolean);
  assert.deepEqual(kept.map((p) => p.id), ['36081-0034025']);           // other state, no votes, inactive county dropped
  assert.equal(kept[0].total, 710);
  const locate = (x) => ({ geoid: x < 1 ? 'A' : 'B' });                 // precinct spans two tracts, half each
  const v = votesByTract(kept, locate, 4);
  assert.equal(Math.round(v.get('A').dem), 300);
  assert.equal(Math.round(v.get('B').total), 355);
  assert.deepEqual({ ...voteShares(v.get('A')) }, { dem: 0.85, rep: 0.14, votes: 355 });
  assert.equal(voteShares({ dem: 10, rep: 5, total: 20 }, 50), null);   // too few votes to say
});
t('NYC 2024 results: BOE ED-level file → Harris / Trump / total per election district', () => {
  assert.deepEqual(csvFields('"23","001","Queens",,"1,149"'), ['23', '001', 'Queens', '', '1,149']);
  const H = '"AD","ED","County","EDAD Status","Event","Party/Independent Body","Office/Position Title","District Key","VoteFor","Unit Name","Tally"';
  const row = (ad, ed, county, unit, n) => `${H},"${ad}","${ed}","${county}","IN-PLAY","General Election 2024 - 11/05/2024",,"President/Vice President","NYC",1,"${unit}",${n}`;
  const text = [
    row('23', '001', 'Queens', 'Public Counter', '"1,149"'), row('23', '001', 'Queens', 'Absentee / Military', 158),
    row('23', '001', 'Queens', 'Kamala D. Harris / Tim Walz (Democratic)', 281), row('23', '001', 'Queens', 'Donald J. Trump / JD Vance (Republican)', 862),
    row('23', '001', 'Queens', 'Donald J. Trump / JD Vance (Conservative)', 149), row('23', '001', 'Queens', 'Kamala D. Harris / Tim Walz (Working Families)', 14),
    row('23', '001', 'Queens', 'Scattered', 13), row('37', '071', 'New York', 'Kamala D. Harris / Tim Walz (Democratic)', 500),
    row('43', '010', 'Kings', 'Kamala D. Harris / Tim Walz (Democratic)', '"1,020"'),
  ].join('\n');
  const cfg = readCfg('sources.json').elections_nyc;
  const r = parseEdResults(text, cfg, new Set(['081', '047']));
  assert.deepEqual({ ...r.get(23001) }, { county: '081', dem: 295, rep: 1011, total: 1319 });   // ballot counts skipped, write-ins in the total
  assert.equal(r.get(43010).dem, 1020);
  assert.equal(r.has(37071), false);                                                       // Manhattan not active
});
t('Suffolk 2024 results: fixed-width BOE file → Harris / Trump / total per district', () => {
  const cand = (name, party, n) => `0044C${name.padEnd(25)}${party ? `${party} ${String(n).padStart(6, '0')} 1A ` : `S${String(n).padStart(6, '0')}    `}`;
  const ed = (id, votes) => `0116E${id}P0743000571`.padEnd(42) + '11' + ['0000', '0009', ...votes.map((v) => String(v).padStart(4, '0'))].join('');
  const text = [
    '0179I Following is a set of records pertinent to the General Election held on Tuesday, November 5, 2024',
    '0064RPresident and Vice President            U     1070108673101',
    cand('Harris, Kamala D', 'DEM', 572), cand('Harris, Kamala D', 'WOR', 30), cand('Trump, Donald J', 'REP', 624), cand('Trump, Donald J', 'CON', 179), cand('STEIN, JILL', null, 0),
    ed('0001', [350, 22, 149, 30, 2]), ed('1235', [222, 8, 475, 149, 0]),
    '0064RRepresentative in Congress                U',
    ed('0001', [9999, 9999, 9999, 9999, 0]),
  ].join('\n');
  const { districts, candidates } = parseSuffolkResults(text, readCfg('sources.json').elections_suffolk);
  assert.deepEqual(candidates.map((c) => c.party), ['DEM', 'WOR', 'REP', 'CON', null]);
  assert.deepEqual({ ...districts.get('0001') }, { dem: 372, rep: 179, total: 553 });   // later races ignored
  assert.deepEqual({ ...districts.get('1235') }, { dem: 230, rep: 624, total: 854 });
});
t('address search: pasted addresses cleaned, simpler fallbacks tried', () => {
  const ctx2 = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'search.js'), 'utf8'), { window: ctx2 });
  const { cleanAddress, searchVariants } = ctx2.TurfSearch;
  // Apple Maps style paste: line breaks, double space, invisible marks, country on the end
  assert.equal(cleanAddress('\u206845 E Maple St\u2069\nValley Stream, NY\u00A0 11580\nUnited States'), '45 E Maple St, Valley Stream, NY 11580');
  assert.equal(cleanAddress('33 Court St, Valley Stream, NY 11580, USA'), '33 Court St, Valley Stream, NY 11580');
  assert.equal(cleanAddress('138\u201304 109 Ave'), '138-04 109 Ave');
  assert.deepEqual([...searchVariants('45 E Maple St Valley Stream, NY  11580 United States')],
    ['45 E Maple St Valley Stream, NY 11580', '45 E Maple St Valley Stream, NY', '45 E Maple St Valley Stream, NY']
      .filter((x, i, a) => a.indexOf(x) === i));
  assert.deepEqual([...searchVariants('12 Elm St')], ['12 Elm St, NY']);
  assert.equal(cleanAddress('12 Columbus Ave, Valley Stream, NY US'), '12 Columbus Ave, Valley Stream, NY');
  assert.equal(cleanAddress('9 Nimbus Rd'), '9 Nimbus Rd');
  assert.deepEqual([...searchVariants('  ')], []);
  // Backup service (NYC GeoSearch): GeoJSON is lon, lat; confidence 0-1 becomes a 0-100 score.
  const { fromGeoSearch } = ctx2.TurfSearch;
  const gs = fromGeoSearch({ features: [
    { geometry: { coordinates: [-73.7621, 40.6681] }, properties: { name: '134-20 Springfield Blvd', borough: 'Queens', postalcode: '11413', confidence: 0.92, label: '134-20 Springfield Blvd, Queens, New York, NY, USA' } },
    { geometry: { coordinates: [-73.9, 40.7] }, properties: { label: 'Somewhere, NY', confidence: 0.5 } },
    { properties: { name: 'No geometry' } },
  ] });
  assert.equal(gs.length, 2);
  assert.deepEqual({ address: gs[0].address, location: { ...gs[0].location }, score: gs[0].score }, { address: '134-20 Springfield Blvd, Queens, NY 11413', location: { x: -73.7621, y: 40.6681 }, score: 92 });
  assert.equal(gs[1].address, 'Somewhere, NY');
  assert.equal(gs[1].score, 50);
  assert.equal(fromGeoSearch(null).length, 0);

  // Close matches: never jump to a different house; GeoSearch needs the right town or ZIP.
  const { houseNumber, typedParts, rankCandidates, pickOne } = ctx2.TurfSearch;
  assert.equal(houseNumber('134-20 Springfield Blvd'), '13420');
  assert.equal(houseNumber('Springfield Blvd'), null);
  assert.deepEqual({ ...typedParts('134-20 Springfield Blvd, Springfield Gardens, NY 11413') }, { number: '13420', town: 'Springfield Gardens', zip: '11413' });
  assert.deepEqual({ ...typedParts('45 E Maple St Valley Stream, NY 11580') }, { number: '45', town: null, zip: '11580' });
  // Live answer from GeoSearch for 134-20 (2026-12-13): five other houses at one shared point.
  const pt = [-73.755944, 40.679211];
  const shared = fromGeoSearch({ features: ['134-34', '134-46', '134-50'].map((n) => ({ geometry: { coordinates: pt }, properties: { name: `${n} SPRINGFIELD BOULEVARD`, borough: 'Queens', locality: 'Springfield Gardens', postalcode: '11413', confidence: 0.8 } })) });
  const r1 = rankCandidates(shared, '134-20 Springfield Blvd, Springfield Gardens, NY 11413');
  assert.equal(r1.length, 3, 'shared-point houses are all listed, not merged');
  assert.ok(r1.every((c) => c.kind === 'nearby'));
  assert.equal(pickOne(r1), null, 'no auto-jump to a different house number');
  // Esri: a street-only answer scoring 96 is "street", never exact.
  const r2 = rankCandidates([{ address: 'Springfield Blvd, Springfield Gardens, New York, 11413', score: 96, addrType: 'StreetName', location: { x: -73.758, y: 40.665 } }], '134-20 Springfield Blvd, NY 11413');
  assert.equal(r2[0].kind, 'street');
  assert.equal(pickOne(r2), null);
  // Long Island address, GeoSearch offers a Brooklyn lookalike: dropped by ZIP, or not exact without a town.
  const bk = fromGeoSearch({ features: [{ geometry: { coordinates: [-73.99, 40.70] }, properties: { name: '25 MAIN STREET', borough: 'Brooklyn', postalcode: '11201', confidence: 0.8 } }] });
  assert.equal(rankCandidates(bk, '25 Main St, Huntington, NY 11743').length, 0);
  assert.equal(rankCandidates(bk, '25 Main St')[0].kind, 'nearby');
  // A right answer jumps straight there; repeats collapse.
  const ok = [{ address: '138-04 109th Ave, Jamaica, New York, 11435', score: 100, addrType: 'PointAddress', location: { x: -73.80718, y: 40.68715 } },
    { address: '138-04 109th Ave, Jamaica, New York, 11435', score: 99, location: { x: -73.8072, y: 40.6871 } },
    { address: '138-02 109th Ave, Jamaica, New York, 11435', score: 90, location: { x: -73.8072, y: 40.6871 } }];
  const r3 = rankCandidates(ok, '138-04 109 Ave, Jamaica');
  assert.deepEqual(r3.map((c) => c.kind), ['exact', 'nearby']);
  assert.equal(pickOne(r3).address, ok[0].address);
});
t('My fit: each rep learns which turf works for them; small samples stay put; new reps learn', () => {
  const ctxF = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'fit.js'), 'utf8'), { window: ctxF });
  const { traitsOf, buildProfiles, fit, strengths, recentOthers } = ctxF.TurfFit;
  const cfg = readCfg('scoring.json').personal;
  const old = { score: 60, home_age_band: 'pre1940', fuel: { oil: 0.5 }, county_name: 'Queens', utility: 'coned', dac: false };
  const neu = { score: 60, home_age_band: '2000p', fuel: { oil: 0.05 }, county_name: 'Queens', utility: 'coned', dac: false };
  assert.deepEqual([...traitsOf(old, cfg).map((t) => t.id)], ['home_age_band:pre1940', 'oil:high', 'utility:coned', 'county:Queens', 'dac:no']);
  const tracts = { OLD1: old, OLD2: old, NEW1: neu, NEW2: neu };
  const rows = [
    { rep: 'Matt', tract: 'OLD1', doors: 300, appts: 24, closed: 8 }, { rep: 'Matt', tract: 'NEW1', doors: 300, appts: 6, closed: 2 },
    { rep: 'Kai', tract: 'OLD2', doors: 300, appts: 5, closed: 1 }, { rep: 'Kai', tract: 'NEW2', doors: 300, appts: 21, closed: 7 },
    { rep: 'Ash', tract: 'OLD1', doors: 40, appts: 2, closed: 0 },
    { rep: 'Gio', tract: 'OLD1', doors: 400, appts: 16, closed: 4 }, { rep: 'Gio', tract: 'NEW1', doors: 6, appts: 3, closed: 0 },   // 3 lucky appointments in 6 doors
  ];
  const { team, reps } = buildProfiles(rows, (g) => tracts[g], cfg);
  const fm = (p, r) => fit(p, reps[r], team, cfg);
  assert.ok(fm(old, 'Matt').score > fm(neu, 'Matt').score, 'Matt books better in old, oil-heated homes');
  assert.ok(fm(neu, 'Kai').score > fm(old, 'Kai').score, 'Kai books better in newer homes: a different map');
  const M = reps.Matt.lift;
  assert.ok(M['home_age_band:pre1940'].liftA > 1.2 && M['home_age_band:2000p'].liftA < 0.85, 'appointment rate: old homes much better for Matt');
  assert.ok(M['home_age_band:pre1940'].lift > 1.1 && M['home_age_band:2000p'].lift < 0.9, 'blend still favors old homes (his close rate is the same in both)');
  assert.equal(fm(old, 'Matt').reasons[0].group, 'home_age_band');                         // the tract card can say why
  assert.ok(Math.abs(reps.Gio.lift['home_age_band:2000p'].liftA - 1) < 0.25, '3 lucky appointments in 6 doors barely move it');
  assert.equal(reps.Ash.learning, true); assert.equal(reps.Ash.remaining, cfg.min_doors - 40);
  assert.equal(fm(old, 'Ash').score, fit(old, null, team, cfg).score, 'a learning rep sees the team pattern');
  for (const r of Object.keys(reps)) for (const p of [old, neu, { ...old, score: 99 }, { ...neu, score: 1 }]) { const x = fm(p, r).score; assert.ok(x >= 0 && x <= 100); }
  const top = [85, 92].map((s) => fm({ ...old, score: s }, 'Matt').score);
  assert.ok(top[0] < top[1] && top[1] < 100, 'great tracts still rank apart instead of all reading 100');
  assert.deepEqual([...strengths(reps.Matt, cfg).good.map((x) => x.id)].slice(0, 2).sort(), ['home_age_band:pre1940', 'oil:high']);
  const now = Date.parse('2026-10-25T12:00:00Z');
  // KPI scorecard numbers fold in: larger number wins (same doors in both apps), scorecard-only turf added, no toes stamp
  const merged = ctxF.TurfFit.mergeScorecard([{ rep: 'Matt', tract: 'OLD1', doors: 300, appts: 24, closed: 8, last_knock_at: '2026-10-01T00:00:00Z' }],
    [{ rep: 'Matt', tract: 'OLD1', knocked: 250, appts_set: 30, sat: 20, closed: 5 }, { rep: 'Matt', tract: 'NEW9', knocked: 90, appts_set: 4, sat: 2, closed: 1 }]);
  assert.deepEqual([...merged.map((r) => `${r.tract}:${r.doors}:${r.appts}:${r.closed}`)], ['OLD1:300:30:8', 'NEW9:90:4:1']);
  assert.equal(merged[1].last_knock_at, null, 'private scorecard turf never triggers toes warnings');
  const recent = recentOthers([{ rep: 'Kai', tract: 'T', doors: 42, last_knock_at: '2026-10-22T15:00:00Z' }, { rep: 'Gio', tract: 'T', doors: 9, last_knock_at: '2026-09-01T15:00:00Z' },
    { rep: 'Matt', tract: 'T', doors: 5, last_knock_at: '2026-10-24T15:00:00Z' }], 'T', 'Matt', now, cfg.recent_days);
  assert.deepEqual([...recent.map((r) => `${r.rep}:${r.doors}`)], ['Kai:42']);                // not me, not 7 weeks ago
});
t('Financing-ready: HMDA tally keeps owner-occupied 1–4 family loans and counts credit-history denials', () => {
  const head = 'activity_year,census_tract,derived_dwelling_category,action_taken,loan_purpose,occupancy_type,total_units,business_or_commercial_purpose,reverse_mortgage,denial_reason-1,denial_reason-2,denial_reason-3,denial_reason-4';
  const row = (tract, act, { occ = 1, units = '1', biz = 2, rev = 2, d = ['10', '', '', ''] } = {}) => [2024, tract, '"Single Family (1-4 Units):Site-Built"', act, 1, occ, units, biz, rev, ...d].join(',');
  const text = [head,
    row('36059404902', 1), row('36059404902', 2), row('36059404902', 3, { d: ['1', '3', '', ''] }),   // credit history as a 2nd reason counts
    row('36059404902', 3, { d: ['1', '', '', ''] }),          // denied for debt-to-income: not a credit denial
    row('36059404902', 1, { occ: 3 }),                        // investor: skipped
    row('36059404902', 1, { units: '5-24' }),                 // apartment building: skipped
    row('36059404902', 1, { biz: 1 }), row('36059404902', 1, { rev: 1 }),   // business loan, reverse mortgage: skipped
    row('NA', 1), row('36059404903', 3, { d: ['3', '', '', ''] }),
  ].join('\n');
  const r = tallyHmda(text, { credit_denial_code: '3' });
  assert.equal(r.rows, 5);
  assert.deepEqual({ ...r.tracts['36059404902'] }, { apps: 4, approved: 2, credit_denied: 1 });
  assert.deepEqual({ ...r.tracts['36059404903'] }, { apps: 1, approved: 0, credit_denied: 1 });
  assert.throws(() => tallyHmda('a,b\n1,2'), /no census_tract column/);
});
t('Financing-ready: small tracts lean on the county; levels split the turf; not enough data → no level', () => {
  const cfg = readCfg('scoring.json').financing;
  const county = { apps: 1000, approved: 800, credit_denied: 50 };
  const v = { B25081_001E: 100, B25081_009E: 40, B25077_001E: 650000 };
  const big = financingParts({ apps: 400, approved: 380, credit_denied: 4 }, county, v, MORTGAGE, cfg);
  const tiny = financingParts({ apps: 2, approved: 2, credit_denied: 0 }, county, v, MORTGAGE, cfg);
  assert.ok(big.approval > 0.93, 'lots of applications: its own rate');
  assert.ok(tiny.approval < 0.83, '2 for 2 barely moves it off the county rate (80%)');
  assert.equal(big.paid_off, 0.4);
  assert.equal(big.home_value, 650000);
  assert.equal(financingParts(null, null, {}, MORTGAGE, cfg).approval, null);
  const L = financingLevels([
    { approval: 0.95, credit_denials: 0.01, paid_off: 0.5 }, { approval: 0.8, credit_denials: 0.05, paid_off: 0.35 },
    { approval: 0.6, credit_denials: 0.2, paid_off: 0.1 }, { approval: 0.9, credit_denials: null, paid_off: null }, null,
  ], cfg);
  assert.deepEqual(L.map((x) => x.level), ['high', 'medium', 'low', null, null]);
  assert.deepEqual(cfg.bands.map((b) => b.level), ['medium', 'high']);
  assert.ok(cfg.bands.every((b) => cfg.levels.some((l) => l.key === b.level)), 'every filter band points at a real level');
  assert.ok(!('financing' in readCfg('scoring.json').weights), 'Financing-ready is a filter, never part of the TurfScore');
});
t('no emojis in the app or its settings (Giovani asked for none)', () => {
  const emoji = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{25B2}\u{25BC}\u{2605}\u{2606}\u{2713}]/u;
  const files = [...fs.readdirSync(path.join(ROOT, 'm3-map')).filter((f) => /\.(html|js)$/.test(f)).map((f) => path.join('m3-map', f)),
    ...fs.readdirSync(path.join(ROOT, 'config')).filter((f) => f.endsWith('.json')).map((f) => path.join('config', f))];
  for (const f of files) {
    const lines = fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n');
    const i = lines.findIndex((l) => emoji.test(l));
    assert.equal(i, -1, `${f}:${i + 1} has an emoji`);
  }
});
t('training: every part of the app has a lesson, and every "Show me" points at a real control', () => {
  const ctxT = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'training.js'), 'utf8'), { window: ctxT });
  const { lessons, summary } = ctxT.TurfTraining;
  const html = fs.readFileSync(path.join(ROOT, 'm3-map', 'index.html'), 'utf8');
  assert.match(html, /<script src="training\.js"><\/script>/, 'the page loads the lessons');
  const ids = lessons.map((l) => l.id);
  assert.equal(new Set(ids).size, ids.length, 'lesson ids are unique');
  for (const l of lessons) {
    assert.ok(l.title && l.minutes > 0 && l.steps.length >= 2, `lesson ${l.id} has a title, minutes and at least 2 steps`);
    for (const st of l.steps) {
      assert.ok(st.title && st.text && st.text.length < 420, `${l.id}: every step has a short title and text`);
      assert.ok(!st.needs || st.needs === 'signin', `${l.id}: needs is 'signin' or nothing`);
      if (!st.show) continue;
      const m = st.show.match(/^([#.])([A-Za-z][\w-]*)$/);
      assert.ok(m, `${l.id}: Show me uses a plain #id or .class (${st.show})`);
      const found = m[1] === '#'
        ? html.includes(`id="${m[2]}"`) || html.includes(`.id = '${m[2]}'`)
        : new RegExp(`class="[^"]*\\b${m[2]}\\b`).test(html);
      assert.ok(found, `${l.id}: Show me target ${st.show} exists in index.html`);
    }
  }
  // Every part of TurfScope is covered (add a lesson here when a feature is added).
  for (const need of ['start', 'map', 'card', 'target', 'color', 'best', 'fit', 'turf', 'tags', 'search', 'doors', 'cuts', 'pins', 'appts', 'mystuff', 'street', 'leaders'])
    assert.ok(ids.includes(need), `there is a lesson for ${need}`);
  assert.ok(ids.includes('scorecard'), 'there is a lesson for the KPI scorecard');
  assert.ok(!ids.includes('walk') && !ids.includes('knock'), 'walk lists were taken out of the app (2026-12): no lesson for them');
  const text = lessons.flatMap((l) => l.steps.map((st) => st.text)).join(' ');
  for (const label of ['Financing-ready', 'Street View', 'Oil focus', 'Team appts', 'Credit fail', "Sat didn't sign", 'Set appointment here', 'Different house number', 'Not home', 'Not interested', 'Warm lead', 'Call back', 'Cut turf', 'Remove cut', 'Copy', 'Undo my tap', 'Notes on this home', 'Save note only', 'View as'.split(' ')[0]])
    assert.ok(text.includes(label), `training mentions ${label}`);
  const s0 = summary([]);
  assert.deepEqual([s0.done, s0.total, s0.next], [0, lessons.length, 'start']);
  const s1 = summary(['start', 'map', 'gone-lesson']);
  assert.deepEqual([s1.done, s1.next], [2, 'card'], 'unknown ids are ignored; next is the first not done');
  assert.equal(summary(ids).next, null);
  assert.ok(s0.minutes >= 10);
});
t('PLUTO bct2020 → GEOID', () => {
  assert.equal(plutoTractGeoid('4012300'), '36081012300');
  assert.equal(plutoTractGeoid('4000100.0'), '36081000100');
  assert.equal(plutoTractGeoid(null), null);
});
t('DAC value parsing', () => {
  assert.equal(isDac('Designated as DAC'), true);
  assert.equal(isDac('Not Designated as DAC'), false);
  assert.equal(isDac('Yes'), true);
  assert.equal(isDac(''), false);
  assert.deepEqual(detectDacFields({ geoid: 'x', dac_designation: 'y' }, {}), { geoid: 'geoid', dac: 'dac_designation' });
});
t('relationship file parsing', () => {
  const txt = 'OID_TRACT_20|GEOID_TRACT_20|X|OID_TRACT_10|GEOID_TRACT_10|AREALAND_PART|AREAWATER_PART\n1|36081000100|a|2|36081000100|900|0\n1|36061000100|a|2|36061000100|900|0\n';
  assert.deepEqual(parseRelationship(txt, ['36081']), [{ g20: '36081000100', g10: '36081000100', land: 900 }]);
});
t('DAC crosswalk majority by land', () => {
  const rel = new Map([['A', [{ g20: 'A', g10: 'x', land: 70 }, { g20: 'A', g10: 'y', land: 30 }]]]);
  assert.equal(dacFor2020('A', rel, { x: true, y: false }).dac, true);
  assert.equal(dacFor2020('A', rel, { x: false, y: true }).dac, false);
  assert.equal(dacFor2020('A', null, null).dac, null);
});
t('utility rules', () => {
  const u = readCfg('utilities.json');
  assert.equal(lotUtility('11691', '081', u), 'psegli');
  assert.equal(lotUtility('11375', '081', u), 'coned');
  assert.equal(lotUtility('', '059', u), 'psegli');
});
t('income bands', () => {
  const b = readCfg('scoring.json').income_bands;
  assert.equal(incomeBand(45000, b), '<60k');
  assert.equal(incomeBand(100000, b), '100–150k');
  assert.equal(incomeBand(300000, b), '150k+');
  assert.equal(incomeBand(null, b), null);
});
t('homeowner age shares by band', () => {
  const bands = readCfg('scoring.json').targeting.owner_age_bands;
  const v = { B25007_002E: 100, B25007_003E: 5, B25007_004E: 10, B25007_005E: 15, B25007_006E: 20, B25007_007E: 10, B25007_008E: 10, B25007_009E: 20, B25007_010E: 8, B25007_011E: 2 };
  assert.deepEqual(ownerAgeShares(v, bands), { u45: 0.3, '45_64': 0.4, '65p': 0.3 });
  assert.equal(ownerAgeShares({ B25007_002E: 0 }, bands), null);
});
t('house size bands', () => {
  const bands = readCfg('scoring.json').targeting.size_bands;
  assert.equal(sizeBand(1200, 'sqft', bands), 'small');
  assert.equal(sizeBand(2500, 'sqft', bands), 'medium');
  assert.equal(sizeBand(4000, 'sqft', bands), 'large');
  assert.equal(sizeBand(5, 'rooms', bands), 'small');
  assert.equal(sizeBand(7.5, 'rooms', bands), 'large');
  assert.equal(sizeBand(null, 'sqft', bands), null);
});
t('home age bands', () => {
  const bands = readCfg('scoring.json').targeting.home_age_bands;
  assert.equal(homeAgeBand(1925, bands), 'pre1940');
  assert.equal(homeAgeBand(1939, bands), 'pre1940'); // ACS "1939 or earlier"
  assert.equal(homeAgeBand(1979, bands), '1940_79');
  assert.equal(homeAgeBand(1985, bands), '1980_99');
  assert.equal(homeAgeBand(2012, bands), '2000p');
  assert.equal(homeAgeBand(0, bands), null);
});
t('business at a home', () => {
  assert.equal(lotBusiness({ cls: 'A1', comarea: 0 }, ['Home Improvement Contractor']), 'Home Improvement Contractor');
  assert.equal(lotBusiness({ cls: 'A1' }, ['A', 'B', 'C']), 'A, B +1');
  assert.equal(lotBusiness({ cls: 'S1', comarea: 0 }, null), 'Store/office on site');
  assert.equal(lotBusiness({ cls: 'B2', comarea: 600 }, []), 'Store/office on site');
  assert.equal(lotBusiness({ cls: 'A1', comarea: 0 }, undefined), null);
});
t('Long Island parcels: fuel words, home types, never owner data', () => {
  assert.equal(fuelKey('Oil'), 'oil');
  assert.equal(fuelKey('Gas'), 'gas');
  assert.equal(fuelKey('Propane/LPG'), 'propane');
  assert.equal(fuelKey('Unknown'), null);
  assert.equal(fuelKey(null), null);
  const classes = readCfg('scoring.json').li_property_classes;
  const rec = { SWIS_PRINT_KEY_ID: '472089 0100-012.000-0001-005.000', PARCEL_ADDR: ' 57  SUNSET AV ', LOC_ZIP: '11701', CITYTOWN_NAME: 'Babylon',
    PROP_CLASS: '220', YR_BLT: 1952, SQFT_LIVING: 1640.4, FUEL_TYPE_DESC: 'Oil', HEAT_TYPE_DESC: 'Hot wtr/stm', PRIMARY_OWNER: 'SHOULD NOT APPEAR', MAIL_ADDR: 'NOPE' };
  const lot = parcelToLot(rec, { x: -73.425113, y: 40.688404 }, classes);
  assert.deepEqual({ ...lot }, { id: '472089 0100-012.000-0001-005.000', address: '57 SUNSET AV', zip: '11701', town: 'Babylon', cls: '220', units: 2,
    year: 1952, sqft: 1640, fuel: 'oil', heat: 'Hot wtr/stm', biz: false, lat: 40.688404, lon: -73.425113 });
  assert.ok(!JSON.stringify(lot).includes('SHOULD NOT') && !JSON.stringify(lot).includes('NOPE'));
  assert.equal(parcelToLot({ ...rec, PROP_CLASS: '270' }, { x: -73.4, y: 40.7 }, classes), null);   // mobile home: skipped
  assert.equal(parcelToLot({ ...rec, PARCEL_ADDR: '' }, { x: -73.4, y: 40.7 }, classes), null);     // no address: skipped
  assert.equal(parcelToLot({ ...rec, PROP_CLASS: '283' }, { x: -73.4, y: 40.7 }, classes).biz, true);
  assert.deepEqual(statRange({ features: [{ attributes: { LO: 5, HI: 900 } }] }), { lo: 5, hi: 900 });   // server upper-cases names
  assert.deepEqual(statRange({ features: [{ attributes: { lo: 1, hi: 2 } }] }), { lo: 1, hi: 2 });
  assert.throws(() => statRange({ features: [{ attributes: {} }] }), /no OBJECTID range/);
  const sqlCfg = readCfg('sources.json').li_parcels.fields;
  assert.ok(!sqlCfg.some((f) => /OWNER|MAIL/.test(f)), 'owner and mailing fields are never requested');
});
t('walk-list files: compact format round-trips', () => {
  const rows = [{ address: '1 A ST', zip: '11375', units: 2, rental: true, biz: null, fuel: 'oil', lat: 40.123456789, lon: -73.987654321, score: 80 },
                { address: '3 A ST', units: 1, rental: false, lat: 40.1, lon: -73.9, score: 70 }];
  const back = unpackWalk(JSON.parse(JSON.stringify(packWalk(rows))));
  assert.equal(back[0].rental, true);
  assert.equal(back[1].rental, false);
  assert.equal(back[0].fuel, 'oil');
  assert.equal(back[0].lat, 40.12346);
  assert.equal(back[1].fuel, null);
  assert.deepEqual(unpackWalk([{ address: 'old' }]), [{ address: 'old' }]);   // old files still read
  const find = tractLocator([{ type: 'Feature', properties: { geoid: 'X' }, geometry: { type: 'Polygon', coordinates: [[[-73.5, 40.6], [-73.4, 40.6], [-73.4, 40.7], [-73.5, 40.7], [-73.5, 40.6]]] } }]);
  assert.equal(find(-73.45, 40.65).geoid, 'X');
  assert.equal(find(-73.2, 40.65), null);
});
t('lot score bounds', () => {
  const c = readCfg('scoring.json').lot;
  assert.equal(lotScore({ units: 1, year: 1950 }, 95, c), 100);
  assert.equal(lotScore({ units: 4, year: 2005 }, 5, c), 0);
  assert.equal(lotScore({ units: 1, year: 2005, fuel: 'oil' }, 50, c), 70);  // +10 small, +10 oil on record
  assert.equal(lotScore({ units: 1, year: 2005, fuel: 'gas' }, 50, c), 60);
});
t('Queens address walk order', () => {
  assert.deepEqual(addrKey('123-45 88 AVENUE'), { street: '88 AVENUE', side: 1, num: 1230045 });
  assert.deepEqual(addrKey('111-30 1/2 145 STREET'), { street: '145 STREET', side: 0, num: 1110030.5 });
  const rows = ['123-46 88 AVENUE', '123-45 88 AVENUE', '123-47 88 AVENUE', '10 ARCH ST'].map((address) => ({ address }));
  assert.deepEqual(rows.sort(compareLots).map((r) => r.address), ['123-46 88 AVENUE', '123-45 88 AVENUE', '123-47 88 AVENUE', '10 ARCH ST']);
});
t('boundary: in vs out', () => {
  const b = readCfg('turf_boundary.geojson');
  assert.equal(pointInFeatureCollection([-73.80, 40.72], b), true);  // Queens
  assert.equal(pointInFeatureCollection([-73.60, 40.70], b), true);  // Nassau
  assert.equal(pointInFeatureCollection([-73.76, 41.03], b), false); // White Plains
  assert.equal(pointInFeatureCollection([-73.54, 41.05], b), false); // Stamford CT
  // All of PSEG Long Island's territory is in
  assert.equal(pointInFeatureCollection([-72.66, 40.92], b), true);  // Riverhead
  assert.equal(pointInFeatureCollection([-71.95, 41.03], b), true);  // Montauk
  assert.equal(pointInFeatureCollection([-72.28, 41.14], b), true);  // Orient
  assert.equal(pointInFeatureCollection([-72.34, 41.07], b), true);  // Shelter Island
  assert.equal(pointInFeatureCollection([-72.39, 40.88], b), true);  // Southampton
  assert.equal(pointInFeatureCollection([-73.13, 40.73], b), true);  // Islip
  assert.equal(pointInFeatureCollection([-73.25, 40.63], b), true);  // Fire Island
  assert.equal(pointInFeatureCollection([-73.92, 40.56], b), true);  // Breezy Point (Rockaways)
  assert.equal(pointInFeatureCollection([-72.00, 41.27], b), false); // Fishers Island (not PSEG LI)
  assert.equal(pointInFeatureCollection([-72.37, 41.29], b), false); // Old Saybrook CT
  assert.equal(pointInFeatureCollection([-72.92, 41.30], b), false); // New Haven CT
  assert.equal(pointInFeatureCollection([-74.15, 40.58], b), false); // Staten Island interior
});

t('share of a polygon inside another', () => {
  const box = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
  assert.equal(shareInside(box(0, 0, 1, 1), box(-1, -1, 2, 2)), 1);
  assert.equal(shareInside(box(0, 0, 1, 1), box(0.5, 0, 2, 1)), 0.5);
  assert.equal(shareInside(box(0, 0, 1, 1), box(5, 5, 6, 6)), 0);
});

t('Supabase SQL matches config/team.json (reps, statuses, follow-ups)', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', '001_team_tracking.sql'), 'utf8');
  const team = readCfg('team.json');
  // Active reps after every migration: 001 seeds the team, later files deactivate or add reps.
  const files = fs.readdirSync(path.join(ROOT, 'supabase')).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
  const active = [];
  for (const f of files) {
    const q = fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8').replace(/--.*$/gm, '');
    for (const m of q.matchAll(/insert into public\.reps \(name, is_admin\) values ([^;]+?)(?:on conflict[^;]*)?;/g))
      for (const [, name, admin] of m[1].matchAll(/\('([^']+)', (true|false)\)/g)) if (!active.some((r) => r.name === name)) active.push({ name, admin: admin === 'true' });
    for (const [, name] of q.matchAll(/update public\.reps set active = false where name = '([^']+)'/g)) active.splice(active.findIndex((r) => r.name === name), 1);
    for (const [, names] of q.matchAll(/update public\.reps set is_admin = true where name in \(([^)]+)\)/g))
      for (const [, name] of names.matchAll(/'([^']+)'/g)) { const r = active.find((x) => x.name === name); if (r) r.admin = true; }
  }
  assert.deepEqual(active, team.reps.map(({ name, admin }) => ({ name, admin })));
  assert.deepEqual(team.reps.map((r) => r.name), ['Matt', 'Gio', 'Kai', 'Ash', 'Christian']);
  const lists = (col) => [...sql.matchAll(new RegExp(`${col} in \\(([^)]+)\\)`, 'g'))].map((m) => [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]));
  assert.deepEqual(lists('status'), [team.knock_statuses.map((x) => x.key), team.turf_statuses.map((x) => x.key)]);
  assert.deepEqual(lists('followup'), [team.followups.map((x) => x.key)]);
  assert.match(sql, new RegExp(`char_length\\(t\\) <= ${team.note_max}`));
  // Appointment outcomes: the newest migration that sets the list (007, then 010) must match team.json.
  const outLists = files.map((f) => fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8')).filter((q) => /appointment_updates/.test(q))
    .map((q) => q.match(/status in \(('scheduled'[^)]+)\)/)).filter(Boolean);
  assert.deepEqual([...outLists.pop()[1].matchAll(/'([^']+)'/g)].map((x) => x[1]), team.appointment_statuses.map((x) => x.key), 'appointment outcomes match team.json');
  const tagSql = fs.readFileSync(path.join(ROOT, 'supabase', '005_area_tags.sql'), 'utf8');
  assert.match(tagSql, new RegExp(`char_length\\(btrim\\(label\\)\\) between 1 and ${team.tag_max} and public\\.clean_note\\(label\\)`), 'tag length + clean rule match team.json');
});
t('app config: publishable key accepted, secret keys refused', () => {
  const team = readCfg('team.json');
  const jwt = (role) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ role })).toString('base64url')}.sig`;
  assert.equal(checkSupabase({ url: '', anon_key: '' }).ok, false);
  assert.equal(checkSupabase({ url: 'https://abcd1234.supabase.co/', anon_key: 'sb_publishable_xyz' }).url, 'https://abcd1234.supabase.co');
  assert.equal(checkSupabase({ url: 'https://abcd1234.supabase.co', anon_key: jwt('anon') }).ok, true);
  assert.equal(checkSupabase({ url: 'https://abcd1234.supabase.co', anon_key: jwt('service_role') }).secret, true);
  assert.equal(checkSupabase({ url: 'https://abcd1234.supabase.co', anon_key: 'sb_secret_abc' }).secret, true);
  assert.equal(checkSupabase({ url: 'http://evil.example.com', anon_key: 'sb_publishable_x' }).ok, false);
  const app = buildAppConfig({ url: 'https://abcd1234.supabase.co', anon_key: 'sb_publishable_x' }, team);
  assert.equal(app.supabase.key, 'sb_publishable_x');
  assert.equal(app.statuses.length, 5);
  assert.equal(buildAppConfig({}, team).supabase, null);
  const geo = buildAppConfig({}, team, readCfg('sources.json').geocoder).geocoder;    // address search settings reach the map, minus the note
  assert.equal(geo.note, undefined);
  assert.ok(geo.max_results > 0 && geo.timeout_seconds > 0 && geo.services.length >= 2);
  for (const sv of geo.services) {
    assert.match(sv.url, /^https:\/\//, `${sv.name}: https only`);
    assert.ok(['arcgis', 'geosearch'].includes(sv.type), `${sv.name}: unknown type ${sv.type}`);
    if (sv.type === 'arcgis') { assert.match(sv.url, /findAddressCandidates$/); assert.ok(sv.min_score > 0); }
    if (sv.needs_key) assert.equal(typeof sv.key, 'string', `${sv.name}: key goes in config (empty = skipped)`);
  }
  assert.ok(geo.services.some((sv) => !sv.needs_key || sv.key), 'at least one address service works without a key');
  assert.equal(geo.search_extent.spatialReference.wkid, 4326, 'the locator reads a plain box in its own UTM coordinates and finds nothing');
  const sv = buildAppConfig({}, team, null, null, readCfg('sources.json').street_view).street_view;   // Street View links reach the map
  for (const k of ['street_url', 'aerial_url']) { assert.match(sv[k], /^https:\/\//); assert.ok(sv[k].includes('{lat}') && sv[k].includes('{lon}'), `${k} needs {lat} and {lon}`); }
  assert.equal(sv.note, undefined);
  assert.equal(buildAppConfig({}, team).street_view, null);
  assert.ok(buildAppConfig({}, team).appt_bubble_below_zoom >= 10, 'appointment count bubbles: zoom threshold reaches the map');
});

// ---------- end-to-end on fixtures ----------
console.log('pipeline');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'turfscope-'));
const RAW = path.join(tmp, 'raw'), OUT = path.join(tmp, 'out'), EXP = path.join(tmp, 'exports');
fs.mkdirSync(RAW, { recursive: true });

const sq = (lon, lat, d = 0.01) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
const tract = (geoid, lon, lat) => ({ type: 'Feature', geometry: sq(lon, lat), properties: { GEOID: geoid, INTPTLON: String(lon), INTPTLAT: `+${lat}` } });
const T = { queens: '36081000100', rock: '36081000200', nassau: '36059000300', suffolk: '36103000600', suffolkSplit: '36103000601', outside: '36103000400', manhattan: '36061000500' };

fs.writeFileSync(path.join(RAW, 'tracts_geo.json'), JSON.stringify({ type: 'FeatureCollection', features: [
  tract(T.queens, -73.80, 40.72), tract(T.rock, -73.80, 40.59), tract(T.nassau, -73.60, 40.70),
  tract(T.suffolk, -71.95, 41.03), tract(T.suffolkSplit, -71.93, 41.03), tract(T.outside, -72.00, 41.27), tract(T.manhattan, -73.98, 40.76),
] }));

const acsV = (o) => ({
  B19013_001E: 95000, B19001_001E: 1000, B19001_012E: 200, B19001_013E: 150, B19001_014E: 650,
  B25040_001E: 1000, B25040_002E: 400, B25040_003E: 50, B25040_004E: 100, B25040_005E: 450, B25040_010E: 0,
  B25035_001E: 1955, B25024_001E: 1200, B25024_002E: 600, B25024_003E: 100, B25024_004E: 200, B25024_005E: 70,
  B25003_001E: 1000, B25003_002E: 700, B25034_001E: 1000, B25034_007E: 300, B25034_011E: 400,
  B25007_002E: 700, B25007_004E: 70, B25007_006E: 210, B25007_008E: 140, B25007_009E: 280, B25018_001E: 6.2,
  B03002_001E: 2000, B03002_003E: 800, B03002_004E: 200, B03002_006E: 400, B03002_012E: 600,
  B16001_001E: 1900, B16001_002E: 1100, B16001_003E: 400, B16001_005E: 100, B16001_066E: 300, B16001_068E: 150, B16001_075E: 100, B16001_077E: 50,
  B05006_001E: 700, B05006_145E: 200, B05006_172E: 150, B05006_051E: 60,
  B19059_001E: 1000, B19059_002E: 380, B19055_001E: 1000, B19055_002E: 450,
  B25081_001E: 700, B25081_009E: 280, B25077_001E: 610000, ...o,
});
fs.writeFileSync(path.join(RAW, 'acs_tracts.json'), JSON.stringify({
  year: 2024, pre1980_codes: ['B25034_007E', 'B25034_011E'],
  languages: languageCodes(LANG_LABELS, 'B16001'), birthplaces: birthplaceCodes(BIRTH_LABELS),
  rows: Object.values(T).filter((g) => g !== T.suffolkSplit).map((g) => ({ geoid: g, name: g, v: acsV(g === T.nassau ? { B19013_001E: 140000, B25007_009E: 0, B25007_004E: 350, B16001_003E: 50, B16001_066E: 0, B16001_075E: 400, B25081_009E: 140 } : {}) })),
}));

const lot = (tract, address, zip, units, year, lon, lat) => ({ bbl: address, boro: 'QN', block: 1, address, zip, cls: units <= 1 ? 'A1' : units === 2 ? 'B1' : 'C0', units, year, sqft: units <= 1 ? 1400 : 2800, lat, lon, tract });
const lots = [];
for (let i = 0; i < 30; i++) lots.push(lot(T.queens, `${100 + i} 88 AVENUE`, '11375', i % 3 === 0 ? 3 : 1, 1940, -73.80, 40.72));
lots.push(lot(T.queens, '1 BIG TOWER', '11375', 40, 1965, -73.80, 40.72)); // 5+ units: counted, not listed
for (let i = 0; i < 20; i++) lots.push(lot(T.rock, `${200 + i} BEACH 90 STREET`, '11693', 2, 1925, -73.80, 40.59));
lots[1].cls = 'S1'; // one-family with a store
fs.writeFileSync(path.join(RAW, 'pluto_lots.json'), JSON.stringify(lots));
// Long Island homes from the state roll: two in the Nassau tract (one oil), one outside every tract.
fs.writeFileSync(path.join(RAW, 'li_parcels.json'), JSON.stringify([
  { id: 'LI-1', address: '12 ELM ST', zip: '11758', town: 'Oyster Bay', cls: '210', units: 1, year: 1955, sqft: 1500, fuel: 'oil', heat: 'Hot air', biz: false, lat: 40.70, lon: -73.60 },
  { id: 'LI-2', address: '14 ELM ST', zip: '11758', town: 'Oyster Bay', cls: '220', units: 2, year: null, sqft: null, fuel: null, heat: null, biz: false, lat: 40.701, lon: -73.592 },
  { id: 'LI-3', address: '9 FAR RD', zip: '11901', town: 'Riverhead', cls: '210', units: 1, year: null, sqft: null, fuel: null, heat: null, biz: false, lat: 40.95, lon: -72.66 },
]));
// 2020 precinct results: one precinct covering the Queens tract (and some empty land beside it).
fs.writeFileSync(path.join(RAW, 'precincts.json'), JSON.stringify({ year: 2020, precincts: [
  { id: '36081-1', county: '081', dem: 700, rep: 280, total: 1000, geometry: { type: 'Polygon', coordinates: [[[-73.81, 40.71], [-73.79, 40.71], [-73.79, 40.73], [-73.81, 40.73], [-73.81, 40.71]]] } },
  { id: '36059-1', county: '059', dem: 450, rep: 530, total: 1000, geometry: { type: 'Polygon', coordinates: [[[-73.61, 40.69], [-73.59, 40.69], [-73.59, 40.71], [-73.61, 40.71], [-73.61, 40.69]]] } },
] }));
// Official 2024 NYC election districts: the same Queens area, newer results (these win in NYC).
fs.writeFileSync(path.join(RAW, 'precincts_nyc.json'), JSON.stringify({ year: 2024, precincts: [
  { id: 'ED 23001', county: '081', dem: 550, rep: 430, total: 1000, geometry: { type: 'Polygon', coordinates: [[[-73.81, 40.71], [-73.79, 40.71], [-73.79, 40.73], [-73.81, 40.73], [-73.81, 40.71]]] } },
] }));
// Mortgage applications (HMDA): Queens approves almost everyone, Nassau less so, Rockaway has only 5 (leans on Queens County).
// No HMDA in Suffolk → only one part (paid-off homes) → no level.
fs.writeFileSync(path.join(RAW, 'hmda_tracts.json'), JSON.stringify({ year: 2024, tracts: {
  [T.queens]: { apps: 100, approved: 95, credit_denied: 1 }, [T.rock]: { apps: 5, approved: 2, credit_denied: 2 }, [T.nassau]: { apps: 80, approved: 50, credit_denied: 15 },
} }));
fs.writeFileSync(path.join(RAW, 'business_by_bbl.json'), JSON.stringify({ '103 88 AVENUE': ['Home Improvement Contractor'] }));
// Villages with their own electric utility: one covers the whole Suffolk tract, one a quarter of Nassau's.
const vbox = (x0, y0, x1, y1) => ({ type: 'Polygon', coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
fs.writeFileSync(path.join(RAW, 'muni_places.json'), JSON.stringify({ type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { NAME: 'Greenport village' }, geometry: vbox(-71.97, 41.01, -71.94, 41.05) },
  { type: 'Feature', properties: { NAME: 'Freeport village' }, geometry: vbox(-73.595, 40.68, -73.58, 40.72) },
] }));
fs.writeFileSync(path.join(RAW, 'dac_2010.json'), JSON.stringify({ '36081000150': true, '36081000200': false }));
fs.writeFileSync(path.join(RAW, 'tract_rel.json'), JSON.stringify([
  { g20: T.queens, g10: '36081000150', land: 800 }, { g20: T.queens, g10: '36081000160', land: 200 },
]));

const env = { ...process.env, RAW_DIR: RAW, OUT_DIR: OUT, EXPORT_DIR: EXP };
execFileSync(process.execPath, [path.join(ROOT, 'm2-score/build-tracts.js')], { env, stdio: 'inherit' });
execFileSync(process.execPath, [path.join(ROOT, 'm4-walklists/build.js')], { env, stdio: 'inherit' });

const fc = JSON.parse(fs.readFileSync(path.join(OUT, 'tracts.geojson'), 'utf8'));
const by = Object.fromEntries(fc.features.map((f) => [f.properties.geoid, f.properties]));

t('only active counties inside the boundary are kept', () => {
  assert.deepEqual(Object.keys(by).sort(), [T.queens, T.rock, T.nassau, T.suffolk, T.suffolkSplit].sort());
});
t('utility split: Queens=Con Ed, Rockaway/Nassau/Suffolk=PSEG LI', () => {
  assert.equal(by[T.suffolkSplit].utility, 'psegli');
  assert.equal(by[T.queens].utility, 'coned');
  assert.equal(by[T.rock].utility, 'psegli');
  assert.equal(by[T.nassau].utility, 'psegli');
});
t('NYC homes from PLUTO, Nassau from ACS estimate', () => {
  assert.equal(by[T.queens].homes, 30);
  assert.equal(by[T.queens].homes_source, 'pluto');
  assert.equal(by[T.queens].multifamily_5plus_lots, 1);
  assert.equal(by[T.nassau].homes_source, 'acs_est');
  assert.equal(by[T.nassau].homes, 820); // 600 + 100 + 200/2 + 70/3.5
});
t('DAC via 2010→2020 crosswalk', () => {
  assert.equal(by[T.queens].dac, true);
  assert.equal(by[T.queens].dac_share, 0.8);
  assert.equal(by[T.rock].dac, false);
});
t('scores are 0–100 and sorted', () => {
  const s = fc.features.map((f) => f.properties.score);
  s.forEach((x) => assert.ok(x >= 0 && x <= 100));
  assert.deepEqual(s, [...s].sort((a, b) => b - a));
  assert.equal(by[T.nassau].income_band, '100–150k');
});
t('tract with no ACS data borrows from the nearest tract in the same county', () => {
  const s = by[T.suffolkSplit];
  assert.equal(s.estimated_from, T.suffolk);
  assert.equal(s.homes, by[T.suffolk].homes); // same land area in the fixture
  assert.equal(s.median_income, by[T.suffolk].median_income);
  assert.equal(by[T.suffolk].estimated_from, null);
});
t('Financing-ready on the map: levels across the turf, card numbers, filter bands in the summary', () => {
  assert.deepEqual([by[T.queens], by[T.rock], by[T.nassau]].map((p) => p.financing.level), ['high', 'medium', 'low']);
  const q = by[T.queens].financing;
  assert.deepEqual([q.apps, q.paid_off, q.home_value, q.year], [100, 0.4, 610000, 2024]);
  assert.ok(q.approval > 0.94 && q.credit_denials < 0.02);
  assert.ok(by[T.rock].financing.approval > 0.8, 'only 5 applications: pulled toward Queens County');
  assert.equal(by[T.suffolk].financing, null);
  const summary = JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.targeting.financing_bands.map((b) => b.key), ['fin_med', 'fin_high']);
  assert.equal(summary.targeting.financing_year, 2024);
  assert.equal(by[T.queens].parts.financing, undefined);
});
t('municipal electric villages: majority → own utility, partial → flagged', () => {
  assert.equal(by[T.suffolk].utility, 'muni');
  assert.deepEqual(by[T.suffolk].muni, { label: 'Greenport Electric', share: 1 });
  assert.equal(by[T.nassau].utility, 'psegli');
  assert.equal(by[T.nassau].muni.label, 'Freeport Electric');
  assert.ok(by[T.nassau].muni.share > 0.2 && by[T.nassau].muni.share < 0.3);
  assert.equal(by[T.queens].muni, null);
});
t('targeting: homeowner age, house size, turf-wide age average', () => {
  assert.deepEqual(by[T.queens].owner_age, { u45: 0.1, '45_64': 0.5, '65p': 0.4 });
  assert.equal(by[T.queens].size_basis, 'sqft');
  assert.equal(by[T.queens].size_value, 1400);      // 20 one-family (1,400 sq ft) vs 10 three-family lots
  assert.equal(by[T.queens].size_band, 'small');
  assert.equal(by[T.nassau].size_basis, 'rooms');
  assert.equal(by[T.nassau].size_band, 'medium');   // 6.2 median rooms
  const summary = JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.targeting.income_bands, ['<60k', '60–100k', '100–150k', '150k+']);
  assert.deepEqual(summary.targeting.oil_bands.map((b) => b.min), [0.25, 0.4, 0.6]);
  assert.equal(summary.targeting.oil_focus.utility, 'psegli');
  assert.ok(summary.targeting.oil_bands.some((b) => b.key === summary.targeting.oil_focus.oil_band), 'oil focus points at a real band');
  assert.equal(summary.targeting.oil_color_breaks.length, 4);
  assert.ok(summary.targeting.owner_age_avg['65p'] > 0 && summary.targeting.owner_age_avg['65p'] < 0.4);
});
t('who lives here on tracts + language filter choices in the summary', () => {
  const q = by[T.queens];
  assert.equal(q.english_only, 0.58);
  assert.deepEqual(q.languages.map(([n]) => n), ['Spanish', 'Bengali', 'Chinese']);
  assert.equal(q.limited_english, 0.16);
  assert.equal(q.born_abroad, 0.35);
  assert.deepEqual(q.birthplaces.map(([n]) => n), ['Dominican Republic', 'Guyana', 'China']);
  assert.equal(q.race.hispanic, 0.3);
  assert.equal(by[T.nassau].languages[0][0], 'Chinese');
  assert.deepEqual(by[T.suffolkSplit].languages, by[T.suffolk].languages);   // borrowed with the rest of the ACS data
  const summary = JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.targeting.languages, ['Spanish', 'Bengali', 'Chinese']);   // most speakers across the turf first
  assert.equal(summary.targeting.language_min_share, 0.15);
  assert.deepEqual({ ...q.retired }, { retirement_income: 0.38, social_security: 0.45 });
  assert.deepEqual(summary.targeting.retired_bands.map((b) => b.min), [0.25, 0.35, 0.45]);
  assert.deepEqual({ ...q.vote }, { dem: 0.55, rep: 0.43, votes: 1000, year: 2024 });        // NYC: official 2024 districts win over 2020
  assert.deepEqual({ ...by[T.nassau].vote }, { dem: 0.45, rep: 0.53, votes: 1000, year: 2020 }); // Long Island: 2020 file
  assert.equal(by[T.suffolk].vote, null);                                                   // no precinct there
  assert.equal(summary.targeting.vote_year, 2024);
  assert.deepEqual({ ...summary.targeting.vote_years }, { Queens: 2024, Nassau: 2020 });
  assert.deepEqual(summary.targeting.vote_bands.map((b) => b.min), [0.5, 0.6, 0.7]);
  // Race is background only: not in the score parts, not a filter choice.
  assert.ok(!Object.keys(q.parts).some((k) => /race|hispanic|white|black|asian/.test(k)));
  assert.ok(!JSON.stringify(summary.targeting).match(/race|hispanic/i));
});
t('home age, renters and home businesses on tracts', () => {
  const q = by[T.queens];
  assert.equal(q.year_built, 1940);          // median of the lots (PLUTO)
  assert.equal(q.home_age_band, '1940_79');
  assert.equal(q.renter, 0.3);
  assert.equal(q.renter_heavy, false);
  assert.equal(q.rental_unit_lots, 10);      // the 3-family lots
  assert.equal(q.business_lots, 2);          // one licensed, one mixed-use class
  assert.equal(by[T.nassau].year_built, 1955); // ACS median
  assert.equal(by[T.nassau].rental_unit_lots, null);
});
t('summary carries scoring weights for the map card', () => {
  const summary = JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.weights, readCfg('scoring.json').weights);
});
t('walk lists: 1–4 units only, ordered, CSV written', () => {
  const q = unpackWalk(JSON.parse(fs.readFileSync(path.join(OUT, 'walklists', `${T.queens}.json`), 'utf8')));
  assert.equal(q.length, 30);
  assert.ok(!q.some((r) => r.units >= 5));
  assert.equal(q[0].address, '100 88 AVENUE'); // even side first
  assert.equal(q[1].sqft, 1400);
  assert.equal(q[0].rental, true);                         // 3-family
  assert.equal(q[1].rental, false);
  assert.equal(q.find((r) => r.address === '101 88 AVENUE').biz, 'Store/office on site');
  assert.equal(q[1].biz, null);
  assert.equal(q.find((r) => r.address === '103 88 AVENUE').biz, 'Home Improvement Contractor');
  assert.equal(q[1].age, '1940_79');
  assert.equal(q[1].size, 'small');
  const idx = JSON.parse(fs.readFileSync(path.join(OUT, 'walklists', 'index.json'), 'utf8'));
  assert.equal(idx[T.rock], 20);
  assert.ok(fs.readFileSync(path.join(EXP, 'walklists_all.csv'), 'utf8').startsWith('tract,address'));
});
t('Long Island walk list from the state roll: placed by location, oil on record first-class', () => {
  const idx = JSON.parse(fs.readFileSync(path.join(OUT, 'walklists', 'index.json'), 'utf8'));
  assert.equal(idx[T.nassau], 2);                         // the Riverhead house is outside every fixture tract
  const n = unpackWalk(JSON.parse(fs.readFileSync(path.join(OUT, 'walklists', `${T.nassau}.json`), 'utf8')));
  assert.deepEqual(n.map((r) => r.address), ['12 ELM ST', '14 ELM ST']);
  assert.equal(n[0].fuel, 'oil');
  assert.equal(n[0].bbl, 'LI-1');
  assert.equal(n[0].heat, 'Hot air');
  assert.equal(n[1].rental, true);                        // two-family
  assert.equal(n[1].utility, 'muni');                     // inside the fixture's Freeport village box
  assert.equal(n[0].score - n[1].score >= 10, true);      // oil on record + pre-1980 lift the first house
});

fs.rmSync(tmp, { recursive: true, force: true });

// ---------- door pins and turf cuts: pure helpers (m3-map/turfcut.js) + config ----------
t('turf cuts: point in shape, shape rules, house keys, snapping to a pinned door', () => {
  const c = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'turfcut.js'), 'utf8'), { window: c });
  const TC = c.TurfCut;
  const sq = [[40.712, -73.795], [40.716, -73.795], [40.716, -73.789], [40.712, -73.789]];
  assert.ok(TC.pointInShape(40.714, -73.792, sq), 'inside');
  assert.ok(!TC.pointInShape(40.718, -73.792, sq), 'north of it');
  assert.ok(!TC.pointInShape(40.714, -73.799, sq), 'west of it');
  assert.equal(TC.shapeProblem(sq), null);
  assert.match(TC.shapeProblem(sq.slice(0, 2)), /3 corners/);
  assert.match(TC.shapeProblem([[40.712, -73.795], [40.716, -73.789], [40.716, -73.795], [40.712, -73.789]]), /cross/, 'a bow tie');
  assert.match(TC.shapeProblem([[40.7, -73.8], [40.71, -73.8], [43, -73.8]]), /inside the turf area/);
  assert.match(TC.shapeProblem(Array.from({ length: 61 }, (_, i) => [40.7 + 0.01 * Math.cos(i / 10), -73.8 + 0.01 * Math.sin(i / 10)]), 60), /at most 60/);
  assert.equal(TC.houseKey(40.7123456, -73.8123456), 'P 40.71235 -73.81235');
  assert.match(TC.houseKey(40.7123456, -73.8123456), /^[0-9A-Za-z][0-9A-Za-z ./-]{3,39}$/, 'a house key passes the knocks.bbl rule (002)');
  const pins = [{ bbl: 'a', lat: 40.71400, lon: -73.79200 }, { bbl: 'b', lat: 40.71406, lon: -73.79200 }];   // about 7 m apart
  assert.equal(TC.nearestPin(pins, 40.71401, -73.79200, 8).bbl, 'a', 'snaps to the closest pin');
  assert.equal(TC.nearestPin(pins, 40.71500, -73.79200, 8), null, '100 m away is a new house');
  assert.ok(Math.abs(TC.metres(40.714, -73.792, 40.715, -73.792) - 111.2) < 1, '0.001 degrees of latitude is about 111 m');
  const cuts = [{ shape: sq, rep: 'Christian' }, { shape: sq, rep: 'Kai', ended_at: '2026-12-01' }];
  assert.equal(TC.cutsAt(cuts, 40.714, -73.792).map((x) => x.rep).join(), 'Christian', 'removed cuts don\'t count');
  assert.equal(JSON.stringify(TC.cleanShape([[40.71234567, -73.79876543]])), '[[40.712346,-73.798765]]');
});
t('door pins: the address of a spot (reverse lookup) only counts with a house number close by', () => {
  const c = {};
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'search.js'), 'utf8'), { window: c, URLSearchParams });
  const { reverseUrl, fromReverse } = c.TurfSearch;
  const arc = { type: 'arcgis', url: 'https://x/GeocodeServer/reverseGeocode', max_metres: 40 };
  const gs = { type: 'geosearch', url: 'https://g/v2/reverse', max_metres: 40 };
  const u = new URL(reverseUrl(arc, 40.687, -73.8038));
  assert.deepEqual(JSON.parse(u.searchParams.get('location')), { x: -73.8038, y: 40.687, spatialReference: { wkid: 4326 } });
  assert.equal(u.searchParams.get('f'), 'json');
  assert.equal(new URL(reverseUrl({ ...arc, key: 'k' }, 40.687, -73.8038)).searchParams.get('token'), 'k');
  assert.equal(new URL(reverseUrl(gs, 40.687, -73.8038)).searchParams.get('point.lat'), '40.687');
  const near = { address: { Match_addr: '138-04 109th Ave, Jamaica, NY, 11435', Addr_type: 'PointAddress' }, location: { x: -73.80385, y: 40.68702 } };
  assert.equal(fromReverse(arc, near, 40.687, -73.8038).address, '138-04 109th Ave, Jamaica, NY 11435');
  assert.equal(fromReverse(arc, { ...near, location: { x: -73.8038, y: 40.6880 } }, 40.687, -73.8038), null, '110 m away: type it instead');
  assert.equal(fromReverse(arc, { address: { Match_addr: '109th Ave, Jamaica, NY', Addr_type: 'StreetName' }, location: near.location }, 40.687, -73.8038), null, 'a street is not a house');
  assert.equal(fromReverse(arc, { error: { message: 'x' } }, 40.687, -73.8038), null);
  const g = { features: [{ geometry: { coordinates: [-73.80383, 40.68701] }, properties: { name: '138-04 109 AVENUE', borough: 'Queens', postalcode: '11435', confidence: 0.9 } }] };
  assert.equal(fromReverse(gs, g, 40.687, -73.8038).address, '138-04 109 AVENUE, Queens, NY 11435');
  const sources = readCfg('sources.json');
  assert.ok(sources.geocoder.reverse.length >= 2 && sources.geocoder.reverse.every((x) => x.url && x.max_metres > 0 && ['arcgis', 'geosearch'].includes(x.type)));
});
t('door pins and turf cuts: config matches 018', () => {
  const team = readCfg('team.json');
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', '018_door_pins_and_turf_cuts.sql'), 'utf8');
  const keys = team.knock_statuses.map((x) => x.key);
  assert.deepEqual(team.door_pins.statuses, ['no_answer', 'not_interested', 'interested', 'come_back'], 'the four door buttons');
  assert.ok(team.door_pins.statuses.every((k) => keys.includes(k)));
  assert.deepEqual(team.door_pins.statuses.map((k) => team.knock_statuses.find((x) => x.key === k).label), ['Not home', 'Not interested', 'Warm lead', 'Call back']);
  assert.ok(team.door_pins.show_days > 0 && team.door_pins.snap_metres > 0 && team.door_pins.show_from_zoom >= 12);
  assert.match(sql, new RegExp(`char_length\\(btrim\\(name\\)\\) between 1 and ${team.turf_cut.name_max} and public\\.clean_note\\(name\\)`), 'cut name length + clean rule match team.json');
  assert.match(sql, new RegExp(`between 3 and ${team.turf_cut.max_points}\\b`), 'most corners match team.json');
  assert.ok(!/grant[^;]*delete[^;]*turf_cuts/i.test(sql), 'cuts are history: no delete');
  const app = buildAppConfig({ url: 'https://abcd1234.supabase.co', key: 'sb_publishable_x' }, team, null, null, null);
  assert.deepEqual(app.door_pins, team.door_pins);
  assert.deepEqual(app.turf_cut, team.turf_cut);
  const html = fs.readFileSync(path.join(ROOT, 'm3-map', 'index.html'), 'utf8');
  assert.match(html, /<script src="turfcut\.js"><\/script>/, 'the page loads the helpers');
});

// ---------- team sync (m3-map/team.js) against a fake Supabase ----------
console.log('team');
const at = async (name, fn) => { await fn(); passed++; console.log('  ✓', name); };
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'm3-map', 'team.js'), 'utf8'), { window: ctx });
const team = readCfg('team.json');
const makeTeam = () => fakeSupabase({
  users: { 'gio@x.com': 'pw-gio', 'matt@x.com': 'pw-matt', 'stranger@x.com': 'pw-s' },
  reps: [
    { id: 2, name: 'Matt', email: 'matt@x.com', is_admin: false },
    { id: 3, name: 'Cody', email: 'cody@x.com', is_admin: false, active: false },   // left the team
    { id: 4, name: 'Gio', email: 'Gio@x.com', is_admin: true },
    { id: 5, name: 'Kai', email: null, is_admin: false },
    { id: 6, name: 'Ash', email: null, is_admin: false },
  ],
  statuses: team.knock_statuses.map((s) => s.key),
});
let clock = Date.parse('2026-09-24T15:00:00Z');
let ids = 0;
const app = (sb, storage) => ctx.TurfTeam.createTeam({
  supabase: { url: 'https://abcd1234.supabase.co', key: 'sb_publishable_x' },
  storage, fetch: sb.fetch, now: () => clock, uuid: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
});
const TR = '36081019400';

await at('not set up → disabled, no network calls', async () => {
  const k = ctx.TurfTeam.createTeam({ supabase: null, storage: memoryStorage(), fetch: () => { throw new Error('no'); }, uuid: () => 'x' });
  assert.equal(k.enabled, false);
  assert.equal(k.signedIn(), false);
});
await at('sign in: wrong password refused, right one confirms the rep', async () => {
  const sb = makeTeam(); const k = app(sb, memoryStorage());
  await assert.rejects(k.signIn('gio@x.com', 'nope'), /Invalid login/);
  const me = await k.signIn(' gio@x.com ', 'pw-gio');
  assert.deepEqual({ ...me }, { name: 'Gio', is_admin: true });
});
await at('login that is not on the team cannot record', async () => {
  const sb = makeTeam(); const k = app(sb, memoryStorage());
  assert.equal(await k.signIn('stranger@x.com', 'pw-s'), null);
  assert.throws(() => k.record('4012345678', TR, 'booked'), /Sign in/);
});
await at('knock saves to the database and shows as latest', async () => {
  const sb = makeTeam(); const k = app(sb, memoryStorage());
  await k.signIn('matt@x.com', 'pw-matt');
  k.record('4012345678', TR, 'come_back', 'after_5pm');
  await k.flush();
  assert.equal(sb.knocks.length, 1);
  assert.equal(sb.knocks[0].followup, 'after_5pm');
  assert.equal(k.pendingCount(), 0);
  assert.equal(k.latest('4012345678').status, 'come_back');
  assert.equal(k.latest('4012345678').pending, false);
});
await at('no signal: knock waits on the phone, survives a reload, syncs later', async () => {
  const sb = makeTeam(); const storage = memoryStorage(); const k = app(sb, storage);
  await k.signIn('matt@x.com', 'pw-matt');
  sb.state.offline = true;
  k.record('4012345678', TR, 'booked');
  await k.flush();
  assert.equal(k.pendingCount(), 1);
  assert.equal(k.latest('4012345678').pending, true);
  const again = app(sb, storage);                         // phone closed the app and reopened it
  assert.equal(again.pendingCount(), 1);
  assert.equal(again.latest('4012345678').status, 'booked');
  sb.state.offline = false;
  await again.flush();
  assert.equal(again.pendingCount(), 0);
  assert.equal(sb.knocks.length, 1);
});
await at('signal drops after the save: retry does not double-save', async () => {
  const sb = makeTeam(); const k = app(sb, memoryStorage());
  await k.signIn('matt@x.com', 'pw-matt');
  sb.state.loseResponses = 1;                             // saved, but the phone never hears back
  k.record('4012345678', TR, 'interested');
  await k.flush();                                        // so it sends again
  assert.equal(sb.state.calls.filter((c) => c.startsWith('POST /rest/v1/knocks')).length, 2);
  assert.equal(k.pendingCount(), 0);
  assert.equal(sb.knocks.length, 1);                      // still only one row
});
await at('undo: unsent knock never reaches the server; saved knock is deleted', async () => {
  const sb = makeTeam(); const k = app(sb, memoryStorage());
  await k.signIn('matt@x.com', 'pw-matt');
  sb.state.offline = true;
  k.record('4012345678', TR, 'no_answer');
  await k.undo('4012345678');
  sb.state.offline = false;
  await k.flush();
  assert.equal(sb.knocks.length, 0);
  k.record('4012345679', TR, 'booked');
  await k.flush();
  assert.equal(sb.knocks.length, 1);
  await k.undo('4012345679');
  assert.equal(sb.knocks.length, 0);
  assert.equal(k.latest('4012345679'), null);
});
await at("team sync: Gio sees Matt's knock with his name; newest wins", async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  matt.record('4012345678', TR, 'no_answer'); await matt.flush();
  clock += 60000;
  matt.record('4012345678', TR, 'booked'); await matt.flush();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  assert.equal(await gio.loadTract(TR), 1);
  assert.equal(gio.latest('4012345678').status, 'booked');
  assert.equal(gio.latest('4012345678').rep, 'Matt');
  assert.equal(gio.latest('4012345678').mine, false);
  assert.equal((await gio.tractProgress(TR)).booked, 1);
});
await at('expired login refreshes itself; sign-out blocked while knocks are unsynced', async () => {
  const sb = makeTeam(); const storage = memoryStorage(); const k = app(sb, storage);
  await k.signIn('matt@x.com', 'pw-matt');
  const tok = JSON.parse(storage.getItem('ts.session')).access_token;
  sb.state.expire.add(tok);
  assert.equal(await k.loadTract(TR), 0);
  assert.notEqual(JSON.parse(storage.getItem('ts.session')).access_token, tok);
  sb.state.offline = true;
  k.record('4012345678', TR, 'booked');
  await assert.rejects(k.signOut(), /haven't synced/);
  sb.state.offline = false;
  await k.flush();
  await k.signOut();
  assert.equal(k.signedIn(), false);
  assert.equal(storage.getItem('ts.session'), null);
});

await at('turf: Matt claims, the team sees it, anyone can change it (credited to them)', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  matt.setTurf(TR, 'claimed'); await matt.flush();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  await gio.loadTeam();
  assert.equal(gio.turf(TR).status, 'claimed');
  assert.equal(gio.turf(TR).rep, 'Matt');
  clock += 60000;
  gio.setTurf(TR, 'finished'); await gio.flush();
  await matt.loadTeam();
  assert.equal(matt.turf(TR).status, 'finished');
  assert.equal(matt.turf(TR).rep, 'Gio');
  assert.equal(sb.tables.turf_log.length, 2);            // history kept: Matt's claim is still on record
  await gio.undoTurf(TR);                                 // Gio takes back his change → Matt's claim shows again
  await gio.loadTeam();
  assert.equal(gio.turf(TR).rep, 'Matt');
  assert.equal(gio.turf(TR).status, 'claimed');
});
await at('notes: house, area and map pins shared with the team; no phone numbers or emails', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  assert.throws(() => matt.addNote({ tract: TR, bbl: '4012345678', body: 'call 718-555-1234' }), /phone/);
  assert.throws(() => matt.addNote({ tract: TR, body: 'jo@gmail.com' }), /email/);
  assert.throws(() => matt.addNote({ tract: TR, body: '   ' }), /Write something/);
  assert.throws(() => matt.addNote({ tract: TR, body: 'x'.repeat(281) }), /280/);
  sb.state.offline = true;                                 // notes work with no signal too
  matt.addNote({ tract: TR, bbl: '4012345678', address: '138-04 109 AVENUE', body: 'Big dog, use side gate' });
  matt.addNote({ tract: TR, body: 'Block party Saturday, skip until Monday' });
  matt.addNote({ tract: TR, lat: 40.687085, lon: -73.807189, body: 'No soliciting sign at the corner' });
  assert.equal(matt.pendingCount(), 3);
  assert.equal(matt.notesFor({ bbl: '4012345678' })[0].pending, true);
  sb.state.offline = false; await matt.flush();
  assert.equal(sb.tables.notes.length, 3);
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  await gio.loadTract(TR); await gio.loadTeam();
  assert.equal(gio.notesFor({ bbl: '4012345678' })[0].body, 'Big dog, use side gate');
  assert.equal(gio.notesFor({ bbl: '4012345678' })[0].rep, 'Matt');
  assert.equal(gio.notesFor({ tract: TR }).length, 1);    // area note only, not the house note or the pin
  assert.equal(gio.houseNotesInTract(TR).length, 1);
  assert.equal(gio.pins().length, 1);
  assert.equal(gio.pins()[0].lat, 40.687085);
  const pinId = matt.pins()[0].client_id;
  await matt.deleteNote(pinId);
  await gio.loadTeam();
  assert.equal(gio.pins().length, 0);
});
await at('area tags: shared with names, one-tap or typed, no duplicates, remove own (admin any), work offline', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  assert.throws(() => matt.addTag(TR, 'call 718-555-1234'), /phone numbers in tags/);
  assert.throws(() => matt.addTag(TR, 'x'.repeat(41)), /40/);
  sb.state.offline = true;
  matt.addTag(TR, 'Good weekend turf');
  assert.throws(() => matt.addTag(TR, 'good WEEKEND turf '), /already/);
  assert.equal(matt.tagsFor(TR)[0].pending, true);
  sb.state.offline = false; await matt.flush();
  assert.equal(sb.tables.area_tags.length, 1);
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  gio.addTag(TR, 'Bring a Creole speaker'); await gio.flush();
  await matt.loadTract(TR);
  assert.deepEqual([...matt.tagsFor(TR).map((x) => `${x.rep}:${x.label}`)], ['Matt:Good weekend turf', 'Gio:Bring a Creole speaker']);
  assert.equal(matt.tagsFor(TR)[1].mine, false);
  await gio.loadTract(TR);
  await gio.deleteTag(gio.tagsFor(TR).find((x) => x.rep === 'Matt').client_id);   // admin can remove anyone's
  await matt.loadTract(TR);
  assert.deepEqual([...matt.tagsFor(TR).map((x) => x.label)], ['Bring a Creole speaker']);
});
await at('appointments: pinned for the team with time and note, no phone numbers, offline, remove own (admin any)', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  assert.throws(() => matt.addAppt({ tract: TR, lat: 40.687, lon: -73.807, note: 'her cell 718-555-1234' }), /phone numbers in appointment notes/);
  assert.throws(() => matt.addAppt({ tract: TR, note: 'no spot' }), /where the appointment is/);
  sb.state.offline = true;
  const soon = new Date(clock + 86400000).toISOString(), later = new Date(clock + 3 * 86400000).toISOString();
  matt.addAppt({ tract: TR, bbl: '4012345678', address: '138-04 109 AVENUE', lat: 40.6871, lon: -73.8072, appt_at: later, note: 'Quote for 3 heads' });
  matt.addAppt({ tract: TR, lat: 40.688, lon: -73.806, appt_at: soon });
  assert.equal(matt.appts().length, 2);
  assert.equal(matt.appts()[0].appt_at, soon);                                  // soonest first
  assert.equal(matt.appts()[0].pending, true);
  sb.state.offline = false; await matt.flush();
  assert.equal(sb.tables.appointments.length, 2);
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  await gio.loadTeam();
  assert.equal(gio.apptsIn(TR).length, 2);
  assert.equal(gio.apptsIn(TR).find((a) => a.bbl).note, 'Quote for 3 heads');
  assert.equal(gio.apptsIn(TR)[0].rep, 'Matt');
  await gio.deleteAppt(gio.appts()[0].client_id);                                 // admin can remove anyone's
  await matt.loadTeam();
  assert.equal(matt.appts().length, 1);
});
await at('my appointments: only the ones I booked (sent or not); none when signed out', async () => {
  const sb = makeTeam();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  gio.addAppt({ tract: TR, lat: 40.688, lon: -73.806, appt_at: new Date(clock + 86400000).toISOString() });
  await gio.flush();
  const matt = app(sb, memoryStorage());
  assert.equal(matt.myAppts().length, 0);                                           // signed out
  await matt.signIn('matt@x.com', 'pw-matt');
  matt.addAppt({ tract: TR, lat: 40.6871, lon: -73.8072, appt_at: new Date(clock + 2 * 86400000).toISOString() });
  await matt.flush();
  await matt.loadTeam();
  assert.equal(matt.appts().length, 2);                                             // the team view still has everyone's
  assert.equal(matt.myAppts().length, 1);
  assert.equal(matt.myAppts()[0].rep, 'Matt');
  sb.state.offline = true;
  matt.addAppt({ tract: TR, lat: 40.6872, lon: -73.8073, appt_at: new Date(clock + 3 * 86400000).toISOString() });   // not sent yet
  assert.equal(matt.myAppts().length, 2);
  assert.ok(matt.myAppts().some((a) => a.pending), 'an unsent one is still mine');
  sb.state.offline = false;
});
await at('appointment outcomes: anyone updates, newest wins, delay moves the time, undo own, history, offline', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  const at1 = new Date(clock + 86400000).toISOString(), at2 = new Date(clock + 5 * 86400000).toISOString();
  const a = matt.addAppt({ tract: TR, bbl: '4012345678', address: '138-04 109 AVENUE', lat: 40.6871, lon: -73.8072, appt_at: at1 });
  await matt.flush();
  assert.equal(matt.appts()[0].status, 'scheduled');
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio'); await gio.loadTeam();
  gio.setApptStatus(a.client_id, 'sat'); await gio.flush();                       // a teammate can update it
  clock += 60000;
  sb.state.offline = true;
  const d = matt.setApptStatus(a.client_id, 'delayed', { appt_at: at2, note: 'Wife wants to be there' });
  assert.equal(matt.appts()[0].status, 'delayed');                                 // shows right away, offline
  assert.equal(matt.appts()[0].when_at, at2);
  assert.throws(() => matt.setApptStatus(a.client_id, 'sat', { note: 'cell 516-555-1234' }), /phone numbers in appointment notes/);
  sb.state.offline = false; await matt.flush();
  await gio.loadTeam();
  const seen = gio.appts()[0];
  assert.deepEqual([seen.status, seen.status_rep, seen.when_at], ['delayed', 'Matt', at2]);
  const hist = await gio.apptHistory(a.client_id);
  assert.deepEqual([...hist.map((h) => `${h.rep}:${h.status}`)], ['Matt:delayed', 'Gio:sat']);
  await matt.undoApptStatus(d.client_id);                                          // undo own → back to Gio's "sat"
  assert.equal(matt.appts()[0].status, 'sat');
  assert.equal(matt.appts()[0].when_at, at1);
  clock += 60000;
  matt.setApptStatus(a.client_id, 'closed'); await matt.flush(); await gio.loadTeam();
  assert.equal(gio.appts()[0].status, 'closed');
  clock += 60000;
  matt.setApptStatus(a.client_id, 'credit_fail'); await matt.flush(); await gio.loadTeam();   // 010: financing didn't go through
  assert.equal(gio.appts()[0].status, 'credit_fail');
  clock += 60000;
  matt.setApptStatus(a.client_id, 'sat_no_sign'); await matt.flush(); await gio.loadTeam();
  assert.equal(gio.appts()[0].status, 'sat_no_sign');
});
await at('KPI scorecard numbers: a rep sees only their own, the admin sees everyone', async () => {
  const sb = makeTeam();
  const day = (repId, d, tract, n) => sb.tables.scorecard_days.push({ rep_id: repId, day: d, tract, knocked: n, answered: n / 4, connections: n / 8, pitches: n / 10, appts_set: 2, sat: 1, closed: 0 });
  day(2, '2026-12-07', TR, 120); day(2, '2026-12-08', TR, 80);        // Matt, two days in one tract
  day(5, '2026-12-08', '36081019500', 100);                           // Kai
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  const mine = await matt.loadScorecard();
  assert.equal(mine.length, 1, 'Matt sees only his own scorecard turf');
  assert.deepEqual([...[mine[0].rep, mine[0].days, mine[0].knocked, mine[0].appts_set, mine[0].door_answer_rate]], ['Matt', 2, 200, 4, 25]);
  assert.equal(matt.scorecard(), mine);
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  assert.deepEqual([...(await gio.loadScorecard()).map((r) => r.rep)].sort(), ['Kai', 'Matt'], 'the admin sees everyone');
  const before011 = app({ ...sb, fetch: (u, o) => (u.includes('scorecard_tract_kpis') ? Promise.resolve(new Response('{}', { status: 404 })) : sb.fetch(u, o)) }, memoryStorage());
  await before011.signIn('matt@x.com', 'pw-matt');
  assert.equal(await before011.loadScorecard(), null);
});
await at('My fit data: doors, appointments and closes per rep per tract; empty before 008 is run', async () => {
  const sb = makeTeam();
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  matt.record('4012345678', TR, 'no_answer', null, 'A'); clock += 60000;
  matt.record('4012345678', TR, 'booked', null, 'A'); clock += 60000;
  matt.record('4012345679', TR, 'not_interested', null, 'B');
  const a = matt.addAppt({ tract: TR, bbl: '4012345678', lat: 40.6871, lon: -73.8072, appt_at: new Date(clock + 86400000).toISOString() });
  await matt.flush();
  matt.setApptStatus(a.client_id, 'closed'); await matt.flush();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  const rows = await gio.loadRepResults();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].rep, rows[0].doors, rows[0].appts, rows[0].sat, rows[0].closed], ['Matt', 2, 1, 1, 1]);   // 2 houses, not 3 knocks
  assert.equal(gio.repResults(), rows);
  const before008 = app({ ...sb, fetch: (u, o) => (u.includes('rep_tract_results') ? Promise.resolve(new Response('{}', { status: 404 })) : sb.fetch(u, o)) }, memoryStorage());
  await before008.signIn('matt@x.com', 'pw-matt');
  assert.equal(await before008.loadRepResults(), null);
});
await at('mixed offline queue (knock, claim, note) syncs in order after a reload', async () => {
  const sb = makeTeam(); const storage = memoryStorage();
  const k = app(sb, storage); await k.signIn('matt@x.com', 'pw-matt');
  sb.state.offline = true;
  k.setTurf(TR, 'claimed');
  k.record('4012345678', TR, 'come_back', 'weekend', '138-04 109 AVENUE');
  k.addNote({ tract: TR, bbl: '4012345678', body: 'Owner works nights' });
  const again = app(sb, storage);
  assert.equal(again.pendingCount(), 3);
  assert.equal(again.turf(TR).pending, true);
  sb.state.offline = false; await again.flush();
  assert.equal(again.pendingCount(), 0);
  assert.deepEqual([sb.tables.turf_log.length, sb.tables.knocks.length, sb.tables.notes.length], [1, 1, 1]);
  assert.equal(sb.tables.knocks[0].address, '138-04 109 AVENUE');
  const mine = await again.myFollowups();
  assert.equal(mine.length, 1);
  assert.equal(mine[0].followup, 'weekend');
  const stats = await again.repStats();
  assert.equal(stats.find((r) => r.rep === 'Matt').turf_claimed, 1);
});
await at('saved turfs: my queue, re-save updates the date, working vs queued, works offline', async () => {
  const sb = makeTeam(); const storage = memoryStorage();
  const matt = app(sb, storage); await matt.signIn('matt@x.com', 'pw-matt');
  const QUEUED = '36103158506';
  sb.state.offline = true;                                 // save with no signal
  matt.saveTurf(TR, '2026-09-25');
  matt.saveTurf(QUEUED, null);
  assert.equal(matt.mySaved().length, 2);
  assert.equal(matt.savedFor(TR).pending, true);
  sb.state.offline = false; await matt.flush();
  assert.equal(sb.tables.saved_turfs.length, 2);
  matt.saveTurf(QUEUED, '2026-10-01'); await matt.flush();  // re-save = new date, not a second row
  assert.equal(sb.tables.saved_turfs.length, 2);
  assert.equal(sb.tables.saved_turfs.find((x) => x.tract === QUEUED).plan_date, '2026-10-01');
  // Gio knocks in TR → TR becomes "working" for everyone; QUEUED stays "queued"
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  gio.record('4012345678', TR, 'no_answer', null, '138-04 109 AVENUE'); await gio.flush();
  await matt.loadSaved();
  assert.equal(matt.turfStage(TR), 'working');
  assert.equal(matt.turfStage(QUEUED), 'queued');
  assert.equal(matt.activityFor(TR).last_rep, 'Gio');
  await gio.loadSaved();
  assert.equal(gio.mySaved().length, 0);                   // Matt's list isn't Gio's
  assert.equal(gio.teamSaved().filter((x) => x.rep === 'Matt').length, 2);   // but the team can see it
  await gio.unsaveTurf(TR);                                // Gio can't remove Matt's
  assert.equal(sb.tables.saved_turfs.length, 2);
  await matt.unsaveTurf(TR);
  assert.deepEqual(sb.tables.saved_turfs.map((x) => x.tract), [QUEUED]);
  const again = app(sb, storage);                          // reopen with no signal: the list is still there
  assert.deepEqual([...again.mySaved().map((x) => x.tract)], [QUEUED]);
});
await at('door pins: press a house, tap a button; a later tap updates the same door; undo shows the one before', async () => {
  const sb = makeTeam();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  assert.throws(() => gio.addDoor({ lat: 40.714, lon: -73.792, status: 'no_answer' }), /inside the scored tracts/);
  const a = gio.addDoor({ tract: TR, lat: 40.7140012, lon: -73.7920012, status: 'no_answer' });
  assert.equal(a.bbl, 'P 40.71400 -73.79200');
  assert.equal(gio.doorPins().length, 1, 'shows right away, before it syncs');
  await gio.flush();
  assert.deepEqual([sb.knocks[0].lat, sb.knocks[0].lon, sb.knocks[0].bbl], [40.714001, -73.792001, 'P 40.71400 -73.79200']);
  clock += 60000;
  await matt.loadDoors();
  const seen = matt.doorPins()[0];
  assert.deepEqual([seen.status, seen.rep, seen.lat], ['no_answer', 'Gio', 40.714001], 'the whole team sees it');
  // Matt comes back later: the same house key, so the map shows his tap
  matt.addDoor({ key: seen.bbl, tract: TR, lat: seen.lat, lon: seen.lon, status: 'come_back', followup: 'after_5pm' }); await matt.flush();
  await gio.loadDoors();
  assert.equal(gio.doorPins().length, 1, 'still one door');
  assert.deepEqual([gio.doorPins()[0].status, gio.doorPins()[0].followup, gio.doorPins()[0].rep], ['come_back', 'after_5pm', 'Matt']);
  assert.equal(sb.knocks.length, 2, 'both taps are kept');
  // It counts like a knock: tract progress and the scoreboard see it
  assert.equal((await gio.tractProgress(TR)).come_back, 1);
  // Matt undoes his tap: Gio's Not home shows again
  await matt.undo(seen.bbl); await matt.loadDoors();
  assert.equal(matt.doorPins()[0].status, 'no_answer');
  // Older than show_days: not loaded
  clock += 31 * 86400000;
  await gio.loadDoors();
  assert.equal(gio.doorPins().length, 0, 'only the last 30 days show');
  // A spot outside NYC / Long Island is refused by the database
  gio.addDoor({ tract: TR, lat: 39.5, lon: -73.79, status: 'no_answer' }); await gio.flush();
  assert.equal(sb.knocks.length, 1);
});
await at('door notes: a note on a pinned door, seen by the team on that door; undo of a wrong tap', async () => {
  const sb = makeTeam();
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  const d = gio.addDoor({ tract: TR, lat: 40.6870, lon: -73.8038, address: '138-04 109 Ave, Jamaica, NY 11435', status: 'come_back' });
  gio.addNote({ tract: TR, bbl: d.bbl, address: d.address, body: 'Back Saturday, both owners home' });
  assert.throws(() => gio.addNote({ tract: TR, bbl: d.bbl, body: 'call 718 555 1234' }), /phone/);
  await gio.flush();
  await matt.loadTract(TR);
  assert.equal(matt.notesFor({ bbl: d.bbl }).map((n) => `${n.body} (${n.rep})`).join(), 'Back Saturday, both owners home (Gio)');
  assert.equal(matt.notesFor({ tract: TR }).length, 0, 'a door note is not an area note');
  assert.equal(matt.latest(d.bbl).address, '138-04 109 Ave, Jamaica, NY 11435', 'the address travels with the door');
  // Matt taps the wrong door by mistake, then undoes it: Gio's tap is back
  matt.addDoor({ key: d.bbl, tract: TR, lat: 40.6870, lon: -73.8038, status: 'not_interested' }); await matt.flush();
  await matt.undo(d.bbl); await matt.loadDoors();
  assert.equal(matt.latest(d.bbl).status, 'come_back');
  // Gio's only tap on a new door, undone: the pin is gone
  const w = gio.addDoor({ tract: TR, lat: 40.6880, lon: -73.8038, status: 'no_answer' }); await gio.flush();
  await gio.undo(w.bbl); await gio.loadDoors();
  assert.equal(gio.latest(w.bbl), null);
  assert.equal(sb.knocks.filter((k) => k.bbl === w.bbl).length, 0);
});
await at('a note sent while the area is reloading stays on screen', async () => {
  const sb = makeTeam();
  const k = app(sb, memoryStorage()); await k.signIn('gio@x.com', 'pw-gio');
  const d = k.addDoor({ tract: TR, lat: 40.6870, lon: -73.8038, status: 'interested' }); await k.flush();
  sb.state.offline = true;
  k.addNote({ tract: TR, bbl: d.bbl, body: 'Wife decides' });
  await k.flush();
  sb.state.offline = false;
  await Promise.all([k.loadTract(TR), k.flush()]);   // the reload asks before the note lands
  assert.equal(k.notesFor({ bbl: d.bbl }).length, 1);
  await k.loadTract(TR);
  assert.equal(k.notesFor({ bbl: d.bbl }).length, 1, 'and it is there after the next reload too');
});
await at('door pins: before 018 is run the map just has none (nothing breaks)', async () => {
  const sb = makeTeam(); sb.state.no018 = true;
  const k = app(sb, memoryStorage()); await k.signIn('gio@x.com', 'pw-gio');
  assert.equal(await k.loadDoors(), null);
  assert.equal(await k.loadCuts(), null);
  assert.equal(k.cutsReady(), false);
  assert.equal(k.canCut(), false, 'nothing to cut into yet');
  k.record('4012345678', TR, 'no_answer'); await k.flush();
  assert.equal(await k.loadTract(TR), 1, 'the tract still loads without the spot columns');
});
await at('turf cuts: admins and hub managers cut for a rep, everyone sees who cut it, removing keeps history', async () => {
  const sb = fakeSupabase({
    users: { 'gio@x.com': 'pw-gio', 'matt@x.com': 'pw-matt', 'kai@x.com': 'pw-kai', 'chris@x.com': 'pw-c' },
    reps: [
      { id: 2, name: 'Matt', email: 'matt@x.com', is_admin: false, hub_role: 'manager' },
      { id: 4, name: 'Gio', email: 'gio@x.com', is_admin: true },
      { id: 5, name: 'Kai', email: 'kai@x.com', is_admin: false, hub_role: 'closer' },
      { id: 7, name: 'Christian', email: 'chris@x.com', is_admin: false },
      { id: 3, name: 'Cody', email: null, is_admin: false, active: false },
    ],
    statuses: team.knock_statuses.map((s) => s.key),
  });
  const gio = app(sb, memoryStorage()); await gio.signIn('gio@x.com', 'pw-gio');
  const matt = app(sb, memoryStorage()); await matt.signIn('matt@x.com', 'pw-matt');
  const kai = app(sb, memoryStorage()); await kai.signIn('kai@x.com', 'pw-kai');
  const chris = app(sb, memoryStorage()); await chris.signIn('chris@x.com', 'pw-c');
  assert.deepEqual([gio.canCut(), matt.canCut(), kai.canCut(), chris.canCut()], [true, true, false, false], 'admin and hub manager yes; closer and setter no');
  const sq = [[40.712, -73.795], [40.716, -73.795], [40.716, -73.789], [40.712, -73.789]];
  assert.throws(() => kai.addCut({ rep: 'Christian', shape: sq }), /Only admins and managers/);
  assert.throws(() => gio.addCut({ rep: 'Nobody', shape: sq }), /Pick who/);
  assert.throws(() => gio.addCut({ rep: 'Christian', name: 'call 718 555 1234', shape: sq }), /phone/);
  assert.throws(() => gio.addCut({ rep: 'Cody', shape: sq }), /Pick who/, 'inactive reps aren\'t on the list');
  assert.ok(!gio.repNames().includes('Cody'));
  gio.addCut({ rep: 'Christian', name: 'Jamaica Hills north', shape: sq });
  assert.equal(gio.cuts()[0].pending, true, 'shows right away');
  await gio.flush();
  matt.addCut({ rep: 'Kai', shape: sq.map(([a, b]) => [a + 0.01, b]) }); await matt.flush();
  await chris.loadCuts();
  const mine = chris.cuts().find((c) => c.rep === 'Christian');
  assert.deepEqual([mine.cut_by, mine.name, mine.shape.length], ['Gio', 'Jamaica Hills north', 4], 'Christian sees his turf and who cut it');
  assert.equal(chris.cuts().find((c) => c.rep === 'Kai').cut_by, 'Matt', 'and the cut a manager made');
  await assert.rejects(chris.endCut(mine.client_id).then(() => { if (sb.tables.turf_cuts[0].ended_at) throw new Error('removed'); throw new Error('no change'); }), /no change/, 'a setter can\'t remove a cut');
  await matt.endCut(mine.client_id);
  assert.deepEqual([sb.tables.turf_cuts.length, !!sb.tables.turf_cuts[0].ended_at, sb.tables.turf_cuts[0].ended_by], [2, true, 2], 'removed by Matt, kept as history');
  await chris.loadCuts();
  assert.equal(chris.cuts().map((c) => c.rep).join(), 'Kai', 'removed cuts leave the map');
  // Offline: a cut waits on the phone and goes up later
  sb.state.offline = true;
  gio.addCut({ rep: 'Christian', shape: sq });
  await gio.flush();
  assert.equal(gio.pendingCount(), 1);
  sb.state.offline = false;
  await gio.flush();
  assert.equal(sb.tables.turf_cuts.length, 3);
});
await at('note rule in the app matches the database rule', async () => {
  const cases = { 'call 718-555-1234': 1, 'call (718) 555 1234': 1, '7185551234': 1, 'jo@gmail.com': 1, 'house 138-04, 2 dogs': 0, 'come back after 5:30pm': 0, 'Ring 3 times': 0 };
  for (const [text, bad] of Object.entries(cases)) assert.equal(!!ctx.TurfTeam.noteProblem(text), !!bad, text);
  const sql = fs.readFileSync(path.join(ROOT, 'supabase', '001_team_tracking.sql'), 'utf8');
  assert.ok(sql.includes("t !~ '[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{4}'"));
  assert.ok(fs.readFileSync(path.join(ROOT, 'm3-map', 'team.js'), 'utf8').includes('/[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{4}/'));
});

console.log(`\n${passed} checks passed`);
