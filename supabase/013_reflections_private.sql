-- 013: KPI scorecard reflections are private unless the rep shares them with admins.
-- Run once in the Supabase SQL Editor. Safe to run twice. Nothing is deleted.
--
-- Since 012 every rep is an admin, so "admins can read every day" would mean everyone reads
-- everyone's end-of-day reflections. Now:
--   - Each rep still sees and edits only their own days (reflections included).
--   - Admins read the team's numbers through scorecard_team_days(), which blanks a rep's five
--     reflection answers unless that rep turned on "Share my reflections with admins".
--   - The per-tract numbers (scorecard_tract_kpis) never contain reflections; admins still see
--     every rep's numbers there.
--   - scorecard_prefs holds each rep's switch. Off by default.

create table if not exists public.scorecard_prefs (
  rep_id            smallint primary key default public.my_rep_id() references public.reps (id),
  share_reflections boolean not null default false,
  updated_at        timestamptz not null default now()
);
alter table public.scorecard_prefs enable row level security;
drop policy if exists "reps see their own prefs"    on public.scorecard_prefs;
drop policy if exists "reps add their own prefs"    on public.scorecard_prefs;
drop policy if exists "reps change their own prefs" on public.scorecard_prefs;
create policy "reps see their own prefs" on public.scorecard_prefs
  for select to authenticated using (rep_id = public.my_rep_id());
create policy "reps add their own prefs" on public.scorecard_prefs
  for insert to authenticated with check (rep_id = public.my_rep_id());
create policy "reps change their own prefs" on public.scorecard_prefs
  for update to authenticated using (rep_id = public.my_rep_id()) with check (rep_id = public.my_rep_id());
drop trigger if exists scorecard_prefs_touch on public.scorecard_prefs;
create trigger scorecard_prefs_touch before update on public.scorecard_prefs
  for each row execute function public.scorecard_touch();
revoke all on public.scorecard_prefs from anon, authenticated;
grant select, insert, update on public.scorecard_prefs to authenticated;

-- Days: only your own, for everyone (admins go through the functions below).
drop policy if exists "reps see their own days, admin all" on public.scorecard_days;
drop policy if exists "reps see their own days"            on public.scorecard_days;
create policy "reps see their own days" on public.scorecard_days
  for select to authenticated using (rep_id = public.my_rep_id());

-- Admins: every rep's days, reflections blanked unless that rep shares them.
-- Not an admin (or logged out): nothing. week_of limits it to one week (that Monday); null = all.
create or replace function public.scorecard_team_days(week_of date default null) returns table (
  rep_id smallint, day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text,
  reflections_shared boolean, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.commission,
         case when s.shared then d.win       end,
         case when s.shared then d.lost      end,
         case when s.shared then d.objection end,
         case when s.shared then d.followups end,
         case when s.shared then d.improve   end,
         s.shared, d.updated_at
  from public.scorecard_days d
  cross join lateral (select coalesce((select p.share_reflections from public.scorecard_prefs p where p.rep_id = d.rep_id), false) as shared) s
  where public.i_am_admin()
    and (scorecard_team_days.week_of is null or d.week = scorecard_team_days.week_of)
  order by d.day, d.rep_id
$$;

-- The numbers behind scorecard_tract_kpis: your own days, or every rep's for an admin. No reflections.
create or replace function public.scorecard_kpi_days() returns table (
  rep_id smallint, day date, tract text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer, sat integer, closed integer)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.tract, d.knocked, d.answered, d.connections, d.pitches, d.appts_set, d.sat, d.closed
  from public.scorecard_days d
  where d.tract is not null and (d.rep_id = public.my_rep_id() or public.i_am_admin())
$$;

create or replace view public.scorecard_tract_kpis with (security_invoker = true) as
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
                / nullif(sum(d.appts_set) filter (where d.sat         is not null and d.appts_set is not null), 0), 1) as sit_rate
  from public.scorecard_kpi_days() d
  join public.reps r on r.id = d.rep_id
  group by r.name, d.tract;

revoke all on public.scorecard_tract_kpis from anon, authenticated;
grant select on public.scorecard_tract_kpis to authenticated;
revoke all on function public.scorecard_team_days(date), public.scorecard_kpi_days() from public, anon, authenticated;
grant execute on function public.scorecard_team_days(date), public.scorecard_kpi_days() to authenticated;
