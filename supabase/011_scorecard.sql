-- 011: the setter scorecard (slkpiscorecard.netlify.app) saves its daily numbers here.
-- Reps sign in to the scorecard with the same email and password as TurfScope.
-- Run once in the Supabase SQL Editor. Safe to run twice. Nothing is deleted.
--
-- How it's organized (plain version):
--   scorecard_days        one row per rep per work day (Mon-Sat): the 12 numbers, the turf
--                         they worked that day, and the 5 end-of-day reflection answers.
--   scorecard_tract_kpis  per rep, per tract: totals and knocking rates, for turf fit.
--                         Read-only. No reflections in it.
--   scorecard_shares      a rep's optional private read-only link for Claude ("Claude access"
--                         in the scorecard). Off by default; turning it off deletes the link.
--
-- Who can see what:
--   - Each rep sees and edits only their own days. Other reps can't see them.
--   - Gio (admin) can read everyone's days and per-tract numbers, but can't change them.
--   - Logged out, a stranger, or a rep marked inactive: nothing.
--
-- A blank number stays blank (null). Blank is not zero: the scorecard leaves a day out of a
-- rate when one of that rate's numbers is blank, and so does scorecard_tract_kpis.
-- Inconsistent numbers (for example more answers than doors) are allowed and flagged in the
-- scorecard, because the rep may still be typing; only impossible values are refused.
--
-- Scale: adding a rep is still one row in reps (README step 4). Nothing here lists names.

-- Reflections are longer than notes (1000 characters) but follow the same rule:
-- no phone numbers and no email addresses.
create or replace function public.clean_text(t text) returns boolean
language sql immutable set search_path = public as $$
  select t is null or (
    char_length(t) <= 1000
    and t !~ '[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{3}[^0-9A-Za-z]{0,3}[0-9]{4}'
    and t !~* '[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}'
  )
$$;

create table if not exists public.scorecard_days (
  id          bigint generated always as identity primary key,
  rep_id      smallint not null default public.my_rep_id() references public.reps (id),
  day         date not null check (day >= date '2024-01-01' and extract(isodow from day) between 1 and 6),
  week        date generated always as (day - (extract(isodow from day)::int - 1)) stored,  -- that week's Monday
  tract       text check (tract ~ '^[0-9]{11}$'),        -- the turf worked that day (null if not picked)
  zip         text check (zip ~ '^[0-9]{5}$'),
  knocked     integer check (knocked     between 0 and 100000),
  answered    integer check (answered    between 0 and 100000),
  connections integer check (connections between 0 and 100000),
  pitches     integer check (pitches     between 0 and 100000),
  appts_set   integer check (appts_set   between 0 and 100000),
  warm        integer check (warm        between 0 and 100000),
  warm_set    integer check (warm_set    between 0 and 100000),   -- part of appts_set, not added on top
  callbacks   integer check (callbacks   between 0 and 100000),
  cb_set      integer check (cb_set      between 0 and 100000),   -- part of appts_set, not added on top
  sat         integer check (sat         between 0 and 100000),
  closed      integer check (closed      between 0 and 100000),
  commission  numeric(10,2) check (commission between 0 and 10000000),
  win         text check (public.clean_text(win)),
  lost        text check (public.clean_text(lost)),
  objection   text check (public.clean_text(objection)),
  followups   text check (public.clean_text(followups)),
  improve     text check (public.clean_text(improve)),
  updated_at  timestamptz not null default now(),
  unique (rep_id, day)
);
create index if not exists scorecard_days_week  on public.scorecard_days (week, rep_id);
create index if not exists scorecard_days_tract on public.scorecard_days (tract) where tract is not null;

-- Saving a day again updates it (the scorecard uses upsert on rep + day); stamp the time.
create or replace function public.scorecard_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists scorecard_days_touch on public.scorecard_days;
create trigger scorecard_days_touch before update on public.scorecard_days
  for each row execute function public.scorecard_touch();

