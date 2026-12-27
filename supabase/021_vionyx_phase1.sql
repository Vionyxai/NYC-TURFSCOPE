-- 021: VIONYX Phase 1 — said vs. did + one question (vionyx-execution_1.md, Phase 1).
-- Already applied on the live project on Dec 27, 2026 (by the Vionyx V2 session) and on the TEST
-- project, so there is nothing to run there. This file is what live ran, plus one
-- "drop policy if exists" line so it is safe to run twice. Nothing is deleted and no existing
-- scorecard row changes. The hub's tables are not touched.
--
-- What it does (plain version):
--   vionyx_shots           one row per rep per day: the doors and sets target they called that
--                          morning. Locked after the first door tap of the day; a shot called
--                          after knocking started is marked late. Each rep reads and writes only
--                          their own row. No admin read exception (not for pay, ranking or review).
--   vionyx_question_picks  which reflection box was picked for tonight's question (win, lost,
--                          objection, or improve). Stored once so a second phone agrees and the
--                          question does not change if numbers update later. Each rep reads and
--                          writes only their own row. No admin read exception.
--   vionyx_settings        one row: enabled boolean. Authenticated reps read it; only admins write
--                          it. When false, the scorecard hides the VIONYX button without changing
--                          the scorecard or the clicker.
--   save_vionyx_shot       the only way to write a shot. Locks doors and sets once any door tap
--                          exists for that day. A shot called after knocking started is marked late.
--   vionyx_is_on           returns vionyx_settings.enabled (or false if no row). Reps call this
--                          on sign-in to know whether to show the button.
--   vionyx_team_week       admin-only. Returns rep_id, day, days_logged, shot_called, shot_hit for
--                          each active rep × each day of the week. No words, no targets, no
--                          reflection text. Shot hit = knocked >= doors target AND appts_set >= sets
--                          target.

-- ---------- 1. Shot table ----------
create table if not exists public.vionyx_shots (
  rep_id      smallint not null references public.reps (id),
  day         date not null,
  doors       smallint not null check (doors > 0),
  sets        smallint not null check (sets >= 0),
  called_at   timestamptz not null,
  changed_at  timestamptz not null,
  late        boolean not null default false,
  primary key (rep_id, day)
);

alter table public.vionyx_shots enable row level security;
drop policy if exists "reps see their own shots"   on public.vionyx_shots;
drop policy if exists "reps add their own shots"   on public.vionyx_shots;
create policy "reps see their own shots" on public.vionyx_shots
  for select to authenticated using (rep_id = public.my_rep_id());
create policy "reps add their own shots" on public.vionyx_shots
  for insert to authenticated with check (rep_id = public.my_rep_id());
revoke all on public.vionyx_shots from anon, authenticated;
grant select on public.vionyx_shots to authenticated;   -- no direct writes: save_vionyx_shot() only

-- ---------- 2. Question-pick table ----------
create table if not exists public.vionyx_question_picks (
  rep_id  smallint not null references public.reps (id),
  day     date not null,
  box     text not null check (box in ('win', 'lost', 'objection', 'improve')),
  primary key (rep_id, day)
);

alter table public.vionyx_question_picks enable row level security;
drop policy if exists "reps see their own picks"    on public.vionyx_question_picks;
drop policy if exists "reps write their own picks"  on public.vionyx_question_picks;
drop policy if exists "reps update their own picks" on public.vionyx_question_picks;
create policy "reps see their own picks" on public.vionyx_question_picks
  for select to authenticated using (rep_id = public.my_rep_id());
create policy "reps write their own picks" on public.vionyx_question_picks
  for insert to authenticated with check (rep_id = public.my_rep_id());
create policy "reps update their own picks" on public.vionyx_question_picks
  for update to authenticated using (rep_id = public.my_rep_id()) with check (rep_id = public.my_rep_id());
revoke all on public.vionyx_question_picks from anon, authenticated;
grant select, insert, update on public.vionyx_question_picks to authenticated;

-- ---------- 3. Settings table (one row) ----------
create table if not exists public.vionyx_settings (
  singleton boolean primary key default true check (singleton),
  enabled   boolean not null default true
);
insert into public.vionyx_settings (singleton, enabled) values (true, true)
  on conflict (singleton) do nothing;

