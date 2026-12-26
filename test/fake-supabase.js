// A tiny in-memory stand-in for the Supabase endpoints m3-map/team.js uses.
// It mirrors the rules in supabase/001_team_tracking.sql closely enough to test the app logic offline.
// (The real rules are tested against Postgres by supabase/tests/rls_test.sql.)
export function fakeSupabase({ users, reps, statuses, turfStatuses = ['claimed', 'finished', 'avoid', 'open'] }) {
  const tables = { knocks: [], turf_log: [], notes: [], saved_turfs: [], area_tags: [], appointments: [], appointment_updates: [], scorecard_days: [], turf_cuts: [] };
  const tokens = new Map();          // access token -> email
  const refreshTokens = new Map();   // refresh token -> email
  let n = 0, ids = 0;
  const state = { offline: false, loseResponses: 0, expire: new Set(), calls: [] };

  const json = (status, body) => new Response(status === 204 || body === undefined ? null : JSON.stringify(body), { status });
  const issue = (email) => {
    n++;
    const access_token = `at-${n}`, refresh_token = `rt-${n}`;
    tokens.set(access_token, email); refreshTokens.set(refresh_token, email);
    return { access_token, refresh_token, expires_in: 3600, user: { email } };
  };
  const repFor = (email) => reps.find((r) => r.active !== false && r.email && r.email.toLowerCase() === String(email).toLowerCase());
  const repName = (id) => reps.find((r) => r.id === id).name;
  const newest = (rows, key, time) => {
    const by = new Map();
    for (const k of rows) { const cur = by.get(k[key]); if (!cur || k[time] > cur[time] || (k[time] === cur[time] && k.id > cur.id)) by.set(k[key], k); }
    return [...by.values()].map((k) => ({ ...k, rep: repName(k.rep_id) }));
  };
  const views = {
    latest_knocks: () => newest(tables.knocks, 'bbl', 'knocked_at'),
    turf_status: () => newest(tables.turf_log, 'tract', 'set_at'),
    team_notes: () => tables.notes.map((x) => ({ ...x, rep: repName(x.rep_id) })),
    team_saved_turfs: () => tables.saved_turfs.map((x) => ({ ...x, rep: repName(x.rep_id) })),
    team_tags: () => tables.area_tags.map((x) => ({ ...x, rep: repName(x.rep_id) })),
    team_appointments: () => tables.appointments.map((x) => {
      const ups = tables.appointment_updates.filter((u) => u.appt === x.client_id).sort((a, b) => (a.set_at === b.set_at ? b.id - a.id : a.set_at < b.set_at ? 1 : -1));
      const moved = ups.find((u) => u.appt_at);
      return { ...x, rep: repName(x.rep_id), status: ups[0] ? ups[0].status : 'scheduled', status_at: ups[0] ? ups[0].set_at : null,
        status_rep: ups[0] ? repName(ups[0].rep_id) : null, when_at: moved ? moved.appt_at : x.appt_at };
    }),
    rep_tract_results: () => {
      const by = new Map();
      const row = (rep, tract) => { const k = `${rep}|${tract}`; if (!by.has(k)) by.set(k, { rep, tract, doors: 0, last_knock_at: null, appts: 0, sat: 0, closed: 0, installed: 0, bbls: new Set() }); return by.get(k); };
      for (const k of tables.knocks) {
        const r = row(repName(k.rep_id), k.tract);
        r.bbls.add(k.bbl); r.doors = r.bbls.size;
        if (!r.last_knock_at || k.knocked_at > r.last_knock_at) r.last_knock_at = k.knocked_at;
      }
      for (const a of views.team_appointments()) {
        if (!a.tract) continue;
        const r = row(a.rep, a.tract);
        r.appts++;
        if (['sat', 'sat_no_sign', 'credit_fail', 'closed', 'installed'].includes(a.status)) r.sat++;
        if (['closed', 'installed'].includes(a.status)) r.closed++;
        if (a.status === 'installed') r.installed++;
      }
      return [...by.values()].map(({ bbls, ...r }) => r);
    },
    team_turf_cuts: () => tables.turf_cuts.map((c) => ({ ...c, rep: repName(c.rep_id), cut_by: repName(c.cut_by), ended_by: c.ended_by ? repName(c.ended_by) : null })),
    appointment_history: () => tables.appointment_updates.map((u) => ({ ...u, rep: repName(u.rep_id) })).sort((a, b) => (a.set_at < b.set_at ? 1 : -1)),
    tract_activity: () => {
      const tracts = new Set([...tables.knocks, ...tables.notes, ...tables.turf_log].map((x) => x.tract).filter(Boolean));
      const turf = newest(tables.turf_log, 'tract', 'set_at');
      return [...tracts].map((t) => {
        const ks = newest(tables.knocks, 'bbl', 'knocked_at').filter((k) => k.tract === t);
        const ns = tables.notes.filter((n) => n.tract === t);
        const ts = turf.find((x) => x.tract === t);
        const recent = [...ks.map((k) => [k.knocked_at, k.rep]), ...ns.map((n) => [n.noted_at, repName(n.rep_id)])].sort().pop();
        return { tract: t, knocked: ks.length, notes: ns.filter((n) => n.lat == null).length, pins: ns.filter((n) => n.lat != null).length,
          turf_status: ts ? ts.status : null, turf_rep: ts ? ts.rep : null, last_at: recent ? recent[0] : ts && ts.set_at, last_rep: recent ? recent[1] : ts && ts.rep };
      }).filter((a) => a.knocked || a.notes || a.pins || (a.turf_status && a.turf_status !== 'open'));
    },
  };
  // PostgREST-style filters the app uses: eq, in, is.null, not.is.null
  const filter = (rows, params) => rows.filter((r) => [...params].every(([k, v]) => {
    if (['select', 'order', 'limit', 'on_conflict'].includes(k)) return true;
    if (v === 'is.null') return r[k] == null;
    if (v === 'not.is.null') return r[k] != null;
    if (v === 'is.true') return r[k] !== false;
    if (v.startsWith('eq.')) return String(r[k]) === v.slice(3);
    if (v.startsWith('gte.')) return r[k] != null && String(r[k]) >= v.slice(4);
    if (v.startsWith('in.(')) return v.slice(4, -1).split(',').includes(String(r[k]));
    return true;
  }));
  const phone = /[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{4}/, email = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
  const check = {
    knocks: (k) => statuses.includes(k.status) && (k.lat == null) === (k.lon == null) && (k.lat == null || (k.lat >= 40 && k.lat <= 42 && k.lon >= -75 && k.lon <= -71)),
    turf_cuts: (c) => Array.isArray(c.shape) && c.shape.length >= 3 && c.shape.length <= 60 && c.shape.every((p) => p[0] >= 40 && p[0] <= 42 && p[1] >= -75 && p[1] <= -71)
      && reps.some((r) => r.id === c.rep_id && r.active !== false) && (c.name == null || (c.name.length <= 40 && !phone.test(c.name) && !email.test(c.name))),
    turf_log: (t) => turfStatuses.includes(t.status),
    notes: (x) => x.body && x.body.trim() && x.body.length <= 280 && !phone.test(x.body) && !email.test(x.body),
    saved_turfs: (x) => /^[0-9]{11}$/.test(x.tract),
    appointment_updates: (x) => ['scheduled', 'sat', 'sat_no_sign', 'credit_fail', 'closed', 'delayed', 'canceled', 'installed'].includes(x.status) && tables.appointments.some((a) => a.client_id === x.appt) && (x.note == null || (!phone.test(x.note) && !email.test(x.note))),
    appointments: (x) => x.lat >= 40 && x.lat <= 42 && x.lon >= -75 && x.lon <= -71 && (x.note == null || (x.note.trim() && x.note.length <= 280 && !phone.test(x.note) && !email.test(x.note))),
    area_tags: (x) => /^[0-9]{11}$/.test(x.tract) && x.label && x.label.trim() && x.label.length <= 40 && !phone.test(x.label) && !email.test(x.label),
  };

  async function fetch(url, { method = 'GET', headers = {}, body } = {}) {
    state.calls.push(`${method} ${url.replace(/^https:\/\/[^/]+/, '')}`);
    if (state.offline) throw new TypeError('Failed to fetch');
    const u = new URL(url);
    const p = u.pathname;
    const data = body ? JSON.parse(body) : undefined;
    if (p === '/auth/v1/token') {
      if (u.searchParams.get('grant_type') === 'password') {
        return users[data.email] === data.password ? json(200, issue(data.email)) : json(400, { error_description: 'Invalid login credentials' });
      }
      const who = refreshTokens.get(data.refresh_token);
      if (!who) return json(400, { error_description: 'Invalid Refresh Token' });
      refreshTokens.delete(data.refresh_token);
      return json(200, issue(who));
    }
    const tok = (headers.Authorization || '').replace('Bearer ', '');
    if (state.expire.has(tok)) { state.expire.delete(tok); tokens.delete(tok); }
    const who = tokens.get(tok);
    if (!who) return json(401, { message: 'JWT expired' });
    if (p === '/auth/v1/logout') return json(204);
    const rep = repFor(who);
    const name = p.replace('/rest/v1/', '');
    if (name === 'reps') return json(200, rep ? reps.filter((r) => r.active !== false).map(({ id, name: nm, email: em, is_admin }) => ({ id, name: nm, email: em, is_admin: !!is_admin })) : []);
    const canCut = (r) => !!r && (!!r.is_admin || ['owner', 'manager'].includes(r.hub_role));   // 018 can_cut_turf
    if (name === 'rpc/can_cut_turf') return state.no018 ? json(404, { message: 'no function' }) : json(200, canCut(rep));
    if (state.no018 && (name === 'team_turf_cuts' || name === 'turf_cuts' || (name === 'latest_knocks' && /lat/.test(u.searchParams.get('select') || '')))) return json(name === 'latest_knocks' ? 400 : 404, { message: 'not there before 018' });
    if (name === 'turf_cuts' && method === 'PATCH') {        // only "remove": stamps when and who
      const id = u.searchParams.get('client_id').replace('eq.', '');
      const c = tables.turf_cuts.find((x) => x.client_id === id);
      if (c && canCut(rep) && !c.ended_at) { c.ended_at = data.ended_at; c.ended_by = rep.id; }
      return json(204);
    }
    if (name === 'turf_cuts' && method === 'POST') {
      if (!canCut(rep)) return json(403, { message: 'new row violates row-level security policy for table "turf_cuts"' });
      for (const row of data) if (!check.turf_cuts(row)) return json(400, { message: 'violates check constraint on turf_cuts' });
      for (const row of data) if (!tables.turf_cuts.some((x) => x.client_id === row.client_id)) tables.turf_cuts.push({ ...row, id: ++ids, cut_by: rep.id, ended_at: null, ended_by: null });
      return json(201);
    }
    if (name === 'turf_cuts' && method === 'DELETE') return json(403, { message: 'permission denied for table turf_cuts' });
    if (tables[name] && method === 'POST') {
      if (!rep) return json(403, { message: `new row violates row-level security policy for table "${name}"` });
      for (const row of data) if (!check[name](row)) return json(400, { message: `violates check constraint on ${name}` });
      if (name === 'saved_turfs') {             // on_conflict=rep_id,tract + merge-duplicates: saving again updates
        for (const row of data) {
          const cur = tables.saved_turfs.find((x) => x.rep_id === rep.id && x.tract === row.tract);
          if (cur) Object.assign(cur, row); else tables.saved_turfs.push({ ...row, id: ++ids, rep_id: rep.id });
        }
      } else for (const row of data) if (!tables[name].some((x) => x.client_id === row.client_id)) tables[name].push({ ...row, id: ++ids, rep_id: rep.id });
      if (state.loseResponses > 0) { state.loseResponses--; throw new TypeError('Network connection was lost'); } // saved, but the phone never hears back
      return json(201);
    }
    if (name === 'saved_turfs' && method === 'DELETE') {   // own rows only, by tract
      const t = u.searchParams.get('tract').replace('eq.', '');
      tables.saved_turfs = tables.saved_turfs.filter((x) => !(x.tract === t && x.rep_id === rep?.id));
      return json(204);
    }
    if (tables[name] && method === 'DELETE') {
      const id = u.searchParams.get('client_id').replace('eq.', '');
      const i = tables[name].findIndex((x) => x.client_id === id && (x.rep_id === rep?.id || rep?.is_admin));
      if (i >= 0) tables[name].splice(i, 1);
      return json(204);
    }
    if (!rep) return json(200, []);
    if (name === 'scorecard_tract_kpis') {      // 011: my own rows only, the admin sees everyone's
      const by = new Map();
      for (const d of tables.scorecard_days) {
        if (!d.tract || (d.rep_id !== rep.id && !rep.is_admin)) continue;
        const k = `${d.rep_id}|${d.tract}`;
        const r = by.get(k) || { rep: repName(d.rep_id), tract: d.tract, days: 0, first_day: d.day, last_day: d.day, knocked: 0, answered: 0, connections: 0, pitches: 0, appts_set: 0, sat: 0, closed: 0 };
        r.days++; if (d.day < r.first_day) r.first_day = d.day; if (d.day > r.last_day) r.last_day = d.day;
        for (const f of ['knocked', 'answered', 'connections', 'pitches', 'appts_set', 'sat', 'closed']) r[f] += d[f] || 0;
        by.set(k, r);
      }
      const pct = (a, b, dp = 1) => (b ? Math.round((1000 * 10 ** (dp - 1) * a) / b) / (10 * 10 ** (dp - 1)) : null);
      return json(200, filter([...by.values()].map((r) => ({ ...r, door_answer_rate: pct(r.answered, r.knocked), connection_rate: pct(r.connections, r.answered),
        appts_per_100_doors: pct(r.appts_set, r.knocked, 2), sit_rate: pct(r.sat, r.appts_set) })), u.searchParams));
    }
    if (views[name]) return json(200, filter(views[name](), u.searchParams));
    if (name === 'tract_progress') {
      const tract = u.searchParams.get('tract').replace('eq.', '');
      const ks = views.latest_knocks().filter((k) => k.tract === tract);
      const c = (st) => ks.filter((k) => k.status === st).length;
      return json(200, ks.length ? [{ tract, knocked: ks.length, booked: c('booked'), interested: c('interested'), come_back: c('come_back'), not_interested: c('not_interested'), no_answer: c('no_answer') }] : []);
    }
    if (name === 'rep_stats') {
      const today = new Date().toDateString();
      const turf = views.turf_status();
      return json(200, reps.filter((r) => r.active !== false).map((r) => {
        const mine = tables.knocks.filter((k) => k.rep_id === r.id);
        const t = mine.filter((k) => new Date(k.knocked_at).toDateString() === today);
        return { rep: r.name, knocks: mine.length, booked: mine.filter((k) => k.status === 'booked').length, knocks_today: t.length,
          booked_today: t.filter((k) => k.status === 'booked').length, turf_claimed: turf.filter((x) => x.rep === r.name && x.status === 'claimed').length };
      }));
    }
    return json(404, { message: `no route ${p}` });
  }
  return { fetch, tables, knocks: tables.knocks, state };
}

export function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