alter table public.scorecard_days enable row level security;
drop policy if exists "reps see their own days, admin all" on public.scorecard_days;
drop policy if exists "reps add their own days"           on public.scorecard_days;
drop policy if exists "reps change their own days"        on public.scorecard_days;
drop policy if exists "reps delete their own days"        on public.scorecard_days;
create policy "reps see their own days, admin all" on public.scorecard_days
  for select to authenticated using (rep_id = public.my_rep_id() or public.i_am_admin());
create policy "reps add their own days" on public.scorecard_days
  for insert to authenticated with check (rep_id = public.my_rep_id());
create policy "reps change their own days" on public.scorecard_days
  for update to authenticated using (rep_id = public.my_rep_id()) with check (rep_id = public.my_rep_id());
create policy "reps delete their own days" on public.scorecard_days
  for delete to authenticated using (rep_id = public.my_rep_id());

-- Per rep, per tract. security_invoker: a rep sees only their own rows here, Gio sees all.
-- Each rate counts only days where both of its numbers were entered (blank is not zero).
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
  from public.scorecard_days d
  join public.reps r on r.id = d.rep_id
  where d.tract is not null
  group by r.name, d.tract;

revoke all on public.scorecard_days, public.scorecard_tract_kpis from anon, authenticated;
grant select, insert, update, delete on public.scorecard_days to authenticated;
grant select on public.scorecard_tract_kpis to authenticated;

-- ---------- Claude access (optional, per rep) ----------
-- A rep can turn on a private link so Claude can read their own scorecard days.
-- The link holds a 64-character random code. Nobody can list codes; the only way in is
-- scorecard_shared(code), which returns that one rep's days and nothing else, read-only.
-- Turning it off deletes the code, so the old link stops working at once.
create table if not exists public.scorecard_shares (
  rep_id     smallint primary key references public.reps (id),
  code       text not null unique check (code ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
alter table public.scorecard_shares enable row level security;   -- no policies: only the functions below touch it
revoke all on public.scorecard_shares from anon, authenticated;

create or replace function public.scorecard_share_on() returns text
language plpgsql volatile security definer set search_path = public as $$
declare me smallint := public.my_rep_id(); c text;
begin
  if me is null then raise exception 'not on the team' using errcode = '42501'; end if;
  c := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.scorecard_shares (rep_id, code) values (me, c)
  on conflict (rep_id) do update set code = excluded.code, created_at = now();
  return c;
end $$;

create or replace function public.scorecard_share_code() returns text
language sql stable security definer set search_path = public as $$
  select code from public.scorecard_shares where rep_id = public.my_rep_id()
$$;

create or replace function public.scorecard_share_off() returns void
language sql volatile security definer set search_path = public as $$
  delete from public.scorecard_shares where rep_id = public.my_rep_id()
$$;

create or replace function public.scorecard_shared(code text) returns table (
  day date, week date, tract text, zip text,
  knocked integer, answered integer, connections integer, pitches integer, appts_set integer,
  warm integer, warm_set integer, callbacks integer, cb_set integer, sat integer, closed integer,
  commission numeric, win text, lost text, objection text, followups text, improve text)
language sql stable security definer set search_path = public as $$
  select d.day, d.week, d.tract, d.zip, d.knocked, d.answered, d.connections, d.pitches, d.appts_set,
         d.warm, d.warm_set, d.callbacks, d.cb_set, d.sat, d.closed, d.commission,
         d.win, d.lost, d.objection, d.followups, d.improve
  from public.scorecard_shares s
  join public.reps r on r.id = s.rep_id and r.active
  join public.scorecard_days d on d.rep_id = s.rep_id
  where scorecard_shared.code ~ '^[0-9a-f]{64}$' and s.code = scorecard_shared.code
  order by d.day
$$;

revoke all on function public.scorecard_share_on(), public.scorecard_share_code(), public.scorecard_share_off(), public.scorecard_shared(text) from public, anon, authenticated;
grant execute on function public.scorecard_share_on(), public.scorecard_share_code(), public.scorecard_share_off() to authenticated;
grant execute on function public.scorecard_shared(text) to anon, authenticated;
