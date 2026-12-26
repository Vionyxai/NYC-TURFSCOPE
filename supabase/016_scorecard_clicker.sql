-- 016: the door clicker (clicker-execution.md, Step 2). One tap per door on the phone; the
-- database stores every tap and adds them up into 9 of the scorecard's numbers.
-- Already applied on the live project on Dec 26, 2026 (Gio typed "apply to live"), so there is nothing to run there.
-- Run once in the Supabase SQL Editor after 015. Safe to run twice. Nothing is deleted, and no
-- number anyone already saved changes. The hub's tables are not touched.
--
-- How it works (plain version):
--   scorecard_taps     one row per tap: which button, whether the rep made a connection
--                      (yes / no / blank), when, and whether it was undone. The phone makes the
--                      id, so sending the same tap again never counts twice. Each rep reads only
--                      their own taps; nobody writes the table directly.
--   log_taps(taps)     the only way in. Saves a batch for the signed-in rep, then recounts each
--                      day it touched and writes the 9 numbers into scorecard_days.
--   hand_edited        on scorecard_days: which of the 9 numbers a person typed. Typed numbers
--                      win; the add-up leaves them alone. Clearing one hands it back to the taps.
--   pitches_connected  pitched, callback and set taps where the rep made a connection. Blank on
--                      days without the clicker.
--
-- Counting (one tap per door, at the furthest it got; "asks" = counts a connection only when
-- the rep answered yes, blank counts as no):
--   button            knocked answered connections pitches  also
--   no_answer            1
--   answered             1       1
--   connected            1       1        1
--   pitched              1       1       asks        1
--   warm                 1       1       asks                warm 1
--   callback             1       1       asks        1      callbacks 1
--   set                  1       1       asks        1      appts_set 1
--   warm_to_set                                             appts_set 1, warm_set 1
--   callback_to_set                                         appts_set 1, cb_set 1
-- Sundays: the tap is stored, but there is no Sunday scorecard row, so it isn't added up.

