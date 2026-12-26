// TurfScope team sync: login, house knocks and door pins, turf claims and cuts, notes, pins, area tags and appointments, all offline-first.
// Talks to Supabase with plain fetch (no library). Plain script: defines window.TurfTeam.
// Everything the outside world touches (fetch, storage, clock) is passed in, so npm test
// can run this file against a fake Supabase without a browser.
(function (root) {
  'use strict';

  // Same rule the database enforces on notes (supabase/001_team_tracking.sql → clean_note).
  const PHONE = /[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{4}/;
  const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
  function noteProblem(body, max = 280) {
    const t = String(body || '').trim();
    if (!t) return 'Write something first.';
    if (t.length > max) return `Keep it under ${max} characters.`;
    if (PHONE.test(t)) return 'No phone numbers in notes. They stay private to the homeowner.';
    if (EMAIL.test(t)) return 'No email addresses in notes.';
    return null;
  }

  // Where each kind of entry is stored in the database.
  const TABLE = { knock: 'knocks', turf: 'turf_log', note: 'notes', saved: 'saved_turfs', tag: 'area_tags', appt: 'appointments', apptUpd: 'appointment_updates', cut: 'turf_cuts' };

  function createTeam(opts) {
    const sb = opts.supabase;                 // { url, key } or null when not set up
    const store = opts.storage;               // localStorage-like: getItem / setItem / removeItem
    const http = opts.fetch;
    const now = opts.now || (() => Date.now());
    const uuid = opts.uuid;
    const noteMax = opts.noteMax || 280;
    const tagMax = opts.tagMax || 40;
    const doorDays = opts.doorDays || 30;    // door pins shown on the map: the last N days
    const cutNameMax = opts.cutNameMax || 40;
    const K = { session: 'ts.session', queue: 'ts.queue', me: 'ts.me', reps: 'ts.reps', canCut: 'ts.canCut' };
    const listeners = new Set();
    const byBbl = new Map();                  // bbl -> latest knock (anyone's, or our pending one)
    const turfBy = new Map();                 // tract -> latest area status
    const notes = new Map();                  // client_id -> note / pin
    const tags = new Map();                   // client_id -> area tag { tract, label, rep, tagged_at }
    const appts = new Map();                  // client_id -> appointment { tract, bbl, address, lat, lon, appt_at, note, rep, created_at }
    const K2 = { saved: 'ts.saved', activity: 'ts.activity' };
    let teamSaved = [];                       // everyone's saved turfs: { tract, plan_date, saved_at, rep, client_id }
    let activity = {};                        // tract -> { knocked, notes, pins, turf_status, turf_rep, last_at, last_rep }
    let results = null;                       // rep_tract_results rows (008), or null until loaded / before 008 is run
    let scorecard = null;                     // scorecard_tract_kpis rows (011): my own, or everyone's for the admin
    let cuts = null;                          // team_turf_cuts rows still in place (018), or null before 018 is run
    let flushing = null;

    const read = (k, d) => { try { const v = store.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
    const write = (k, v) => { try { v == null ? store.removeItem(k) : store.setItem(k, JSON.stringify(v)); } catch (e) { /* private mode / full */ } };
    const emit = () => listeners.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
    const iso = () => new Date(now()).toISOString();

    let session = read(K.session, null);      // { access_token, refresh_token, expires_at (s), email }
    let me = read(K.me, null);                 // { name, is_admin } once confirmed on the team
    let repIds = read(K.reps, {});             // active rep name -> id (a turf cut is saved with the rep's id)
    let canCut = read(K.canCut, false);        // admin or GNS hub owner/manager (018 can_cut_turf)
    let queue = read(K.queue, []).map((q) => (q.kind ? q : { kind: 'knock', row: q }));  // entries not yet in the database
    teamSaved = read(K2.saved, []);           // last copy we saw, so the list shows with no signal
    activity = read(K2.activity, {});

    // Show our own unsent entries straight away.
    function applyLocal(q) {
      const mine = { rep: me && me.name, pending: true, mine: true };
      if (q.kind === 'knock') byBbl.set(q.row.bbl, { ...q.row, ...mine });
      if (q.kind === 'turf') turfBy.set(q.row.tract, { ...q.row, ...mine });
      if (q.kind === 'note') notes.set(q.row.client_id, { ...q.row, ...mine });
      if (q.kind === 'tag') tags.set(q.row.client_id, { ...q.row, ...mine });
      if (q.kind === 'cut') { cuts = (cuts || []).filter((c) => c.client_id !== q.row.client_id); cuts.push({ ...q.row, rep: nameOf(q.row.rep_id), cut_by: me && me.name, pending: true, mine: true }); }
      if (q.kind === 'appt') appts.set(q.row.client_id, { status: 'scheduled', when_at: q.row.appt_at, ...q.row, ...mine });
      if (q.kind === 'apptUpd') {                 // show the new outcome on the appointment right away
        const a = appts.get(q.row.appt);
        if (a) appts.set(q.row.appt, { ...a, status: q.row.status, status_at: q.row.set_at, status_rep: me && me.name, when_at: q.row.appt_at || a.when_at, statusPending: true, lastUpdate: q.row.client_id });
      }
      if (q.kind === 'saved') {
        teamSaved = teamSaved.filter((x) => !(x.tract === q.row.tract && me && x.rep === me.name));
        teamSaved.push({ ...q.row, ...mine });
      }
    }
    function nameOf(id) { return Object.keys(repIds).find((n) => repIds[n] === id) || ''; }
    queue.forEach(applyLocal);

    // ---------- HTTP ----------
    async function call(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
      const h = { apikey: sb.key, ...headers };
      if (body !== undefined) h['Content-Type'] = 'application/json';
      if (auth) {
        await ensureFresh();
        if (!session) throw Object.assign(new Error('Signed out'), { status: 401 });
        h.Authorization = `Bearer ${session.access_token}`;
      }
      const send = () => http(sb.url + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
      let res = await send();
      if (res.status === 401 && auth && session) {           // token expired early: refresh once and retry
        await refresh();
        if (!session) throw Object.assign(new Error('Signed out'), { status: 401 });
        h.Authorization = `Bearer ${session.access_token}`;
        res = await send();
      }
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { const j = await res.json(); msg = j.msg || j.message || j.error_description || j.error || msg; } catch (e) { /* not json */ }
        throw Object.assign(new Error(msg), { status: res.status });
      }
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    }

    function saveSession(j) {
      session = {
        access_token: j.access_token,
        refresh_token: j.refresh_token,
        expires_at: j.expires_at || Math.floor(now() / 1000) + (j.expires_in || 3600),
        email: (j.user && j.user.email) || (session && session.email) || '',
      };
      write(K.session, session);
    }

    // One refresh at a time: Supabase refresh tokens work once, so two parallel requests that
    // both hit an expired token must share the same refresh instead of racing (and signing out).
    let refreshing = null;
    async function refresh() {
      if (refreshing) return refreshing;
      if (!session) return;
      const used = session.refresh_token;
      refreshing = (async () => {
        try {
          const j = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: used }, auth: false });
          saveSession(j);
        } catch (e) {
          if (e.status >= 400 && e.status < 500 && session && session.refresh_token === used) {
            session = null; me = null; write(K.session, null); write(K.me, null); emit();
          }
          throw e;
        }
      })();
      try { await refreshing; } finally { refreshing = null; }
    }

    async function ensureFresh() {
      if (session && session.expires_at - 60 < now() / 1000) await refresh();
    }

    // ---------- Account ----------
    async function signIn(email, password) {
      const j = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: String(email).trim(), password }, auth: false });
      saveSession(j);
      await loadMe();
      flush();
      return me;
    }

    // Confirms this login is one of the reps. RLS only shows the reps list to team members.
    async function loadMe() {
      const reps = await call('/rest/v1/reps?select=id,name,email,is_admin&active=is.true');
      const mine = (reps || []).find((r) => r.email && r.email.toLowerCase() === (session.email || '').toLowerCase());
      me = mine ? { name: mine.name, is_admin: !!mine.is_admin } : null;
      repIds = Object.fromEntries((reps || []).map((r) => [r.name, r.id]));
      write(K.me, me); write(K.reps, repIds);
      // Admins and GNS hub owners/managers can cut turf (018). Before 018 is run: admins only, and nothing to cut into.
      canCut = !!me && await call('/rest/v1/rpc/can_cut_turf', { method: 'POST', body: {} })
        .then((v) => v === true).catch((e) => (e.status === 404 ? false : !!(me && me.is_admin)));
      write(K.canCut, canCut);
      emit();
      return me;
    }

    async function signOut() {
      if (queue.length) throw new Error(`${queue.length} change(s) haven't synced yet. Get signal, tap Sync now, then sign out.`);
      try { if (session) await call('/auth/v1/logout', { method: 'POST' }); } catch (e) { /* offline is fine */ }
      session = null; me = null; canCut = false; cuts = null; byBbl.clear(); turfBy.clear(); notes.clear(); tags.clear(); appts.clear(); teamSaved = []; activity = {};
      write(K.session, null); write(K.me, null); write(K.canCut, null); write(K2.saved, null); write(K2.activity, null);
      emit();
    }

    // ---------- Queue: save on the phone first, then send ----------
    // A retry never double-saves: the database ignores a repeated client_id.
    function enqueue(kind, row) {
      if (!session || !me) throw new Error('Sign in first');
      const q = { kind, row: { client_id: uuid(), ...row } };
      queue.push(q);
      write(K.queue, queue);
      applyLocal(q);
      emit();
      flush();
      return q.row;
    }

    function markSent(q, failed) {
      const upd = (map, key) => { const cur = map.get(key); if (cur && cur.client_id === q.row.client_id) map.set(key, { ...cur, pending: false, failed: failed || undefined }); };
      if (q.kind === 'knock') upd(byBbl, q.row.bbl);
      if (q.kind === 'turf') upd(turfBy, q.row.tract);
      if (q.kind === 'note') upd(notes, q.row.client_id);
      if (q.kind === 'tag') upd(tags, q.row.client_id);
      if (q.kind === 'appt') upd(appts, q.row.client_id);
      if (q.kind === 'cut' && cuts) cuts = cuts.map((c) => (c.client_id === q.row.client_id ? { ...c, pending: false, failed: failed || undefined } : c));
      if (q.kind === 'apptUpd') { const a = appts.get(q.row.appt); if (a && a.lastUpdate === q.row.client_id) appts.set(q.row.appt, { ...a, statusPending: false, statusFailed: failed || undefined }); }
      if (q.kind === 'saved') teamSaved = teamSaved.map((x) => (x.client_id === q.row.client_id ? { ...x, pending: false, failed: failed || undefined } : x));
    }

    async function flush() {
      if (!sb || !session) return;
      while (flushing) await flushing;          // let an attempt already under way finish, then try again ourselves
      if (!queue.length) return;
      flushing = (async () => {
        while (queue.length) {
          const kind = queue[0].kind;
          let n = 0;
          while (n < queue.length && n < 50 && queue[n].kind === kind) n++;
          const batch = queue.slice(0, n);
          let failed = null;
          try {
            // Saved turfs: one row per rep per tract, so saving again updates the date. Everything else: a retry never double-saves.
            const conflict = kind === 'saved' ? 'rep_id,tract' : 'client_id';
            const resolution = kind === 'saved' ? 'merge-duplicates' : 'ignore-duplicates';
            await call(`/rest/v1/${TABLE[kind]}?on_conflict=${conflict}`, {
              method: 'POST', body: batch.map((q) => q.row), headers: { Prefer: `resolution=${resolution},return=minimal` },
            });
          } catch (e) {
            if (e.status === 401 || !e.status || e.status >= 500 || e.status === 429) break; // offline / signed out: try later
            failed = e.message;                   // the database refused it (a rule failed): keep it visible, stop retrying
          }
          const sent = new Set(batch.map((q) => q.row.client_id));
          queue = queue.filter((q) => !sent.has(q.row.client_id));
          write(K.queue, queue);
          batch.forEach((q) => markSent(q, failed));
          emit();
        }
      })();
      try { await flushing; } finally { flushing = null; }
    }

    // Remove one of our entries: from the queue if it never left the phone, else from the database.
    async function remove(kind, clientId) {
      const i = queue.findIndex((q) => q.row.client_id === clientId);
      if (i >= 0) { queue.splice(i, 1); write(K.queue, queue); return; }
      await call(`/rest/v1/${TABLE[kind]}?client_id=eq.${encodeURIComponent(clientId)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    }

    // ---------- House knocks ----------
    function record(bbl, tract, status, followup, address) {
      return enqueue('knock', {
        bbl: String(bbl), tract: String(tract), address: address ? String(address).slice(0, 100) : null,
        status, followup: followup || null, knocked_at: iso(),
      });
    }

    // Undo the latest knock on a house, if this rep made it (or they're the admin).
    async function undo(bbl) {
      const cur = byBbl.get(String(bbl));
      if (!cur) return false;
      await remove('knock', cur.client_id);
      byBbl.delete(String(bbl));
      emit();
      if (cur.lat != null) loadDoors().catch(() => {});   // a door pin: show the mark before this one
      return true;
    }

    // ---------- Door pins (018) ----------
    // Press and hold on a house (or search it) and mark it Not home, Not interested, Warm lead or Call back.
    // It's a knock with a spot. The house key is the spot ("P 40.71234 -73.81234"), or the key of the pin
    // being updated, so marking the same house again replaces what the map shows (the history stays).
    function addDoor({ key, tract, lat, lon, address, status, followup }) {
      if (!tract) throw new Error('Door pins go inside the scored tracts.');
      if (lat == null || lon == null) throw new Error('Pick the house on the map first.');
      const la = Math.round(lat * 1e6) / 1e6, lo = Math.round(lon * 1e6) / 1e6;
      return enqueue('knock', {
        bbl: key || `P ${la.toFixed(5)} ${lo.toFixed(5)}`, tract: String(tract), address: address ? String(address).slice(0, 100) : null,
        status, followup: followup || null, knocked_at: iso(), lat: la, lon: lo,
      });
    }
    const doorPins = () => [...byBbl.values()].filter((k) => k.lat != null && k.lon != null);
    // Everyone's door pins from the last doorDays days (newest mark per house).
    async function loadDoors() {
      const since = new Date(now() - doorDays * 86400000).toISOString();
      let rows;
      try {
        rows = await call(`/rest/v1/latest_knocks?lat=not.is.null&knocked_at=gte.${encodeURIComponent(since)}&select=bbl,tract,address,status,followup,knocked_at,client_id,rep,lat,lon&order=knocked_at.desc&limit=5000`);
      } catch (e) {
        if (e.status === 400 || e.status === 404) return null;   // 018 not run yet: no spot columns
        throw e;
      }
      const pend = pendingKeys('knock', 'bbl');
      for (const [bbl, k] of byBbl) if (k.lat != null && !pend.has(bbl)) byBbl.delete(bbl);
      for (const r of rows || []) if (!pend.has(r.bbl)) byBbl.set(r.bbl, { ...r, mine: !!me && r.rep === me.name });
      emit();
      return rows;
    }

    // ---------- Turf cuts (018) ----------
    // A leader (admin, or GNS hub owner/manager) draws an area and cuts it for a rep. Everyone sees it.
    function addCut({ rep, name, shape }) {
      if (!canCut) throw new Error('Only admins and managers can cut turf.');
      const id = repIds[rep];
      if (id == null) throw new Error('Pick who the turf is for.');
      const n = name == null ? '' : String(name).trim();
      if (n) { const problem = noteProblem(n, cutNameMax); if (problem) throw new Error(problem.replace('in notes', 'in turf names')); }
      if (!Array.isArray(shape) || shape.length < 3) throw new Error('Tap at least 3 corners.');
      if (cuts == null) cuts = [];
      return enqueue('cut', { rep_id: id, name: n || null, shape, cut_at: iso() });
    }
    // Remove a cut (kept in the database as history, stamped with who removed it).
    async function endCut(clientId) {
      const i = queue.findIndex((q) => q.kind === 'cut' && q.row.client_id === clientId);
      if (i >= 0) { queue.splice(i, 1); write(K.queue, queue); }
      else await call(`/rest/v1/turf_cuts?client_id=eq.${encodeURIComponent(clientId)}`, { method: 'PATCH', body: { ended_at: iso() }, headers: { Prefer: 'return=minimal' } });
      if (cuts) cuts = cuts.filter((c) => c.client_id !== clientId);
      emit();
    }
    async function loadCuts() {
      let rows;
      try {
        rows = await call('/rest/v1/team_turf_cuts?ended_at=is.null&select=client_id,rep,cut_by,name,shape,cut_at&order=cut_at.desc&limit=1000');
      } catch (e) {
        if (e.status === 404) { cuts = null; emit(); return null; }   // 018 not run yet
        throw e;
      }
      const pend = queue.filter((q) => q.kind === 'cut');
      cuts = (rows || []).map((c) => ({ ...c, mine: !!me && c.rep === me.name }));
      pend.forEach(applyLocal);
      emit();
      return cuts;
    }

    // ---------- Turf (area status) ----------
    function setTurf(tract, status) {
      return enqueue('turf', { tract: String(tract), status, set_at: iso() });
    }
    async function undoTurf(tract) {
      const cur = turfBy.get(String(tract));
      if (!cur) return false;
      await remove('turf', cur.client_id);
      turfBy.delete(String(tract));
      emit();
      loadTeam().catch(() => {});             // show what the area was before
      return true;
    }

    // ---------- Notes and pins ----------
    function addNote({ tract, bbl, address, lat, lon, body }) {
      const problem = noteProblem(body, noteMax);
      if (problem) throw new Error(problem);
      return enqueue('note', {
        tract: tract ? String(tract) : null, bbl: bbl ? String(bbl) : null,
        address: address ? String(address).slice(0, 100) : null,
        lat: lat == null ? null : Math.round(lat * 1e6) / 1e6, lon: lon == null ? null : Math.round(lon * 1e6) / 1e6,
        body: String(body).trim(), noted_at: iso(),
      });
    }
    async function deleteNote(clientId) {
      await remove('note', clientId);
      notes.delete(clientId);
      emit();
    }
    const byTime = (a, b) => (a.noted_at < b.noted_at ? 1 : -1);
    const notesFor = ({ bbl, tract }) => [...notes.values()]
      .filter((n) => (bbl ? n.bbl === String(bbl) : n.tract === String(tract) && !n.bbl && n.lat == null))
      .sort(byTime);
    const houseNotesInTract = (tract) => [...notes.values()].filter((n) => n.tract === String(tract) && n.bbl).sort(byTime);
    const pins = () => [...notes.values()].filter((n) => n.lat != null).sort(byTime);

    // ---------- Area tags ----------
    // Short labels on a tract for the team ("Good weekend turf"). Same rule as notes, shorter.
    const sameLabel = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
    function addTag(tract, label) {
      const problem = noteProblem(label, tagMax);
      if (problem) throw new Error(problem.replace('in notes', 'in tags'));
      const t = String(tract);
      if (tagsFor(t).some((x) => sameLabel(x.label, String(label)))) throw new Error('That tag is already on this area.');
      return enqueue('tag', { tract: t, label: String(label).trim(), tagged_at: iso() });
    }
    async function deleteTag(clientId) {
      await remove('tag', clientId);
      tags.delete(clientId);
      emit();
    }
    const tagsFor = (tract) => [...tags.values()].filter((x) => x.tract === String(tract))
      .sort((a, b) => (a.tagged_at < b.tagged_at ? -1 : 1));

    // ---------- Appointments ----------
    // A booked appointment, pinned where it is, for the whole team. The note is optional and
    // follows the same rule as notes (no phone numbers or emails).
    function addAppt({ tract, bbl, address, lat, lon, appt_at, note }) {
      if (lat == null || lon == null) throw new Error('Pick where the appointment is first.');
      const n = note == null ? '' : String(note).trim();
      if (n) { const problem = noteProblem(n, noteMax); if (problem) throw new Error(problem.replace('in notes', 'in appointment notes')); }
      return enqueue('appt', {
        tract: tract ? String(tract) : null, bbl: bbl ? String(bbl) : null,
        address: address ? String(address).slice(0, 100) : null,
        lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6,
        appt_at: appt_at || null, note: n || null, created_at: iso(),
      });
    }
    // What happened after: Sat, Closed, Delayed (with a new time), Canceled, Installed. Anyone on the
    // team can update any appointment; each change is stamped with the rep and kept as history.
    function setApptStatus(apptId, status, { appt_at, note } = {}) {
      if (!appts.has(String(apptId))) throw new Error('That appointment isn\'t loaded yet.');
      const n = note == null ? '' : String(note).trim();
      if (n) { const problem = noteProblem(n, noteMax); if (problem) throw new Error(problem.replace('in notes', 'in appointment notes')); }
      return enqueue('apptUpd', { appt: String(apptId), status, appt_at: appt_at || null, note: n || null, set_at: iso() });
    }
    // Undo a status change you made (the admin can undo anyone's), then reload to show the one before.
    async function undoApptStatus(updateId) {
      await remove('apptUpd', updateId);
      await loadTeam().catch(() => {});
    }
    async function apptHistory(apptId) {
      const rows = await call(`/rest/v1/appointment_history?appt=eq.${encodeURIComponent(apptId)}&select=client_id,status,appt_at,note,set_at,rep&order=set_at.desc`)
        .catch((e) => (e.status === 404 ? [] : Promise.reject(e)));
      const pend = queue.filter((q) => q.kind === 'apptUpd' && q.row.appt === String(apptId)).map((q) => ({ ...q.row, rep: me && me.name, pending: true }));
      return [...pend.reverse(), ...(rows || [])].map((r) => ({ ...r, mine: !!me && r.rep === me.name }));
    }
    async function deleteAppt(clientId) {
      await remove('appt', clientId);
      appts.delete(clientId);
      emit();
    }
    // Upcoming first (soonest), then ones with no time, then past ones (most recent first).
    const apptOrder = (a, b) => {
      const t = now(), wa = a.when_at || a.appt_at, wb = b.when_at || b.appt_at, ka = wa ? Date.parse(wa) : null, kb = wb ? Date.parse(wb) : null;
      const rank = (k) => (k == null ? 1 : k >= t ? 0 : 2);
      if (rank(ka) !== rank(kb)) return rank(ka) - rank(kb);
      if (ka == null) return a.created_at < b.created_at ? 1 : -1;
      return rank(ka) === 0 ? ka - kb : kb - ka;
    };
    const allAppts = () => [...appts.values()].sort(apptOrder);

    // ---------- Loading the team's data ----------
    const pendingKeys = (kind, key) => new Set(queue.filter((q) => q.kind === kind).map((q) => q.row[key]));

    // Everything for one tract: house statuses, notes and tags.
    async function loadTract(tract) {
      // Anything still on its way up when we ask stays on screen even if it lands after the answer was read.
      const waiting = { knock: pendingKeys('knock', 'bbl'), note: pendingKeys('note', 'client_id'), tag: pendingKeys('tag', 'client_id') };
      const both = (kind, key) => new Set([...waiting[kind], ...pendingKeys(kind, key)]);
      const [rows, ns, ts] = await Promise.all([
        call(`/rest/v1/latest_knocks?tract=eq.${encodeURIComponent(tract)}&select=bbl,tract,address,status,followup,knocked_at,client_id,rep,lat,lon`)
          .catch((e) => (e.status === 400 ? call(`/rest/v1/latest_knocks?tract=eq.${encodeURIComponent(tract)}&select=bbl,tract,address,status,followup,knocked_at,client_id,rep`) : Promise.reject(e))),  // before 018
        call(`/rest/v1/team_notes?tract=eq.${encodeURIComponent(tract)}&lat=is.null&select=client_id,tract,bbl,address,lat,lon,body,noted_at,rep`),
        call(`/rest/v1/team_tags?tract=eq.${encodeURIComponent(tract)}&select=client_id,tract,label,tagged_at,rep`).catch((e) => (e.status === 404 ? null : Promise.reject(e))),  // 404 until 005 is run
      ]);
      const pendTags = both('tag', 'client_id');
      if (ts) {
        for (const [id, x] of tags) if (x.tract === tract && !pendTags.has(id)) tags.delete(id);
        for (const x of ts) tags.set(x.client_id, { ...x, mine: !!me && x.rep === me.name });
      }
      const pend = both('knock', 'bbl');
      for (const [bbl, k] of byBbl) if (k.tract === tract && !pend.has(bbl)) byBbl.delete(bbl);
      for (const r of rows || []) if (!pend.has(r.bbl)) byBbl.set(r.bbl, { ...r, mine: !!me && r.rep === me.name });
      const pendNotes = both('note', 'client_id');
      for (const [id, n] of notes) if (n.tract === tract && n.lat == null && !pendNotes.has(id)) notes.delete(id);
      for (const n of ns || []) notes.set(n.client_id, { ...n, mine: !!me && n.rep === me.name });
      emit();
      return rows ? rows.length : 0;
    }

    // Team-wide: who has which turf, every pin and every appointment on the map.
    async function loadTeam() {
      const [turf, ps, as] = await Promise.all([
        call('/rest/v1/turf_status?select=tract,status,set_at,client_id,rep'),
        call('/rest/v1/team_notes?lat=not.is.null&select=client_id,tract,bbl,address,lat,lon,body,noted_at,rep&order=noted_at.desc&limit=2000'),
        call('/rest/v1/team_appointments?select=client_id,tract,bbl,address,lat,lon,appt_at,note,created_at,rep,status,status_at,status_rep,when_at&order=created_at.desc&limit=5000')
          .catch((e) => (e.status === 400   // 007 not run yet: no outcome columns
            ? call('/rest/v1/team_appointments?select=client_id,tract,bbl,address,lat,lon,appt_at,note,created_at,rep&order=created_at.desc&limit=5000')
            : e.status === 404 ? null : Promise.reject(e)))   // 404 until 006 is run
      ]);
      if (as) {
        const pendAppts = pendingKeys('appt', 'client_id');
        for (const id of [...appts.keys()]) if (!pendAppts.has(id)) appts.delete(id);
        for (const a of as) appts.set(a.client_id, { status: 'scheduled', when_at: a.appt_at, ...a, mine: !!me && a.rep === me.name });
        for (const q of queue) if (q.kind === 'apptUpd') applyLocal(q);   // unsent outcome changes stay on top
      }
      const pend = pendingKeys('turf', 'tract');
      for (const t of [...turfBy.keys()]) if (!pend.has(t)) turfBy.delete(t);
      for (const t of turf || []) if (!pend.has(t.tract)) turfBy.set(t.tract, { ...t, mine: !!me && t.rep === me.name });
      const pendNotes = pendingKeys('note', 'client_id');
      for (const [id, n] of notes) if (n.lat != null && !pendNotes.has(id)) notes.delete(id);
      for (const n of ps || []) notes.set(n.client_id, { ...n, mine: !!me && n.rep === me.name });
      emit();
    }

    async function tractProgress(tract) {
      const rows = await call(`/rest/v1/tract_progress?tract=eq.${encodeURIComponent(tract)}`);
      return (rows && rows[0]) || { tract, knocked: 0, booked: 0, interested: 0, come_back: 0, not_interested: 0, no_answer: 0 };
    }

    async function repStats() {
      return (await call('/rest/v1/rep_stats?select=rep,knocks,booked,knocks_today,booked_today,turf_claimed')) || [];
    }

    // ---------- Saved turfs ----------
    // A rep's own queue of tracts, with an optional planned date (YYYY-MM-DD).
    function saveTurf(tract, planDate) {
      return enqueue('saved', { tract: String(tract), plan_date: planDate || null, saved_at: iso() });
    }
    async function unsaveTurf(tract) {
      if (!me) return;
      const t = String(tract);
      const pending = queue.filter((q) => q.kind === 'saved' && q.row.tract === t);
      if (pending.length) { queue = queue.filter((q) => !pending.includes(q)); write(K.queue, queue); }
      const wasSaved = teamSaved.some((x) => x.tract === t && x.rep === me.name && !x.pending);
      teamSaved = teamSaved.filter((x) => !(x.tract === t && x.rep === me.name));
      write(K2.saved, teamSaved);
      emit();
      // The database only lets you remove your own, so filtering by tract is safe.
      if (wasSaved) await call(`/rest/v1/saved_turfs?tract=eq.${encodeURIComponent(t)}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
    }
    async function loadSaved() {
      const rows = (await call('/rest/v1/team_saved_turfs?select=client_id,tract,plan_date,saved_at,rep&order=plan_date.asc.nullslast,saved_at.asc')) || [];
      const pendingSaved = queue.filter((q) => q.kind === 'saved');
      teamSaved = rows.map((r) => ({ ...r, mine: !!me && r.rep === me.name }));
      pendingSaved.forEach(applyLocal);
      write(K2.saved, teamSaved.filter((x) => !x.pending));
      const tracts = [...new Set(teamSaved.map((x) => x.tract))];
      if (tracts.length) {
        const act = (await call(`/rest/v1/tract_activity?tract=in.(${tracts.join(',')})`)) || [];
        activity = Object.fromEntries(act.map((a) => [a.tract, a]));
        write(K2.activity, activity);
      }
      emit();
      return teamSaved;
    }
    // "working" once anyone has knocked, noted, pinned or claimed there; otherwise "queued".
    const turfStage = (tract) => {
      const a = activity[String(tract)];
      const localWork = [...byBbl.values()].some((k) => k.tract === String(tract)) || [...notes.values()].some((n) => n.tract === String(tract));
      return (a && (a.knocked || a.notes || a.pins || (a.turf_status && a.turf_status !== 'open'))) || localWork ? 'working' : 'queued';
    };

    // "My fit": doors, appointments and outcomes per rep per tract (008). null before 008 is run.
    async function loadRepResults() {
      try {
        results = (await call('/rest/v1/rep_tract_results?select=rep,tract,doors,last_knock_at,appts,sat,closed,installed&limit=20000')) || [];
      } catch (e) {
        if (e.status !== 404) throw e;
        results = null;
      }
      emit();
      return results;
    }

    // KPI scorecard numbers per rep per tract (011). The scorecard is a separate site that saves into this
    // database; the database only returns my own rows (the admin gets everyone's). Reflections are never read.
    async function loadScorecard() {
      try {
        scorecard = (await call('/rest/v1/scorecard_tract_kpis?select=rep,tract,days,first_day,last_day,knocked,answered,connections,pitches,appts_set,sat,closed,door_answer_rate,connection_rate,appts_per_100_doors,sit_rate&limit=20000')) || [];
      } catch (e) {
        if (e.status !== 404) throw e;
        scorecard = null;
      }
      emit();
      return scorecard;
    }

    // "My stuff": my call backs and warm leads across all tracts.
    async function myFollowups() {
      if (!me) return [];
      return (await call(`/rest/v1/latest_knocks?rep=eq.${encodeURIComponent(me.name)}&status=in.(come_back,interested)&order=knocked_at.desc&limit=200&select=bbl,tract,address,status,followup,knocked_at,rep`)) || [];
    }

    return {
      enabled: !!sb,
      signIn, signOut, loadMe, flush,
      record, undo, addDoor, doorPins, loadDoors, addCut, endCut, loadCuts,
      cuts: () => cuts || [], cutsReady: () => cuts != null, canCut: () => !!me && canCut,
      repNames: () => Object.keys(repIds),
      setTurf, undoTurf, addNote, deleteNote, addTag, deleteTag, tagsFor, addAppt, deleteAppt, setApptStatus, undoApptStatus, apptHistory,
      appts: allAppts, apptsIn: (tract) => allAppts().filter((a) => a.tract === String(tract)),
      myAppts: () => allAppts().filter((a) => !!me && a.rep === me.name),   // the default view: only the appointments I booked
      loadTract, loadTeam, tractProgress, repStats, myFollowups, loadRepResults,
      repResults: () => results,
      loadScorecard, scorecard: () => scorecard,
      saveTurf, unsaveTurf, loadSaved, turfStage,
      mySaved: () => teamSaved.filter((x) => me && x.rep === me.name),
      teamSaved: () => teamSaved,
      savedFor: (tract) => teamSaved.find((x) => me && x.rep === me.name && x.tract === String(tract)) || null,
      activityFor: (tract) => activity[String(tract)] || null,
      latest: (bbl) => byBbl.get(String(bbl)) || null,
      turf: (tract) => turfBy.get(String(tract)) || null,
      allTurf: () => turfBy,
      notesFor, houseNotesInTract, pins,
      noteProblem: (b) => noteProblem(b, noteMax),
      pendingCount: () => queue.length,
      signedIn: () => !!session,
      me: () => me,
      email: () => (session && session.email) || '',
      onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    };
  }

  root.TurfTeam = { createTeam, noteProblem };
})(typeof window !== 'undefined' ? window : globalThis);