alter table public.vionyx_settings enable row level security;
drop policy if exists "reps read vionyx settings"   on public.vionyx_settings;
drop policy if exists "admins write vionyx settings" on public.vionyx_settings;
create policy "reps read vionyx settings" on public.vionyx_settings
  for select to authenticated using (true);
create policy "admins write vionyx settings" on public.vionyx_settings
  for update to authenticated using (public.i_am_admin()) with check (public.i_am_admin());
revoke all on public.vionyx_settings from anon, authenticated;
grant select, update on public.vionyx_settings to authenticated;

-- ---------- 4. vionyx_is_on ----------
create or replace function public.vionyx_is_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select enabled from public.vionyx_settings limit 1), false)
$$;

-- ---------- 5. save_vionyx_shot ----------
-- Upserts the shot for the calling rep on the given day. Doors and sets are locked once any
-- non-undone door-movement tap (not warm_to_set, callback_to_set) exists for that day.
-- A shot whose called_at is after the first tap's tapped_at is marked late.
-- Not on the team (my_rep_id() is null): the whole call fails and nothing is saved.
create or replace function public.save_vionyx_shot(
  p_day       date,
  p_doors     smallint,
  p_sets      smallint,
  p_called_at timestamptz,
  p_changed_at timestamptz
) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  me        smallint := public.my_rep_id();
  first_tap timestamptz;
  is_late   boolean;
begin
  if me is null then
    raise exception 'not_on_team: sign in as an active rep' using errcode = '42501';
  end if;
  if p_doors is null or p_doors <= 0 then
    raise exception 'doors must be greater than 0' using errcode = '22023';
  end if;
  if p_sets is null or p_sets < 0 then
    raise exception 'sets must be 0 or greater' using errcode = '22023';
  end if;
  -- First non-undone door-movement tap for this rep on this day.
  select min(t.tapped_at) into first_tap
  from public.scorecard_taps t
  where t.rep_id = me and t.day = p_day and not t.undone
    and t.button in ('no_answer', 'answered', 'connected', 'pitched', 'warm', 'callback', 'set');
  is_late := first_tap is not null and p_called_at > first_tap;
  insert into public.vionyx_shots (rep_id, day, doors, sets, called_at, changed_at, late)
  values (me, p_day, p_doors, p_sets, p_called_at, p_changed_at, is_late)
  on conflict (rep_id, day) do update set
    doors      = case when first_tap is not null then vionyx_shots.doors else excluded.doors end,
    sets       = case when first_tap is not null then vionyx_shots.sets  else excluded.sets  end,
    changed_at = excluded.changed_at,
    late       = excluded.late;
end $$;

-- ---------- 6. vionyx_team_week ----------
-- Admin-only. Returns one row per active rep per day in the week. No reflection text, no targets.
-- shot_hit = doors knocked >= target AND appts_set >= target (both nulls count as 0).
create or replace function public.vionyx_team_week(week_of date default null) returns table (
  rep_id      smallint,
  day         date,
  days_logged boolean,
  shot_called boolean,
  shot_hit    boolean
)
language sql stable security definer set search_path = public as $$
  with wk as (
    select date_trunc('week',
      coalesce(vionyx_team_week.week_of, (now() at time zone 'America/New_York')::date)
    )::date as mon
  )
  select r.id,
         (wk.mon + i)::date,
         (sd.rep_id is not null),
         (vs.rep_id is not null),
         (vs.rep_id is not null
            and coalesce(sd.knocked, 0) >= vs.doors
            and coalesce(sd.appts_set, 0) >= vs.sets)
  from wk
  cross join generate_series(0, 6) i
  cross join public.reps r
  left join public.scorecard_days sd on sd.rep_id = r.id and sd.day = (wk.mon + i)::date
  left join public.vionyx_shots vs on vs.rep_id = r.id and vs.day = (wk.mon + i)::date
  where r.active and public.i_am_admin()
  order by (wk.mon + i)::date, r.id
$$;

revoke all on function public.vionyx_is_on() from public, anon, authenticated;
revoke all on function public.save_vionyx_shot(date, smallint, smallint, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.vionyx_team_week(date) from public, anon, authenticated;
grant execute on function public.vionyx_is_on() to authenticated;
grant execute on function public.save_vionyx_shot(date, smallint, smallint, timestamptz, timestamptz) to authenticated;
grant execute on function public.vionyx_team_week(date) to authenticated;