-- ---------- 1. The taps ----------
create table if not exists public.scorecard_taps (
  id         uuid primary key,                                   -- made on the phone
  rep_id     smallint not null references public.reps (id),
  button     text not null check (button in ('no_answer', 'answered', 'connected', 'pitched', 'warm',
                                             'callback', 'set', 'warm_to_set', 'callback_to_set')),
  connected  boolean,                                            -- yes / no / blank
  tapped_at  timestamptz not null,
  day        date not null,                                      -- New York date of tapped_at (set below)
  undone     boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists scorecard_taps_rep_day on public.scorecard_taps (rep_id, day);

-- The database works out the day, and the first send is final: only connected and undone can
-- change later, and undone never goes back to false.
create or replace function public.scorecard_taps_fix() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.day        := (new.tapped_at at time zone 'America/New_York')::date;
    new.created_at := now();
  else
    new.id         := old.id;
    new.rep_id     := old.rep_id;
    new.button     := old.button;
    new.tapped_at  := old.tapped_at;
    new.day        := old.day;
    new.created_at := old.created_at;
    new.undone     := old.undone or coalesce(new.undone, false);
  end if;
  return new;
end $$;
drop trigger if exists scorecard_taps_fix on public.scorecard_taps;
create trigger scorecard_taps_fix before insert or update on public.scorecard_taps
  for each row execute function public.scorecard_taps_fix();

alter table public.scorecard_taps enable row level security;
drop policy if exists "reps see their own taps" on public.scorecard_taps;
create policy "reps see their own taps" on public.scorecard_taps
  for select to authenticated using (rep_id = public.my_rep_id());
revoke all on public.scorecard_taps from anon, authenticated;
grant select on public.scorecard_taps to authenticated;   -- no direct writes: log_taps() only

-- ---------- 2. Two new scorecard columns ----------
alter table public.scorecard_days add column if not exists pitches_connected integer check (pitches_connected between 0 and 100000);
alter table public.scorecard_days add column if not exists hand_edited text[] not null default '{}';
alter table public.scorecard_days drop constraint if exists scorecard_days_hand_edited_check;
alter table public.scorecard_days add constraint scorecard_days_hand_edited_check check (hand_edited <@ array[
  'knocked', 'answered', 'connections', 'pitches', 'warm', 'callbacks', 'appts_set', 'warm_set', 'cb_set']::text[]);

-- ---------- 3. The add-up ----------
-- The 10 counts for one rep's day, from the taps that aren't undone. taps = every tap stored
-- that day (undone included), so a day where everything was undone still shows real zeros.
create or replace function public.scorecard_tap_counts(p_rep smallint, p_day date) returns table (
  taps integer, knocked integer, answered integer, connections integer, pitches integer, warm integer,
  callbacks integer, appts_set integer, warm_set integer, cb_set integer, pitches_connected integer)
language sql stable security definer set search_path = public as $$
  select count(*)::int,
         count(*) filter (where not undone and button in ('no_answer', 'answered', 'connected', 'pitched', 'warm', 'callback', 'set'))::int,
         count(*) filter (where not undone and button in ('answered', 'connected', 'pitched', 'warm', 'callback', 'set'))::int,
         count(*) filter (where not undone and (button = 'connected' or (button in ('pitched', 'warm', 'callback', 'set') and connected)))::int,
         count(*) filter (where not undone and button in ('pitched', 'callback', 'set'))::int,
         count(*) filter (where not undone and button = 'warm')::int,
         count(*) filter (where not undone and button = 'callback')::int,
         count(*) filter (where not undone and button in ('set', 'warm_to_set', 'callback_to_set'))::int,
         count(*) filter (where not undone and button = 'warm_to_set')::int,
         count(*) filter (where not undone and button = 'callback_to_set')::int,
         count(*) filter (where not undone and button in ('pitched', 'callback', 'set') and connected)::int
  from public.scorecard_taps
  where rep_id = p_rep and day = p_day
$$;

-- Writes one rep's day from the taps. Hand-edited numbers are kept; nothing else on the row
-- (sat, closed, cancelled, installed, commission, tract, zip, reflections) is touched.
create or replace function public.scorecard_add_up(p_rep smallint, p_day date) returns void
language plpgsql volatile security definer set search_path = public as $$
declare c record;
begin
  if extract(isodow from p_day) = 7 or p_day < date '2024-01-01' then return; end if;   -- no Sunday rows
  select * into c from public.scorecard_tap_counts(p_rep, p_day);
  if c.taps = 0 then return; end if;
  perform set_config('turfscope.clicker_add_up', 'on', true);   -- so the hand-edit triggers stand aside
  insert into public.scorecard_days as d (rep_id, day, knocked, answered, connections, pitches, warm, callbacks,
                                          appts_set, warm_set, cb_set, pitches_connected)
  values (p_rep, p_day, c.knocked, c.answered, c.connections, c.pitches, c.warm, c.callbacks,
          c.appts_set, c.warm_set, c.cb_set, c.pitches_connected)
  on conflict (rep_id, day) do update set
    knocked     = case when 'knocked'     = any(d.hand_edited) then d.knocked     else excluded.knocked     end,
    answered    = case when 'answered'    = any(d.hand_edited) then d.answered    else excluded.answered    end,
    connections = case when 'connections' = any(d.hand_edited) then d.connections else excluded.connections end,
    pitches     = case when 'pitches'     = any(d.hand_edited) then d.pitches     else excluded.pitches     end,
    warm        = case when 'warm'        = any(d.hand_edited) then d.warm        else excluded.warm        end,
    callbacks   = case when 'callbacks'   = any(d.hand_edited) then d.callbacks   else excluded.callbacks   end,
    appts_set   = case when 'appts_set'   = any(d.hand_edited) then d.appts_set   else excluded.appts_set   end,
    warm_set    = case when 'warm_set'    = any(d.hand_edited) then d.warm_set    else excluded.warm_set    end,
    cb_set      = case when 'cb_set'      = any(d.hand_edited) then d.cb_set      else excluded.cb_set      end,
    pitches_connected = excluded.pitches_connected;
  perform set_config('turfscope.clicker_add_up', 'off', true);
end $$;

-- ---------- 4. Hand edits win ----------
-- The scorecard saves only the fields that changed (rep_id, day and the edited columns, through
-- its normal upsert). A column the save sends with a number becomes hand edited; one sent blank
-- (cleared on purpose) goes back to the tap count. The app can't set hand_edited or
-- pitches_connected itself: whatever it sends there is replaced.
create or replace function public.scorecard_hand_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_setting('turfscope.clicker_add_up', true) = 'on' then return new; end if;   -- the add-up's own write
  if tg_op = 'INSERT' then
    new.pitches_connected := null;
    new.hand_edited := array(select c from unnest(array['knocked', 'answered', 'connections', 'pitches', 'warm',
                                                        'callbacks', 'appts_set', 'warm_set', 'cb_set']) c
                             where to_jsonb(new) ->> c is not null);
  else
    new.pitches_connected := old.pitches_connected;
    new.hand_edited := old.hand_edited;
  end if;
  return new;
end $$;

-- Runs once per column the save actually sent (before update of <column>), after the guard
-- (Postgres runs triggers of the same kind in name order).
create or replace function public.scorecard_hand_column() returns trigger
language plpgsql security definer set search_path = public as $$
declare col text := tg_argv[0]; v jsonb;
begin
  if current_setting('turfscope.clicker_add_up', true) = 'on' then return new; end if;
  if to_jsonb(new) ->> col is not null then
    if not col = any(new.hand_edited) then new.hand_edited := array_append(new.hand_edited, col); end if;
  else
    new.hand_edited := array_remove(new.hand_edited, col);
    select to_jsonb(c) -> col into v from public.scorecard_tap_counts(new.rep_id, new.day) c where c.taps > 0;
    if v is not null then new := jsonb_populate_record(new, jsonb_build_object(col, v)); end if;
  end if;
  return new;
end $$;

drop trigger if exists scorecard_hand_0_guard on public.scorecard_days;
create trigger scorecard_hand_0_guard before insert or update on public.scorecard_days
  for each row execute function public.scorecard_hand_guard();
do $$
declare col text;
begin
  foreach col in array array['knocked', 'answered', 'connections', 'pitches', 'warm', 'callbacks', 'appts_set', 'warm_set', 'cb_set'] loop
    execute format('drop trigger if exists %I on public.scorecard_days', 'scorecard_hand_1_' || col);
    execute format('create trigger %I before update of %I on public.scorecard_days for each row execute function public.scorecard_hand_column(%L)',
                   'scorecard_hand_1_' || col, col, col);
  end loop;
end $$;

-- Old days: every number already filled in counts as typed, so the clicker never changes it.
-- Only rows with no taps and nothing listed yet, so running this file again changes nothing.
-- The time stamp trigger is paused so updated_at stays as it was.
do $$ begin
  alter table public.scorecard_days disable trigger scorecard_days_touch;
  perform set_config('turfscope.clicker_add_up', 'on', true);
  update public.scorecard_days d
     set hand_edited = array(select c from unnest(array['knocked', 'answered', 'connections', 'pitches', 'warm',
                                                        'callbacks', 'appts_set', 'warm_set', 'cb_set']) c
                             where to_jsonb(d) ->> c is not null)
   where d.hand_edited = '{}'
     and not exists (select 1 from public.scorecard_taps t where t.rep_id = d.rep_id and t.day = d.day)
     and (d.knocked is not null or d.answered is not null or d.connections is not null or d.pitches is not null
          or d.warm is not null or d.callbacks is not null or d.appts_set is not null or d.warm_set is not null or d.cb_set is not null);
  perform set_config('turfscope.clicker_add_up', 'off', true);
  alter table public.scorecard_days enable trigger scorecard_days_touch;
end $$;

-- ---------- 5. log_taps: the phone sends its waiting taps here ----------
-- Input: [{id, button, connected, tapped_at, undone}, ...]. Uses the signed-in rep, never a rep
-- id from the phone. Returns one entry per tap, in order: {id, ok, error}. An error starting
-- with "reject:" can never succeed (drop it); any other error is worth sending again.
-- Not signed in, or not an active rep: the whole call fails and nothing is saved.
create or replace function public.log_taps(taps jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  me      smallint := public.my_rep_id();
  t       jsonb;
  out     jsonb := '[]'::jsonb;
  days    date[] := '{}';
  touched date[] := '{}';
  d       date;
  v_id    uuid;
  v_at    timestamptz;
  v_conn  boolean;
  v_undo  boolean;
  v_day   date;
  ex      public.scorecard_taps%rowtype;
begin
  if me is null then
    raise exception 'not_on_team: sign in as an active rep' using errcode = '42501';
  end if;
  if taps is null or jsonb_typeof(taps) <> 'array' then
    raise exception 'taps must be a JSON array' using errcode = '22023';
  end if;
  if jsonb_array_length(taps) > 500 then
    raise exception 'too many taps in one send (500 at most)' using errcode = '22023';
  end if;

  -- Lock each rep-day this batch touches, oldest first, so two sends at once can't miscount.
  for t in select value from jsonb_array_elements(taps) loop
    begin
      select s.day into v_day from public.scorecard_taps s where s.id = (t ->> 'id')::uuid;
      if v_day is null then v_day := ((t ->> 'tapped_at')::timestamptz at time zone 'America/New_York')::date; end if;
      if v_day is not null and not v_day = any(days) then days := days || v_day; end if;
    exception when others then null;   -- a bad tap is reported below
    end;
  end loop;
  for d in select x from unnest(days) x order by x loop
    perform pg_advisory_xact_lock(me, (d - date '2000-01-01'));
  end loop;

  for t in select value from jsonb_array_elements(taps) loop
    begin
      if jsonb_typeof(t) is distinct from 'object' then raise exception 'reject: not a tap'; end if;
      begin
        v_id := (t ->> 'id')::uuid;
      exception when others then raise exception 'reject: bad id';
      end;
      if v_id is null then raise exception 'reject: bad id'; end if;
      if jsonb_typeof(t -> 'connected') not in ('boolean', 'null') then raise exception 'reject: connected must be true, false or null'; end if;
      if jsonb_typeof(t -> 'undone') not in ('boolean', 'null') then raise exception 'reject: undone must be true or false'; end if;
      v_conn := case when jsonb_typeof(t -> 'connected') = 'boolean' then (t -> 'connected')::boolean end;   -- missing or null = blank
      v_undo := case when jsonb_typeof(t -> 'undone') = 'boolean' then (t -> 'undone')::boolean else false end;

      select * into ex from public.scorecard_taps s where s.id = v_id for update;
      if found then
        -- Sent before: only fill in the connection answer or mark it undone.
        if ex.rep_id <> me then raise exception 'reject: not your tap'; end if;
        update public.scorecard_taps s
           set connected = coalesce(v_conn, s.connected), undone = s.undone or v_undo
         where s.id = v_id;
        v_day := ex.day;
      else
        if coalesce(t ->> 'button', '') not in ('no_answer', 'answered', 'connected', 'pitched', 'warm',
                                                'callback', 'set', 'warm_to_set', 'callback_to_set') then
          raise exception 'reject: unknown button';
        end if;
        begin
          v_at := (t ->> 'tapped_at')::timestamptz;
        exception when others then raise exception 'reject: bad time';
        end;
        if v_at is null then raise exception 'reject: bad time'; end if;
        if v_at > now() + interval '10 minutes' then raise exception 'reject: time is in the future'; end if;
        if v_at < now() - interval '7 days' then raise exception 'reject: older than 7 days'; end if;
        insert into public.scorecard_taps (id, rep_id, button, connected, tapped_at, undone)
        values (v_id, me, t ->> 'button', v_conn, v_at, v_undo)
        returning day into v_day;
      end if;
      if not v_day = any(touched) then touched := touched || v_day; end if;
      out := out || jsonb_build_array(jsonb_build_object('id', t -> 'id', 'ok', true, 'error', null));
    exception when others then
      out := out || jsonb_build_array(jsonb_build_object('id', t -> 'id', 'ok', false, 'error', sqlerrm));
    end;
  end loop;

  foreach d in array touched loop
    perform public.scorecard_add_up(me, d);   -- skips Sundays
  end loop;
  return out;
end $$;

revoke all on function public.scorecard_tap_counts(smallint, date), public.scorecard_add_up(smallint, date) from public, anon, authenticated;
revoke all on function public.scorecard_hand_column(), public.scorecard_hand_guard(), public.scorecard_taps_fix() from public, anon, authenticated;   -- triggers only
revoke all on function public.log_taps(jsonb) from public, anon, authenticated;
grant execute on function public.log_taps(jsonb) to authenticated;

-- ---------- 6. pitches_connected in the admin and Claude views (013's privacy kept) ----------
drop view if exists public.scorecard_tract_kpis;
drop function if exists public.scorecard_kpi_days();
drop function if exists public.scorecard_team_days(date);
drop function if exists public.scorecard_shared(text);

create function public.scorecard_team_days(week_of date default null) returns table (
  rep_id smallint, day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  cancelled integer, installed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text,
  reflections_shared boolean, updated_at timestamptz, pitches_connected integer)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
         case when s.shared then d.win       end,
         case when s.shared then d.lost      end,
         case when s.shared then d.objection end,
         case when s.shared then d.followups end,
         case when s.shared then d.improve   end,
         s.shared, d.updated_at, d.pitches_connected
  from public.scorecard_days d
  cross join lateral (select coalesce((select p.share_reflections from public.scorecard_prefs p where p.rep_id = d.rep_id), false) as shared) s
  where public.i_am_admin()
    and (scorecard_team_days.week_of is null or d.week = scorecard_team_days.week_of)
  order by d.day, d.rep_id
$$;

create function public.scorecard_kpi_days() returns table (
  rep_id smallint, day date, tract text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer, sat integer, closed integer,
  cancelled integer, installed integer, pitches_connected integer)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.tract, d.knocked, d.answered, d.connections, d.pitches, d.appts_set, d.sat, d.closed,
         d.cancelled, d.installed, d.pitches_connected
  from public.scorecard_days d
  where d.tract is not null and (d.rep_id = public.my_rep_id() or public.i_am_admin())
$$;

create view public.scorecard_tract_kpis with (security_invoker = true) as
  select r.name as rep,
         d.tract,
         count(*)                as days,
         min(d.day)              as first_day,
         max(d.day)              as last_day,
         sum(d.knocked)          as knocked,
         sum(d.answered)         as answered,
         sum(d.connections)      as connections,
         sum(d.pitches)          as pitches,
         sum(d.appts_set)        as appts_set,
         sum(d.sat)              as sat,
         sum(d.closed)           as closed,
         round(100.0 * sum(d.answered)    filter (where d.answered    is not null and d.knocked   is not null)
                / nullif(sum(d.knocked)   filter (where d.answered    is not null and d.knocked   is not null), 0), 1) as door_answer_rate,
         round(100.0 * sum(d.connections) filter (where d.connections is not null and d.answered  is not null)
                / nullif(sum(d.answered)  filter (where d.connections is not null and d.answered  is not null), 0), 1) as connection_rate,
         round(100.0 * sum(d.appts_set)   filter (where d.appts_set   is not null and d.knocked   is not null)
                / nullif(sum(d.knocked)   filter (where d.appts_set   is not null and d.knocked   is not null), 0), 2) as appts_per_100_doors,
         round(100.0 * sum(d.sat)         filter (where d.sat         is not null and d.appts_set is not null)
                / nullif(sum(d.appts_set) filter (where d.sat         is not null and d.appts_set is not null), 0), 1) as sit_rate,
         sum(d.cancelled)        as cancelled,
         sum(d.installed)        as installed,
         sum(d.pitches_connected) as pitches_connected
  from public.scorecard_kpi_days() d
  join public.reps r on r.id = d.rep_id
  group by r.name, d.tract;

create function public.scorecard_shared(code text) returns table (
  day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  cancelled integer, installed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text,
  pitches_connected integer)
language sql stable security definer set search_path = public as $$
  select d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
         d.win, d.lost, d.objection, d.followups, d.improve, d.pitches_connected
  from public.scorecard_shares s
  join public.reps r on r.id = s.rep_id and r.active
  join public.scorecard_days d on d.rep_id = s.rep_id
  where scorecard_shared.code ~ '^[0-9a-f]{64}$' and s.code = scorecard_shared.code
  order by d.day
$$;

revoke all on public.scorecard_tract_kpis from anon, authenticated;
grant select on public.scorecard_tract_kpis to authenticated;
revoke all on function public.scorecard_team_days(date), public.scorecard_kpi_days(), public.scorecard_shared(text) from public, anon, authenticated;
grant execute on function public.scorecard_team_days(date), public.scorecard_kpi_days() to authenticated;
grant execute on function public.scorecard_shared(text) to anon, authenticated;
