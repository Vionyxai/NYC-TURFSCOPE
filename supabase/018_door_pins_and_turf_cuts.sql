-- 018: door pins and turf cutting.
-- Already applied on the live project on Dec 26, 2026 (Gio typed "apply to live").
-- Run once in the Supabase SQL Editor after 017. Safe to run twice. Nothing is deleted, and no
-- existing knock, note or number changes. The hub's tables and columns are not touched.
--
-- Door pins (plain version): a rep presses and holds on a house (or searches its address) and
-- marks it Not home, Not interested, Warm lead or Call back. Each mark is a row in knocks, the
-- same table the old walk lists used, so the door counts, the scoreboard and My fit keep
-- working. A pinned house has no tax-lot ID, so its house key (the bbl column) is its spot:
-- "P 40.71234 -73.81234". Marking it again adds a new row with the same key; the newest wins.
--
-- Turf cutting: a leader (TurfScope admin, or a GNS hub owner or manager) draws an area on the
-- map and cuts it for a rep. Everyone on the team sees it, with who it's for and who cut it.
-- Others get a warning there but can still knock. Removing a cut keeps it as history.

-- ---------- 1. Door pins: knocks get a spot ----------
alter table public.knocks add column if not exists lat double precision check (lat between 40 and 42);
alter table public.knocks add column if not exists lon double precision check (lon between -75 and -71);
alter table public.knocks drop constraint if exists knocks_lat_lon_together;
alter table public.knocks add constraint knocks_lat_lon_together check ((lat is null) = (lon is null));

-- Same view as 001, with the spot added at the end.
create or replace view public.latest_knocks with (security_invoker = true) as
  select distinct on (k.bbl)
         k.bbl, k.tract, k.address, k.status, k.followup, k.knocked_at, k.client_id, r.name as rep,
         k.lat, k.lon
  from public.knocks k
  join public.reps r on r.id = k.rep_id
  order by k.bbl, k.knocked_at desc, k.id desc;

-- ---------- 2. Who can cut turf ----------
-- TurfScope admins, and anyone the GNS hub made an owner or manager. The hub's hub_role column
-- is read through to_jsonb, so this works whether or not that column exists.
create or replace function public.can_cut_turf() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select r.is_admin or coalesce(to_jsonb(r) ->> 'hub_role', '') in ('owner', 'manager')
                   from public.reps r where r.id = public.my_rep_id()), false)
$$;

-- A drawn area: a list of 3 to 60 [lat, lon] corners inside the NYC / Long Island box.
create or replace function public.valid_turf_shape(s jsonb) returns boolean
language sql immutable set search_path = public as $$
  select case when s is null or jsonb_typeof(s) <> 'array' then false
              when jsonb_array_length(s) not between 3 and 60 then false
              else not exists (
       select 1 from jsonb_array_elements(s) p
       where case when jsonb_typeof(p) = 'array' and jsonb_array_length(p) = 2
                   and jsonb_typeof(p -> 0) = 'number' and jsonb_typeof(p -> 1) = 'number'
                  then (p ->> 0)::float8 not between 40 and 42 or (p ->> 1)::float8 not between -75 and -71
                  else true end) end
$$;

-- ---------- 3. Turf cuts ----------
create table if not exists public.turf_cuts (
  id         bigint generated always as identity primary key,
  client_id  uuid not null unique,                                 -- made on the phone
  rep_id     smallint not null references public.reps (id),        -- who it's cut for
  cut_by     smallint not null default public.my_rep_id() references public.reps (id),
  name       text check (name is null or (char_length(btrim(name)) between 1 and 40 and public.clean_note(name))),
  shape      jsonb not null check (public.valid_turf_shape(shape)),
  cut_at     timestamptz not null default now(),
  ended_at   timestamptz,                                          -- removed (kept as history)
  ended_by   smallint references public.reps (id)
);
create index if not exists turf_cuts_rep on public.turf_cuts (rep_id) where ended_at is null;

-- Once cut, only "remove" can change a row: it stamps when and by whom. Nothing else moves.
create or replace function public.turf_cut_fix() returns trigger
language plpgsql set search_path = public as $$
begin
  new.id := old.id; new.client_id := old.client_id; new.rep_id := old.rep_id; new.cut_by := old.cut_by;
  new.name := old.name; new.shape := old.shape; new.cut_at := old.cut_at;
  if old.ended_at is not null then
    new.ended_at := old.ended_at; new.ended_by := old.ended_by;      -- removed stays removed
  elsif new.ended_at is not null then
    new.ended_at := now(); new.ended_by := public.my_rep_id();
  else
    new.ended_by := null;
  end if;
  return new;
end $$;
drop trigger if exists turf_cut_fix on public.turf_cuts;
create trigger turf_cut_fix before update on public.turf_cuts
  for each row execute function public.turf_cut_fix();

alter table public.turf_cuts enable row level security;
drop policy if exists "team can see turf cuts" on public.turf_cuts;
drop policy if exists "leaders cut turf as themselves" on public.turf_cuts;
drop policy if exists "leaders remove turf cuts" on public.turf_cuts;
create policy "team can see turf cuts" on public.turf_cuts
  for select to authenticated using (public.my_rep_id() is not null);
create policy "leaders cut turf as themselves" on public.turf_cuts
  for insert to authenticated with check (
    public.can_cut_turf() and cut_by = public.my_rep_id() and ended_at is null and ended_by is null
    and exists (select 1 from public.reps r where r.id = rep_id and r.active));
create policy "leaders remove turf cuts" on public.turf_cuts
  for update to authenticated using (public.can_cut_turf()) with check (public.can_cut_turf());

create or replace view public.team_turf_cuts with (security_invoker = true) as
  select c.client_id, r.name as rep, b.name as cut_by, c.name, c.shape, c.cut_at, c.ended_at, e.name as ended_by
  from public.turf_cuts c
  join public.reps r on r.id = c.rep_id
  join public.reps b on b.id = c.cut_by
  left join public.reps e on e.id = c.ended_by;

-- ---------- 4. Permissions ----------
revoke all on public.turf_cuts, public.team_turf_cuts, public.latest_knocks from anon, authenticated;
grant select, insert, update on public.turf_cuts to authenticated;   -- no delete: cuts are history
grant select on public.team_turf_cuts, public.latest_knocks to authenticated;
revoke all on function public.can_cut_turf() from public, anon;
grant execute on function public.can_cut_turf() to authenticated;
revoke all on function public.turf_cut_fix() from public, anon, authenticated;   -- trigger only
