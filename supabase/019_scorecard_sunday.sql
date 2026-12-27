-- 019: Sunday on the scorecard (asked for by the reps, through the KPI scorecard).
-- Already applied on the live project on Dec 27, 2026 (Gio typed "apply to live"), so there is nothing to run there.
-- Run once in the Supabase SQL Editor after 018. Safe to run twice. Nothing is deleted and no
-- number anyone already saved changes. The hub's tables are not touched.
--
-- What changes (plain version):
--   scorecard_days        a day can now be a Sunday (it was Monday to Saturday only, 011).
--   scorecard_add_up      no longer skips Sundays (016), so Sunday clicker taps count.
--                         Sunday taps already stored are added up once, below.
--   scorecard_has_sunday  a yes-function the scorecard checks to show its Sunday tab.
-- The admin view, the Claude link and the TurfScope tract numbers have no weekday filter, so
-- Sunday rows show there with nothing else to change. A Sunday's week (the week column) is the
-- Monday six days before it: weeks run Monday to Sunday.

-- ---------- 1. Sundays allowed ----------
alter table public.scorecard_days drop constraint if exists scorecard_days_day_check;
alter table public.scorecard_days add constraint scorecard_days_day_check check (day >= date '2024-01-01');

-- ---------- 2. The add-up counts Sundays ----------
-- Same as 016, without the Sunday skip.
create or replace function public.scorecard_add_up(p_rep smallint, p_day date) returns void
language plpgsql volatile security definer set search_path = public as $$
declare c record;
begin
  if p_day < date '2024-01-01' then return; end if;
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
revoke all on function public.scorecard_add_up(smallint, date) from public, anon, authenticated;

-- ---------- 3. Sunday taps already stored now count ----------
do $$
declare r record;
begin
  for r in select distinct rep_id, day from public.scorecard_taps where extract(isodow from day) = 7 order by day, rep_id loop
    perform public.scorecard_add_up(r.rep_id, r.day);
  end loop;
end $$;

-- ---------- 4. The scorecard's Sunday switch ----------
create or replace function public.scorecard_has_sunday() returns boolean
language sql stable set search_path = public as $$ select true $$;
revoke all on function public.scorecard_has_sunday() from public, anon;
grant execute on function public.scorecard_has_sunday() to authenticated;
