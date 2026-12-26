-- 017: three more numbers on the setter scorecard.
--   appt_cancelled   appointments set and then canceled before they sat
--   cancel_out       deals cancelled for reasons outside the setter's and closer's control
--                    (separate from cancelled, not counted in it)
--   commission_paid  setter commission actually paid, in dollars
-- Already applied on the live project on Dec 26, 2026 (Gio typed "apply to live"), so there is nothing to run there.
-- Run once in the Supabase SQL Editor after 016. Safe to run twice. Nothing is deleted, and no
-- number anyone already saved changes: old days get blanks. Blank stays blank, same as every
-- other scorecard number. The scorecard saves them like the rest (only the changed columns);
-- the existing grants and "own days only" rules on scorecard_days already cover new columns.
-- The admin team view and the Claude link return them too; reflections stay private (013).

alter table public.scorecard_days add column if not exists appt_cancelled  integer       check (appt_cancelled  between 0 and 100000);
alter table public.scorecard_days add column if not exists cancel_out      integer       check (cancel_out      between 0 and 100000);
alter table public.scorecard_days add column if not exists commission_paid numeric(10,2) check (commission_paid between 0 and 10000000);

-- What they return changes, so the two functions are rebuilt (same as 016, three columns added at the end).
drop function if exists public.scorecard_team_days(date);
drop function if exists public.scorecard_shared(text);

create function public.scorecard_team_days(week_of date default null) returns table (
  rep_id smallint, day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  cancelled integer, installed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text,
  reflections_shared boolean, updated_at timestamptz, pitches_connected integer,
  appt_cancelled integer, cancel_out integer, commission_paid numeric)
language sql stable security definer set search_path = public as $$
  select d.rep_id, d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
         case when s.shared then d.win       end,
         case when s.shared then d.lost      end,
         case when s.shared then d.objection end,
         case when s.shared then d.followups end,
         case when s.shared then d.improve   end,
         s.shared, d.updated_at, d.pitches_connected,
         d.appt_cancelled, d.cancel_out, d.commission_paid
  from public.scorecard_days d
  cross join lateral (select coalesce((select p.share_reflections from public.scorecard_prefs p where p.rep_id = d.rep_id), false) as shared) s
  where public.i_am_admin()
    and (scorecard_team_days.week_of is null or d.week = scorecard_team_days.week_of)
  order by d.day, d.rep_id
$$;

create function public.scorecard_shared(code text) returns table (
  day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  cancelled integer, installed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text,
  pitches_connected integer, appt_cancelled integer, cancel_out integer, commission_paid numeric)
language sql stable security definer set search_path = public as $$
  select d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.cancelled, d.installed, d.commission,
         d.win, d.lost, d.objection, d.followups, d.improve, d.pitches_connected,
         d.appt_cancelled, d.cancel_out, d.commission_paid
  from public.scorecard_shares s
  join public.reps r on r.id = s.rep_id and r.active
  join public.scorecard_days d on d.rep_id = s.rep_id
  where scorecard_shared.code ~ '^[0-9a-f]{64}$' and s.code = scorecard_shared.code
  order by d.day
$$;

revoke all on function public.scorecard_team_days(date), public.scorecard_shared(text) from public, anon, authenticated;
grant execute on function public.scorecard_team_days(date) to authenticated;
grant execute on function public.scorecard_shared(text) to anon, authenticated;
