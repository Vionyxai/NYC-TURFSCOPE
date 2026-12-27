-- 020: several outcomes at one door (the KPI scorecard's clicker).
-- Already applied on the live project on Dec 27, 2026 (Gio typed "apply to live"), so there is nothing to run there.
-- Run once in the Supabase SQL Editor after 019. Safe to run twice. Nothing is deleted and no
-- number anyone already saved changes: every tap stored before this has no outcomes list, and
-- those count exactly as before. The hub's tables are not touched.
--
-- What changes (plain version): the clicker keeps one tap per door, at the furthest it got, and
-- now also sends "outcomes", every outcome tapped at that door, e.g.
-- ["answered","connected","pitched","warm"]. A door that was pitched and then became a warm lead
-- is a warm tap (warm 1) that also counts as a pitch.
--
-- Counting a door tap that has an outcomes list (the other numbers stay by button, as in 016):
--   answered           any outcome other than no_answer
--   connections        connected is in the list, or the rep answered yes (connected = true)
--   pitches            pitched, callback or set is in the list
--   pitches_connected  counted as a pitch and as a connection
-- No list (null): the 016 table, unchanged.

-- ---------- 1. The list on each tap ----------
alter table public.scorecard_taps add column if not exists outcomes text[];
alter table public.scorecard_taps drop constraint if exists scorecard_taps_outcomes_check;
alter table public.scorecard_taps add constraint scorecard_taps_outcomes_check check (outcomes is null or (
  cardinality(outcomes) between 1 and 9 and array_position(outcomes, null) is null
  and outcomes <@ array['no_answer', 'answered', 'connected', 'pitched', 'warm', 'callback', 'set', 'warm_to_set', 'callback_to_set']::text[]));
-- scorecard_taps_fix (016) keeps button, time and day fixed; outcomes, like connected, can change on a resend.

-- ---------- 2. The add-up reads the list ----------
create or replace function public.scorecard_tap_counts(p_rep smallint, p_day date) returns table (
  taps integer, knocked integer, answered integer, connections integer, pitches integer, warm integer,
  callbacks integer, appts_set integer, warm_set integer, cb_set integer, pitches_connected integer)
language sql stable security definer set search_path = public as $$
  with t as (
    select s.undone, s.button, s.connected, s.outcomes as o,
           s.button in ('no_answer', 'answered', 'connected', 'pitched', 'warm', 'callback', 'set') as door
    from public.scorecard_taps s
    where s.rep_id = p_rep and s.day = p_day
  ), f as (
    select t.*,
           case when o is null then button in ('answered', 'connected', 'pitched', 'warm', 'callback', 'set')
                else door and not (o <@ array['no_answer']::text[]) end as ans,
           case when o is null then button = 'connected' or (button in ('pitched', 'warm', 'callback', 'set') and coalesce(connected, false))
                else door and ('connected' = any(o) or coalesce(connected, false)) end as conn,
           case when o is null then button in ('pitched', 'callback', 'set')
                else door and o && array['pitched', 'callback', 'set']::text[] end as pitch
    from t
  )
  select count(*)::int,
         count(*) filter (where not undone and door)::int,
         count(*) filter (where not undone and ans)::int,
         count(*) filter (where not undone and conn)::int,
         count(*) filter (where not undone and pitch)::int,
         count(*) filter (where not undone and button = 'warm')::int,
         count(*) filter (where not undone and button = 'callback')::int,
         count(*) filter (where not undone and button in ('set', 'warm_to_set', 'callback_to_set'))::int,
         count(*) filter (where not undone and button = 'warm_to_set')::int,
         count(*) filter (where not undone and button = 'callback_to_set')::int,
         count(*) filter (where not undone and pitch and conn)::int
  from f
$$;

-- ---------- 3. log_taps stores the list ----------
-- Same as 016, plus "outcomes": missing, null or [] = no list; otherwise up to 9 known names
-- ("reject: unknown outcome" / "reject: outcomes must be a list"). Sending the same tap id again
-- with a list replaces the stored list; sending it without one keeps it (like connected).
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
  v_out   text[];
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
      -- outcomes: every outcome tapped at this door (020). Missing, null or [] = no list.
      if jsonb_typeof(t -> 'outcomes') not in ('array', 'null') then raise exception 'reject: outcomes must be a list'; end if;
      v_out := null;
      if jsonb_typeof(t -> 'outcomes') = 'array' then
        if jsonb_array_length(t -> 'outcomes') > 9 then raise exception 'reject: too many outcomes (9 at most)'; end if;
        if exists (select 1 from jsonb_array_elements(t -> 'outcomes') e
                   where jsonb_typeof(e) <> 'string' or (e #>> '{}') not in ('no_answer', 'answered', 'connected', 'pitched', 'warm',
                                                                         'callback', 'set', 'warm_to_set', 'callback_to_set')) then
          raise exception 'reject: unknown outcome';
        end if;
        select array_agg(x.e order by x.i) into v_out from jsonb_array_elements_text(t -> 'outcomes') with ordinality x(e, i);
      end if;

      select * into ex from public.scorecard_taps s where s.id = v_id for update;
      if found then
        -- Sent before: only fill in the connection answer, the outcomes list, or mark it undone.
        if ex.rep_id <> me then raise exception 'reject: not your tap'; end if;
        update public.scorecard_taps s
           set connected = coalesce(v_conn, s.connected), outcomes = coalesce(v_out, s.outcomes), undone = s.undone or v_undo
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
        insert into public.scorecard_taps (id, rep_id, button, connected, tapped_at, undone, outcomes)
        values (v_id, me, t ->> 'button', v_conn, v_at, v_undo, v_out)
        returning day into v_day;
      end if;
      if not v_day = any(touched) then touched := touched || v_day; end if;
      out := out || jsonb_build_array(jsonb_build_object('id', t -> 'id', 'ok', true, 'error', null));
    exception when others then
      out := out || jsonb_build_array(jsonb_build_object('id', t -> 'id', 'ok', false, 'error', sqlerrm));
    end;
  end loop;

  foreach d in array touched loop
    perform public.scorecard_add_up(me, d);   -- Sundays count since 019
  end loop;
  return out;
end $$;

revoke all on function public.scorecard_tap_counts(smallint, date) from public, anon, authenticated;
revoke all on function public.log_taps(jsonb) from public, anon, authenticated;
grant execute on function public.log_taps(jsonb) to authenticated;
