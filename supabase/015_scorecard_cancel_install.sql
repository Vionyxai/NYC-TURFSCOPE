-- 015: two more numbers on the setter scorecard: deals cancelled and deals installed.
-- Logged on the day the cancel or install happened (it may be weeks after the close).
-- Blank stays blank, same as every other scorecard number. Run once in the Supabase SQL
-- Editor after 014. Safe to run twice. Nothing is deleted.
-- Already applied on the live project on Dec 11, 2026 (the KPI scorecard uses these numbers), so on live
-- this changes nothing. It is here so a fresh project gets it too.
-- Keeps 013's privacy design: admins read the team through scorecard_team_days() (reflections
-- blanked unless shared) and per-tract numbers through scorecard_kpi_days(). This file only
-- adds the two numbers to those, to the per-tract view and to the Claude link.

alter table public.scorecard_days add column if not exists cancelled integer check (cancelled between 0 and 100000);
alter table public.scorecard_days add column if not exists installed integer check (installed between 0 and 100000);

-- Their columns change, so the view and the two functions are rebuilt (the view depends on one of them).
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
  reflections_shared boolean, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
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

create function public.scorecard_kpi_days() returns table (
  rep_id smallint, day date, tract text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer, sat integer, closed integer,
  cancelled integer, installed integer)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.tract, d.knocked, d.answered, d.connections, d.pitches, d.appts_set, d.sat, d.closed,
         d.cancelled, d.installed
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
         sum(d.installed)        as installed
  from public.scorecard_kpi_days() d
  join public.reps r on r.id = d.rep_id
  group by r.name, d.tract;

create function public.scorecard_shared(code text) returns table (
  day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  cancelled integer, installed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text)
language sql stable security definer set search_path = public as $$
  select d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
         d.win, d.lost, d.objection, d.followups, d.improve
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
