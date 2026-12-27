-- Checks every security rule in 001_team_tracking.sql. Test-only: run by scripts/test-sql.sh
-- against a throwaway local Postgres, never against the real Supabase project.
\set ON_ERROR_STOP 1
\o /dev/null

create function pg_temp.as_user(email text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('email', email)::text, false);
  execute 'set role authenticated';
end $$;

create function pg_temp.fails(q text, why text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then return; end;
  raise exception 'SHOULD HAVE FAILED: %', why;
end $$;

update reps set email = 'ash@x.com' where name = 'Ash';
update reps set email = 'matt@x.com'  where name = 'Matt';
update reps set email = 'gio@x.com'   where name = 'Gio';

do $$ begin
  assert (select count(*) from reps) = 6, 'three seeded + Kai + Ash + Christian';
  assert (select string_agg(name, ',' order by id) from reps where active) = 'Matt,Gio,Kai,Ash,Christian', 'active reps after 004, 009 and 014';
  assert (select not active from reps where name = 'Cody'), 'Cody deactivated, row kept for history';
  assert (select string_agg(name, ',' order by id) from reps where is_admin and active) = 'Matt,Gio,Kai,Ash', 'the four owners are admins after 012 (Christian is not)';
end $$;
-- The tests below check the rules for a plain rep vs an admin, so put Gio back as the only admin for them.
update reps set is_admin = (name = 'Gio');

-- Logged out: nothing
set role anon;
select pg_temp.fails('select 1 from knocks', 'anon read knocks');
select pg_temp.fails('select 1 from latest_knocks', 'anon read latest_knocks');
select pg_temp.fails('select 1 from team_notes', 'anon read notes');
select pg_temp.fails('select 1 from turf_status', 'anon read turf');
reset role;

-- Logged in but not on the team: nothing
select pg_temp.as_user('stranger@x.com');
do $$ begin assert (select count(*) from reps) = 0, 'stranger sees no reps'; end $$;
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'4012345678','36081019400','booked')$q$, 'stranger knock');
reset role;

-- Matt knocks (email case doesn't matter)
select pg_temp.as_user('MATT@x.com');
insert into knocks (client_id,bbl,tract,status,knocked_at) values ('11111111-1111-1111-1111-111111111111','4012345678','36081019400','no_answer', now() - interval '2 hours');
insert into knocks (client_id,bbl,tract,status,followup) values ('22222222-2222-2222-2222-222222222222','4012345678','36081019400','come_back','after_5pm');
insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'4012345679','36081019400','booked');
insert into knocks (client_id,bbl,tract,status) values ('22222222-2222-2222-2222-222222222222','4012345678','36081019400','come_back') on conflict (client_id) do nothing;
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status,rep_id) values (gen_random_uuid(),'4012345680','36081019400','booked',(select id from reps where name = 'Gio'))$q$, 'knock as someone else');
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'4012345680','36081019400','maybe')$q$, 'bad status');
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status,followup) values (gen_random_uuid(),'4012345680','36081019400','come_back','call me at 555')$q$, 'free-text followup');
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'12','36081019400','booked')$q$, 'bad bbl');
select pg_temp.fails($q$insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'4012345678''; drop table knocks;--','36081019400','booked')$q$, 'junk lot id');
-- Long Island parcel IDs (002_long_island_ids.sql)
insert into knocks (client_id,bbl,tract,address,status) values (gen_random_uuid(),'472089 0100-012.000-0001-005.000','36103158506','57 SUNSET AV','booked');
insert into notes (client_id,tract,bbl,body) values (gen_random_uuid(),'36103158506','472089 0100-012.000-0001-005.000','Oil tank in the back yard');
delete from knocks where tract = '36103158506';
delete from notes where tract = '36103158506';
select pg_temp.fails($q$update knocks set status='booked'$q$, 'update');
select pg_temp.fails('truncate knocks', 'truncate');
select pg_temp.fails($q$update reps set is_admin = true where name = 'Matt'$q$, 'self-promote');
select pg_temp.fails($q$insert into reps (name) values ('Hacker')$q$, 'add rep');
do $$ begin
  assert (select count(*) from knocks) = 3, 'retry did not double-save';
  assert (select status from latest_knocks where bbl = '4012345678') = 'come_back', 'newest tap wins';
  assert (select rep from latest_knocks where bbl = '4012345678') = 'Matt', 'rep name on knock';
  assert (select knocked from tract_progress where tract = '36081019400') = 2, 'progress counts houses';
  assert (select booked from tract_progress where tract = '36081019400') = 1, 'progress counts booked';
end $$;
reset role;

-- Ash sees the team's knocks but can't undo Matt's
select pg_temp.as_user('ash@x.com');
delete from knocks where client_id = '22222222-2222-2222-2222-222222222222';
insert into knocks (client_id,bbl,tract,status) values (gen_random_uuid(),'4012345678','36081019400','not_interested');
do $$ begin
  assert (select count(*) from knocks where client_id = '22222222-2222-2222-2222-222222222222') = 1, 'Ash cannot delete Matt''s knock';
  assert (select rep from latest_knocks where bbl = '4012345678') = 'Ash', 'Ash''s newer tap wins';
end $$;
reset role;

-- Kai has no login email yet: locked out
select pg_temp.as_user('kai@x.com');
do $$ begin assert (select count(*) from knocks) = 0, 'Kai locked out until email set'; end $$;
reset role;

-- Cody left (inactive): his old login sees nothing and can't post, even with his email still on file
update reps set email = 'cody@x.com' where name = 'Cody';
select pg_temp.as_user('cody@x.com');
do $$ begin assert (select count(*) from knocks) = 0, 'Cody (inactive) sees nothing'; end $$;
select pg_temp.fails($q$insert into knocks (client_id, tract, bbl, status) values (gen_random_uuid(), '36081000100', '4099999999', 'no_answer')$q$, 'inactive Cody posts a knock');
reset role;

-- Matt undoes his own
select pg_temp.as_user('matt@x.com');
delete from knocks where client_id = '22222222-2222-2222-2222-222222222222';
do $$ begin assert (select count(*) from knocks where client_id = '22222222-2222-2222-2222-222222222222') = 0, 'Matt undid his knock'; end $$;
reset role;

-- Gio (admin) can remove anyone's; scoreboard works
select pg_temp.as_user('gio@x.com');
delete from knocks where rep_id = (select id from reps where name = 'Ash');
do $$ begin
  assert (select count(*) from knocks where rep_id = (select id from reps where name = 'Ash')) = 0, 'admin removed Ash''s knock';
  assert (select booked from rep_stats where rep = 'Matt') = 1, 'rep_stats booked';
  assert (select count(*) from rep_stats) = 5, 'rep_stats lists the active team';
end $$;
reset role;

-- ---------- Turf: who picked which tract; anyone can change any area's status ----------
select pg_temp.as_user('matt@x.com');
insert into turf_log (client_id,tract,status,set_at) values ('33333333-3333-3333-3333-333333333333','36081019400','claimed', now() - interval '1 hour');
select pg_temp.fails($q$insert into turf_log (client_id,tract,status,rep_id) values (gen_random_uuid(),'36081019400','claimed',(select id from reps where name='Gio'))$q$, 'claim as someone else');
select pg_temp.fails($q$insert into turf_log (client_id,tract,status) values (gen_random_uuid(),'36081019400','mine')$q$, 'bad turf status');
select pg_temp.fails($q$update turf_log set status='open'$q$, 'edit turf history');
do $$ begin
  assert (select rep from turf_status where tract = '36081019400') = 'Matt', 'Matt claimed it';
  assert (select turf_claimed from rep_stats where rep = 'Matt') = 1, 'rep_stats turf_claimed';
end $$;
reset role;
select pg_temp.as_user('ash@x.com');
insert into turf_log (client_id,tract,status) values (gen_random_uuid(),'36081019400','finished');   -- Ash can change Matt's area
delete from turf_log where client_id = '33333333-3333-3333-3333-333333333333';                       -- but can't erase Matt's claim
do $$ begin
  assert (select status from turf_status where tract = '36081019400') = 'finished', 'any rep can change area status';
  assert (select rep from turf_status where tract = '36081019400') = 'Ash', 'change credited to Ash';
  assert (select count(*) from turf_log where client_id = '33333333-3333-3333-3333-333333333333') = 1, 'Ash cannot erase Matt''s claim';
end $$;
reset role;

-- ---------- Notes and pins: team-visible, no contact details ----------
select pg_temp.as_user('matt@x.com');
insert into notes (client_id,tract,bbl,address,body) values ('44444444-4444-4444-4444-444444444444','36081019400','4012345678','138-04 109 AVENUE','Big dog, use side gate');
insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400','Block party Saturday, skip until Monday');
insert into notes (client_id,lat,lon,body) values (gen_random_uuid(),40.6870,-73.8071,'No soliciting sign at the corner');
select pg_temp.fails($q$insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400','call her at 718-555-1234')$q$, 'phone number in note');
select pg_temp.fails($q$insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400','call (718) 555 1234')$q$, 'phone number with parens');
select pg_temp.fails($q$insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400','email jo@gmail.com')$q$, 'email in note');
select pg_temp.fails($q$insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400',repeat('x',281))$q$, 'note too long');
select pg_temp.fails($q$insert into notes (client_id,tract,body) values (gen_random_uuid(),'36081019400','   ')$q$, 'blank note');
select pg_temp.fails($q$insert into notes (client_id,body) values (gen_random_uuid(),'floating note')$q$, 'note attached to nothing');
select pg_temp.fails($q$insert into notes (client_id,lat,body) values (gen_random_uuid(),40.7,'half a pin')$q$, 'pin missing lon');
select pg_temp.fails($q$insert into notes (client_id,tract,body,rep_id) values (gen_random_uuid(),'36081019400','hi',(select id from reps where name='Gio'))$q$, 'note as someone else');
reset role;
select pg_temp.as_user('ash@x.com');
delete from notes where client_id = '44444444-4444-4444-4444-444444444444';
do $$ begin
  assert (select count(*) from team_notes) = 3, 'team sees all notes';
  assert (select rep from team_notes where bbl = '4012345678') = 'Matt', 'note shows who wrote it';
  assert (select count(*) from team_notes where lat is not null) = 1, 'pins visible';
  assert (select count(*) from notes where client_id = '44444444-4444-4444-4444-444444444444') = 1, 'Ash cannot delete Matt''s note';
end $$;
reset role;
select pg_temp.as_user('gio@x.com');
delete from notes where client_id = '44444444-4444-4444-4444-444444444444';
do $$ begin assert (select count(*) from notes where client_id = '44444444-4444-4444-4444-444444444444') = 0, 'admin removed Matt''s note'; end $$;
reset role;

-- ---------- Saved turfs (003) ----------
select pg_temp.as_user('matt@x.com');
insert into saved_turfs (client_id,tract,plan_date) values (gen_random_uuid(),'36081019400', current_date + 1);
insert into saved_turfs (client_id,tract) values (gen_random_uuid(),'36103158506');
-- saving again updates the date instead of duplicating
insert into saved_turfs (client_id,tract,plan_date) values (gen_random_uuid(),'36103158506', current_date + 7)
  on conflict (rep_id, tract) do update set plan_date = excluded.plan_date, client_id = excluded.client_id, saved_at = now();
select pg_temp.fails($q$insert into saved_turfs (client_id,tract,rep_id) values (gen_random_uuid(),'36081019400',(select id from reps where name='Gio'))$q$, 'save as someone else');
do $$ begin
  assert (select count(*) from team_saved_turfs where rep = 'Matt') = 2, 'Matt has two saved';
  assert (select plan_date from team_saved_turfs where tract = '36103158506') = current_date + 7, 'plan date updated';
  -- 019400 has team activity from the tests above (Matt's claim/Ash's finish, notes), 158506 has none
  assert (select count(*) from tract_activity where tract = '36081019400') = 1, 'activity for a worked tract';
  assert (select count(*) from tract_activity where tract = '36103158506') = 0, 'no activity for an untouched tract';
end $$;
reset role;
select pg_temp.as_user('ash@x.com');
update saved_turfs set plan_date = null;          -- can't touch Matt's (RLS: 0 rows)
delete from saved_turfs;                           -- can't remove Matt's
do $$ begin
  assert (select count(*) from team_saved_turfs where rep = 'Matt') = 2, 'Ash sees but cannot change Matt''s saved turfs';
  assert (select plan_date from team_saved_turfs where tract = '36103158506') is not null, 'Matt''s date untouched';
end $$;
reset role;
select pg_temp.as_user('matt@x.com');
delete from saved_turfs where tract = '36081019400';
do $$ begin assert (select count(*) from team_saved_turfs where rep = 'Matt') = 1, 'Matt removed his own'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from team_saved_turfs', 'anon read saved');
select pg_temp.fails('select 1 from tract_activity', 'anon read activity');
reset role;

-- Area tags: the team sees them with names; add only as yourself; remove own (admin any); no phone/email; short
select pg_temp.as_user('ash@x.com');
insert into area_tags (client_id, tract, label) values ('a1a1a1a1-0000-0000-0000-000000000001', '36047101200', 'Good weekend turf');
select pg_temp.fails($q$insert into area_tags (client_id, tract, label, rep_id) values (gen_random_uuid(), '36047101200', 'as Matt', (select id from reps where name = 'Matt'))$q$, 'tag as someone else');
select pg_temp.fails($q$insert into area_tags (client_id, tract, label) values (gen_random_uuid(), '36047101200', 'call 718-555-1234')$q$, 'phone in tag');
select pg_temp.fails($q$insert into area_tags (client_id, tract, label) values (gen_random_uuid(), '36047101200', repeat('x', 41))$q$, 'tag over 40 chars');
reset role;
select pg_temp.as_user('matt@x.com');
insert into area_tags (client_id, tract, label) values ('a1a1a1a1-0000-0000-0000-000000000002', '36047101200', 'Bring a Creole speaker');
delete from area_tags where client_id = 'a1a1a1a1-0000-0000-0000-000000000001';   -- not his: RLS removes 0 rows
do $$ begin
  assert (select string_agg(rep || ':' || label, ',' order by tagged_at, label) from team_tags where tract = '36047101200') like '%Ash:Good weekend turf%', 'Matt sees Ash''s tag with his name';
  assert (select count(*) from team_tags where tract = '36047101200') = 2, 'Matt could not remove Ash''s tag';
end $$;
reset role;
select pg_temp.as_user('gio@x.com');
delete from area_tags where client_id = 'a1a1a1a1-0000-0000-0000-000000000001';   -- admin may
do $$ begin assert (select count(*) from team_tags) = 1, 'admin removed a tag'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from team_tags', 'anon read tags');
reset role;

-- Appointments: team sees them with names; book only as yourself; remove own (admin any); no phone/email; LI parcel IDs ok
select pg_temp.as_user('matt@x.com');
insert into appointments (client_id, tract, bbl, address, lat, lon, appt_at, note)
  values ('b2b2b2b2-0000-0000-0000-000000000001', '36081019400', '4012345678', '138-04 109 AVENUE', 40.6871, -73.8072, now() + interval '2 days', 'Wants a quote for 3 heads');
insert into appointments (client_id, tract, bbl, address, lat, lon)
  values ('b2b2b2b2-0000-0000-0000-000000000002', '36103158506', '472089 0100-012.000-0001-005.000', '57 SUNSET AV', 40.6884, -73.4251);
select pg_temp.fails($q$insert into appointments (client_id, lat, lon, rep_id) values (gen_random_uuid(), 40.7, -73.8, (select id from reps where name = 'Ash'))$q$, 'appointment as someone else');
select pg_temp.fails($q$insert into appointments (client_id, lat, lon, note) values (gen_random_uuid(), 40.7, -73.8, 'call her 516 555 1234')$q$, 'phone in appointment note');
select pg_temp.fails($q$insert into appointments (client_id, lat, lon) values (gen_random_uuid(), 10, 10)$q$, 'appointment far outside NY');
reset role;
select pg_temp.as_user('ash@x.com');
delete from appointments;                                                    -- not his: RLS removes 0 rows
do $$ begin
  assert (select count(*) from team_appointments where rep = 'Matt') = 2, 'Ash sees Matt''s appointments and cannot remove them';
  assert (select note from team_appointments where bbl = '4012345678') = 'Wants a quote for 3 heads', 'note visible to the team';
end $$;
reset role;
-- Appointment outcomes: anyone on the team can update any appointment (stamped with them); newest wins;
-- delayed carries a new time; undo own (admin any); history kept; no phone/email in update notes
select pg_temp.as_user('ash@x.com');
insert into appointment_updates (client_id, appt, status, set_at) values ('c3c3c3c3-0000-0000-0000-000000000001', 'b2b2b2b2-0000-0000-0000-000000000001', 'sat', now() - interval '2 minutes');
reset role;
select pg_temp.as_user('matt@x.com');
insert into appointment_updates (client_id, appt, status, appt_at, note, set_at) values ('c3c3c3c3-0000-0000-0000-000000000002', 'b2b2b2b2-0000-0000-0000-000000000001', 'delayed', now() + interval '9 days', 'Wife wants to be there', now() - interval '1 minute');
select pg_temp.fails($q$insert into appointment_updates (client_id, appt, status) values (gen_random_uuid(), 'b2b2b2b2-0000-0000-0000-000000000001', 'maybe')$q$, 'unknown appointment status');
select pg_temp.fails($q$insert into appointment_updates (client_id, appt, status, note) values (gen_random_uuid(), 'b2b2b2b2-0000-0000-0000-000000000001', 'sat', 'text me 917 555 0000')$q$, 'phone in update note');
select pg_temp.fails($q$insert into appointment_updates (client_id, appt, status, rep_id) values (gen_random_uuid(), 'b2b2b2b2-0000-0000-0000-000000000001', 'closed', (select id from reps where name = 'Ash'))$q$, 'update as someone else');
delete from appointment_updates where client_id = 'c3c3c3c3-0000-0000-0000-000000000001';   -- Ash's: RLS removes 0 rows
do $$ begin
  assert (select status from team_appointments where client_id = 'b2b2b2b2-0000-0000-0000-000000000001') = 'delayed', 'newest change wins';
  assert (select status_rep from team_appointments where client_id = 'b2b2b2b2-0000-0000-0000-000000000001') = 'Matt', 'stamped with the rep';
  assert (select when_at > now() + interval '8 days' from team_appointments where client_id = 'b2b2b2b2-0000-0000-0000-000000000001'), 'delay moves the time';
  assert (select count(*) from appointment_history where appt = 'b2b2b2b2-0000-0000-0000-000000000001') = 2, 'history kept, Matt could not remove Ash''s update';
end $$;
delete from appointment_updates where client_id = 'c3c3c3c3-0000-0000-0000-000000000002';   -- undo own
do $$ begin assert (select status from team_appointments where client_id = 'b2b2b2b2-0000-0000-0000-000000000001') = 'sat', 'undo falls back to the previous status'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from appointment_history', 'anon read appointment history');
reset role;

select pg_temp.as_user('gio@x.com');
delete from appointments where client_id = 'b2b2b2b2-0000-0000-0000-000000000002';   -- admin may
do $$ begin assert (select count(*) from team_appointments) = 1, 'admin removed an appointment'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from team_appointments', 'anon read appointments');
reset role;

-- Results per rep per tract (008): doors count each house once, appointments with how far they got
select pg_temp.as_user('ash@x.com');
insert into knocks (client_id, bbl, tract, status) values
  (gen_random_uuid(), '3012340001', '36047101200', 'no_answer'),
  (gen_random_uuid(), '3012340001', '36047101200', 'interested'),
  (gen_random_uuid(), '3012340002', '36047101200', 'booked');
insert into appointments (client_id, tract, bbl, lat, lon) values ('d4d4d4d4-0000-0000-0000-000000000001', '36047101200', '3012340002', 40.65, -73.94);
insert into appointment_updates (client_id, appt, status) values (gen_random_uuid(), 'd4d4d4d4-0000-0000-0000-000000000001', 'closed');
do $$ begin
  assert (select doors from rep_tract_results where rep = 'Ash' and tract = '36047101200') = 2, 'doors = houses, not knocks';
  assert (select (appts, sat, closed, installed) = (1::bigint, 1::bigint, 1::bigint, 0::bigint) from rep_tract_results where rep = 'Ash' and tract = '36047101200'), 'closed counts as sat too';
  assert (select last_knock_at is not null from rep_tract_results where rep = 'Ash' and tract = '36047101200'), 'last knock time for the toes warning';
end $$;
-- 010: "Sat, didn't sign" and "Credit fail" are accepted and count as sits, not closes
insert into appointments (client_id, tract, lat, lon) values ('d4d4d4d4-0000-0000-0000-000000000002', '36047101200', 40.65, -73.94), ('d4d4d4d4-0000-0000-0000-000000000003', '36047101200', 40.65, -73.94);
insert into appointment_updates (client_id, appt, status) values (gen_random_uuid(), 'd4d4d4d4-0000-0000-0000-000000000002', 'sat_no_sign'), (gen_random_uuid(), 'd4d4d4d4-0000-0000-0000-000000000003', 'credit_fail');
do $$ begin
  assert (select (appts, sat, closed) = (3::bigint, 3::bigint, 1::bigint) from rep_tract_results where rep = 'Ash' and tract = '36047101200'), 'didn''t sign + credit fail count as sits, not closes';
  assert (select status from team_appointments where client_id = 'd4d4d4d4-0000-0000-0000-000000000003') = 'credit_fail', 'credit fail shows as the latest outcome';
end $$;
reset role;
select pg_temp.as_user('matt@x.com');
do $$ begin assert (select count(*) from rep_tract_results where rep = 'Ash') >= 1, 'the team sees each other''s results'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from rep_tract_results', 'anon read rep results');
reset role;

-- 011: scorecard days are private to each rep; Gio reads all, changes none
select pg_temp.as_user('matt@x.com');
insert into scorecard_days (day, tract, zip, knocked, answered, connections, appts_set, sat, win)
  values ('2026-12-07', '36081019400', '11373', 100, 40, 20, 4, 3, 'Booked two on the corner');
insert into scorecard_days (day, knocked, answered) values ('2026-12-08', 50, null);   -- blank stays blank
insert into scorecard_days (day, tract, knocked, answered, appts_set, sat) values ('2026-12-08', '36081019400', 60, 30, 2, null)
  on conflict (rep_id, day) do update set tract = excluded.tract, knocked = excluded.knocked, answered = excluded.answered,
    appts_set = excluded.appts_set, sat = excluded.sat;                                        -- saving again updates the day
do $$ begin
  assert (select count(*) from scorecard_days) = 2, 'one row per rep per day';
  assert (select week from scorecard_days where day = '2026-12-08') = '2026-12-07', 'week is that Monday';
  assert (select answered from scorecard_days where day = '2026-12-08') = 30, 'upsert changed the day';
  assert (select sat is null from scorecard_days where day = '2026-12-08'), 'blank is not turned into zero';
  assert (select (days, knocked, door_answer_rate, appts_per_100_doors, sit_rate) = (2::bigint, 160::bigint, 43.8, 3.75, 75.0)
          from scorecard_tract_kpis where tract = '36081019400'), 'tract rates skip days with a blank number';
end $$;
-- 015: deals cancelled and installed save, blank stays blank, negatives refused
insert into scorecard_days (day, cancelled, installed) values ('2026-12-11', 1, null);
do $$ begin
  assert (select (cancelled, installed is null) = (1, true) from scorecard_days where day = '2026-12-11'), 'cancelled saved, blank installed stays blank';
end $$;
delete from scorecard_days where day = '2026-12-11';
update scorecard_days set cancelled = 2 where day = '2026-12-07';
select pg_temp.fails($q$insert into scorecard_days (day, installed) values ('2026-12-11', -1)$q$, 'negative installs');
-- 017: appointments canceled before they sat, cancel-outs and commission paid save like any number
insert into scorecard_days (day, appt_cancelled, commission_paid) values ('2026-12-07', 1, 75.50)
  on conflict (rep_id, day) do update set appt_cancelled = excluded.appt_cancelled, commission_paid = excluded.commission_paid;
do $$ begin
  assert (select (knocked, cancelled, appt_cancelled, commission_paid, cancel_out is null) = (100, 2, 1, 75.50, true)
          from scorecard_days where day = '2026-12-07'), '017: saving only the new numbers leaves the rest of the day alone; blank stays blank';
end $$;
select pg_temp.fails($q$insert into scorecard_days (day, appt_cancelled) values ('2026-12-11', -1)$q$, 'negative appointments canceled');
select pg_temp.fails($q$insert into scorecard_days (day, cancel_out) values ('2026-12-11', -1)$q$, 'negative cancel-outs');
select pg_temp.fails($q$insert into scorecard_days (day, commission_paid) values ('2026-12-11', -5)$q$, 'negative commission paid');
select pg_temp.fails($q$insert into scorecard_days (day, knocked) values ('2023-12-31', 5)$q$, 'a day before 2024');
select pg_temp.fails($q$insert into scorecard_days (day, knocked) values ('2026-12-09', -1)$q$, 'negative count');
select pg_temp.fails($q$insert into scorecard_days (day, tract) values ('2026-12-09', '123')$q$, 'bad tract');
select pg_temp.fails($q$insert into scorecard_days (day, zip) values ('2026-12-09', '1137')$q$, 'bad zip');
select pg_temp.fails($q$insert into scorecard_days (day, objection) values ('2026-12-09', 'call him 718 555 1234')$q$, 'phone number in a reflection');
select pg_temp.fails($q$insert into scorecard_days (day, improve) values ('2026-12-09', 'a@b.com')$q$, 'email in a reflection');
select pg_temp.fails($q$insert into scorecard_days (day, knocked, rep_id) values ('2026-12-09', 5, (select id from reps where name = 'Gio'))$q$, 'day as someone else');
reset role;
select pg_temp.as_user('ash@x.com');
insert into scorecard_days (day, knocked) values ('2026-12-07', 80);
do $$ begin
  assert (select count(*) from scorecard_days) = 1, 'Ash sees only their own days';
  assert (select count(*) from scorecard_tract_kpis) = 0, 'Ash sees no one else''s tract numbers';
  assert (select count(*) from scorecard_team_days()) = 0, 'a plain rep gets nothing from the team view';
end $$;
update scorecard_days set knocked = 0 where rep_id = (select id from reps where name = 'Matt');
update scorecard_days set cancel_out = 9, commission_paid = 0 where rep_id = (select id from reps where name = 'Matt');
delete from scorecard_days where rep_id = (select id from reps where name = 'Matt');
select pg_temp.fails($q$update scorecard_days set rep_id = (select id from reps where name = 'Matt')$q$, 'hand a day to someone else');
reset role;
select pg_temp.as_user('gio@x.com');
do $$ begin
  assert (select count(*) from scorecard_days) = 0, 'admins can''t read other reps'' days directly (013)';
  assert (select count(*) from scorecard_team_days()) = 3, 'admin reads every rep''s days through the team view';
  assert (select count(*) from scorecard_team_days('2026-12-07')) = 3, 'one week at a time';
  assert (select knocked from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')) = 100, 'other reps could not change Matt''s day';
  assert (select win is null and not reflections_shared from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')), 'reflections are private by default';
  assert (select count(*) from scorecard_tract_kpis where rep = 'Matt') = 1, 'admin sees per-tract numbers';
  assert (select cancelled from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')) = 2, '015: admin sees deals cancelled';
  assert (select cancelled from scorecard_tract_kpis where rep = 'Matt') = 2, '015: per-tract deals cancelled, admin sees every rep';
  assert (select (appt_cancelled, commission_paid, cancel_out is null, win is null) = (1, 75.50, true, true) from scorecard_team_days()
          where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')), '017: admin sees the new numbers, Ash could not change them, reflections still private';
end $$;
update scorecard_days set knocked = 1;
delete from scorecard_days;
do $$ begin assert (select sum(knocked) from scorecard_team_days()) = 240, 'admin can read but not change or delete'; end $$;
select pg_temp.fails($q$insert into scorecard_prefs (rep_id, share_reflections) values ((select id from reps where name = 'Matt'), true)$q$, 'share someone else''s reflections');
reset role;
-- 013: Matt shares his reflections; admins see them, and only while it's on
select pg_temp.as_user('matt@x.com');
insert into scorecard_prefs (share_reflections) values (true) on conflict (rep_id) do update set share_reflections = excluded.share_reflections;
reset role;
select pg_temp.as_user('gio@x.com');
do $$ begin
  assert (select win from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')) = 'Booked two on the corner', 'shared: admins can read them';
  assert (select count(*) from scorecard_prefs) = 0, 'admins can''t read other reps'' switches directly';
end $$;
reset role;
select pg_temp.as_user('matt@x.com');
update scorecard_prefs set share_reflections = false;
reset role;
select pg_temp.as_user('gio@x.com');
do $$ begin assert (select win is null from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')), 'turned off: private again'; end $$;
reset role;
set role anon;
select pg_temp.fails('select 1 from scorecard_days', 'anon read scorecard');
select pg_temp.fails('select 1 from scorecard_tract_kpis', 'anon read scorecard kpis');
select pg_temp.fails('select * from scorecard_team_days()', 'anon read the team view');
select pg_temp.fails('select * from scorecard_prefs', 'anon read switches');
reset role;

-- 011: Claude access link: one rep's days, read-only, gone when turned off
select pg_temp.as_user('matt@x.com');
select set_config('test.code', scorecard_share_on(), false);
do $$ begin
  assert scorecard_share_code() = current_setting('test.code'), 'the rep can read back their own link';
  assert length(current_setting('test.code')) = 64, 'long random code';
end $$;
select pg_temp.fails('select * from scorecard_shares', 'reps can''t list share codes');
reset role;
select pg_temp.as_user('ash@x.com');
do $$ begin assert scorecard_share_code() is null, 'Ash has no link and can''t see Matt''s'; end $$;
reset role;
set role anon;
do $$ begin
  assert (select count(*) from scorecard_shared(current_setting('test.code'))) = 2, 'the link reads Matt''s two days without signing in';
  assert (select (appt_cancelled, commission_paid) = (1, 75.50) from scorecard_shared(current_setting('test.code')) where day = '2026-12-07'), '017: the Claude link has the new numbers';
  assert (select count(*) from scorecard_shared('0000000000000000000000000000000000000000000000000000000000000000')) = 0, 'a wrong code reads nothing';
  assert (select count(*) from scorecard_shared('%')) = 0, 'a wildcard reads nothing';
end $$;
select pg_temp.fails('select * from scorecard_shares', 'anon list share codes');
select pg_temp.fails('select scorecard_share_on()', 'anon make a link');
reset role;
select pg_temp.as_user('matt@x.com');
select scorecard_share_off();
reset role;
set role anon;
do $$ begin assert (select count(*) from scorecard_shared(current_setting('test.code'))) = 0, 'turning it off kills the old link'; end $$;
reset role;

-- Someone leaves the team
update reps set active = false where name = 'Matt';
select pg_temp.as_user('matt@x.com');
do $$ begin
  assert (select count(*) from knocks) = 0, 'inactive rep locked out';
  assert (select count(*) from scorecard_days) = 0, 'inactive rep sees no scorecard days';
end $$;
select pg_temp.fails($q$insert into scorecard_days (day, knocked) values ('2026-12-10', 5)$q$, 'inactive rep saves a day');
reset role;


-- 016: the door clicker. Taps must be from the last 7 days, so the test days are picked from today:
-- d1 and d2 = the two latest work days before today, sun = the Sunday in the last week.
select set_config('test.d1', (select x::date::text from generate_series((now() at time zone 'America/New_York')::date - 5, (now() at time zone 'America/New_York')::date - 1, interval '1 day') x
                              where extract(isodow from x) between 1 and 6 order by x desc limit 1), false);
select set_config('test.d2', (select x::date::text from generate_series((now() at time zone 'America/New_York')::date - 5, (now() at time zone 'America/New_York')::date - 1, interval '1 day') x
                              where extract(isodow from x) between 1 and 6 order by x desc offset 1 limit 1), false);
select set_config('test.sun', (select x::date::text from generate_series((now() at time zone 'America/New_York')::date - 6, (now() at time zone 'America/New_York')::date, interval '1 day') x
                               where extract(isodow from x) = 7), false);
create function pg_temp.tap(n int, button text, connected boolean, dkey text, undone boolean default false, hhmm text default '12:00') returns jsonb language sql as $$
  select jsonb_build_object('id', ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'button', button, 'connected', connected,
                            'tapped_at', ((current_setting(dkey)::date + hhmm::time) at time zone 'America/New_York'), 'undone', undone) $$;
create function pg_temp.day_nums(dkey text) returns int[] language sql as $$
  select array[coalesce(knocked,0), coalesce(answered,0), coalesce(connections,0), coalesce(pitches,0), coalesce(warm,0), coalesce(callbacks,0),
               coalesce(appts_set,0), coalesce(warm_set,0), coalesce(cb_set,0), coalesce(pitches_connected,0)]
  from (select 1) one left join scorecard_days d on d.day = current_setting(dkey)::date and d.rep_id = public.my_rep_id() $$;
create function pg_temp.all_ok(r jsonb) returns boolean language sql as $$
  select jsonb_typeof(r) = 'array' and not exists (select 1 from jsonb_array_elements(r) e where e ->> 'ok' <> 'true') $$;
create temp table clicker_rows (n int, button text, connected boolean, deltas int[]);
--                                    knocked answered connections pitches warm callbacks appts_set warm_set cb_set pitches_connected
insert into clicker_rows values
  (1,  'no_answer',       null,  '{1,0,0,0,0,0,0,0,0,0}'),
  (2,  'answered',        null,  '{1,1,0,0,0,0,0,0,0,0}'),
  (3,  'connected',       null,  '{1,1,1,0,0,0,0,0,0,0}'),
  (4,  'pitched',         true,  '{1,1,1,1,0,0,0,0,0,1}'),
  (5,  'pitched',         false, '{1,1,0,1,0,0,0,0,0,0}'),
  (6,  'pitched',         null,  '{1,1,0,1,0,0,0,0,0,0}'),
  (7,  'warm',            true,  '{1,1,1,0,1,0,0,0,0,0}'),
  (8,  'warm',            null,  '{1,1,0,0,1,0,0,0,0,0}'),
  (9,  'callback',        true,  '{1,1,1,1,0,1,0,0,0,1}'),
  (10, 'callback',        false, '{1,1,0,1,0,1,0,0,0,0}'),
  (11, 'set',             true,  '{1,1,1,1,0,0,1,0,0,1}'),
  (12, 'set',             null,  '{1,1,0,1,0,0,1,0,0,0}'),
  (13, 'warm_to_set',     null,  '{0,0,0,0,0,0,1,1,0,0}'),
  (14, 'callback_to_set', null,  '{0,0,0,0,0,0,1,0,1,0}');
grant select on clicker_rows to authenticated;

-- Every row of the counting table, one tap at a time
select pg_temp.as_user('ash@x.com');
do $$
declare r record; before int[]; after int[]; res jsonb;
begin
  for r in select * from clicker_rows order by n loop
    before := pg_temp.day_nums('test.d1');
    res := log_taps(jsonb_build_array(pg_temp.tap(r.n, r.button, r.connected, 'test.d1')));
    assert pg_temp.all_ok(res), format('tap %s %s saved: %s', r.button, r.connected, res);
    after := pg_temp.day_nums('test.d1');
    assert (select array_agg(a - b order by i) from unnest(after, before) with ordinality as x(a, b, i)) = r.deltas,
      format('counting table: %s (connected %s) adds %s, got %s -> %s', r.button, r.connected, r.deltas, before, after);
  end loop;
  assert pg_temp.day_nums('test.d1') = '{12,11,5,7,2,2,4,1,1,3}', 'the whole day adds up';
  assert (select hand_edited = '{}' from scorecard_days where day = current_setting('test.d1')::date), 'the add-up marks nothing as hand edited';
  assert (select count(*) from scorecard_taps) = 14, 'Ash reads their own taps';
  assert (select day from scorecard_taps limit 1) = current_setting('test.d1')::date, 'the database works out the New York day';
end $$;
-- Resending changes nothing (the whole batch again, even with a different button on one)
do $$
declare res jsonb;
begin
  res := log_taps((select jsonb_agg(pg_temp.tap(n, button, connected, 'test.d1') order by n) from clicker_rows));
  assert pg_temp.all_ok(res) and jsonb_array_length(res) = 14, 'resent batch accepted';
  res := log_taps(jsonb_build_array(pg_temp.tap(1, 'set', null, 'test.d2')));
  assert pg_temp.all_ok(res), 'resend with another button accepted';
  assert pg_temp.day_nums('test.d1') = '{12,11,5,7,2,2,4,1,1,3}', 'resending changes nothing';
  assert (select count(*) from scorecard_taps) = 14, 'no tap stored twice';
  assert (select (button, day) = ('no_answer', current_setting('test.d1')::date) from scorecard_taps where id = '00000000-0000-0000-0000-000000000001'), 'button and time never change';
  assert not exists (select 1 from scorecard_days where day = current_setting('test.d2')::date), 'a resent tap never moves to another day';
end $$;
-- Undo lowers the count, never comes back; a later answer fills in the connection
do $$
declare res jsonb;
begin
  res := log_taps(jsonb_build_array(pg_temp.tap(4, 'pitched', true, 'test.d1', true)));
  assert pg_temp.all_ok(res), 'undo accepted';
  assert pg_temp.day_nums('test.d1') = '{11,10,4,6,2,2,4,1,1,2}', 'undo lowers the count';
  res := log_taps(jsonb_build_array(pg_temp.tap(4, 'pitched', true, 'test.d1', false)));
  assert pg_temp.day_nums('test.d1') = '{11,10,4,6,2,2,4,1,1,2}', 'undone never goes back to false';
  res := log_taps(jsonb_build_array(pg_temp.tap(6, 'pitched', true, 'test.d1')));
  assert pg_temp.day_nums('test.d1') = '{11,10,5,6,2,2,4,1,1,3}', 'sending the connection answer later fills it in';
  res := log_taps(jsonb_build_array(pg_temp.tap(6, 'pitched', null, 'test.d1')));
  assert pg_temp.day_nums('test.d1') = '{11,10,5,6,2,2,4,1,1,3}', 'a blank answer never erases one already sent';
end $$;
-- Hand edits win: a typed number survives later taps; clearing it brings back the tap count.
-- The other numbers on the row (sat, closed, cancelled, installed, commission, turf, reflections) are never touched.
insert into scorecard_days (day, knocked) values (current_setting('test.d1')::date, 99)
  on conflict (rep_id, day) do update set knocked = excluded.knocked;
insert into scorecard_days (day, sat, closed, cancelled, installed, commission, tract, zip, win)
  values (current_setting('test.d1')::date, 2, 1, 0, 1, 150, '36081019400', '11373', 'Two sits')
  on conflict (rep_id, day) do update set sat = excluded.sat, closed = excluded.closed, cancelled = excluded.cancelled, installed = excluded.installed,
    commission = excluded.commission, tract = excluded.tract, zip = excluded.zip, win = excluded.win;
update scorecard_days set hand_edited = '{}', pitches_connected = 40 where day = current_setting('test.d1')::date;   -- the app can't set these
do $$
declare res jsonb;
begin
  assert (select hand_edited = '{knocked}' and pitches_connected = 3 from scorecard_days where day = current_setting('test.d1')::date),
    'a typed number is listed; the app can''t change hand_edited or pitches_connected';
  res := log_taps(jsonb_build_array(pg_temp.tap(15, 'answered', null, 'test.d1')));
  assert pg_temp.all_ok(res), 'tap after a hand edit saved';
  assert pg_temp.day_nums('test.d1') = '{99,11,5,6,2,2,4,1,1,3}', 'the typed number survives later taps; the rest keep counting';
  assert (select (sat, closed, cancelled, installed, commission, tract, zip, win) = (2, 1, 0, 1, 150.00, '36081019400', '11373', 'Two sits')
          from scorecard_days where day = current_setting('test.d1')::date), 'sat, closed, cancelled, installed, commission, turf and reflections untouched';
end $$;
insert into scorecard_days (day, knocked) values (current_setting('test.d1')::date, null)
  on conflict (rep_id, day) do update set knocked = excluded.knocked;
do $$ begin
  assert (select hand_edited = '{}' from scorecard_days where day = current_setting('test.d1')::date), 'clearing it takes it off the list';
  assert pg_temp.day_nums('test.d1') = '{12,11,5,6,2,2,4,1,1,3}', 'clearing it brings back the tap count';
end $$;
-- One bad tap doesn't block the rest; never-going-to-work errors start with "reject:"
do $$
declare res jsonb;
begin
  res := log_taps(jsonb_build_array(
    pg_temp.tap(16, 'no_answer', null, 'test.d1'),
    jsonb_build_object('id', '00000000-0000-0000-0000-000000000017', 'button', 'no_answer', 'tapped_at', now() + interval '1 hour'),
    jsonb_build_object('id', '00000000-0000-0000-0000-000000000018', 'button', 'no_answer', 'tapped_at', now() - interval '8 days'),
    jsonb_build_object('id', '00000000-0000-0000-0000-000000000019', 'button', 'maybe', 'tapped_at', now()),
    jsonb_build_object('id', 'not-a-uuid', 'button', 'no_answer', 'tapped_at', now()),
    jsonb_build_object('id', '00000000-0000-0000-0000-000000000020', 'button', 'no_answer', 'tapped_at', 'yesterday-ish'),
    jsonb_build_object('id', '00000000-0000-0000-0000-000000000021', 'button', 'pitched', 'connected', 'yes', 'tapped_at', now()),
    pg_temp.tap(22, 'no_answer', null, 'test.d1')));
  assert jsonb_array_length(res) = 8, 'one result per tap';
  assert (select array_agg(e ->> 'ok' order by i) from jsonb_array_elements(res) with ordinality x(e, i)) = '{true,false,false,false,false,false,false,true}', 'good taps saved around bad ones';
  assert (select bool_and(e ->> 'error' like 'reject:%') from jsonb_array_elements(res) e where e ->> 'ok' = 'false'), 'bad taps are marked reject:';
  assert res -> 1 ->> 'error' = 'reject: time is in the future' and res -> 2 ->> 'error' = 'reject: older than 7 days'
     and res -> 3 ->> 'error' = 'reject: unknown button' and res -> 4 ->> 'error' = 'reject: bad id', 'clear reasons';
  assert res -> 0 = jsonb_build_object('id', '00000000-0000-0000-0000-000000000016', 'ok', true, 'error', null), 'result shape {id, ok, error}';
  assert pg_temp.day_nums('test.d1') = '{14,11,5,6,2,2,4,1,1,3}', 'only the good taps counted';
end $$;
-- Sunday (019): the tap is stored and counted on a Sunday row
do $$
declare res jsonb;
begin
  res := log_taps(jsonb_build_array(pg_temp.tap(23, 'set', true, 'test.sun', false, '00:05'), pg_temp.tap(24, 'no_answer', null, 'test.d1')));
  assert pg_temp.all_ok(res), 'Sunday tap accepted with the rest of the batch';
  assert (select day from scorecard_taps where id = '00000000-0000-0000-0000-000000000023') = current_setting('test.sun')::date, 'Sunday tap stored';
  assert pg_temp.day_nums('test.sun') = '{1,1,1,1,0,0,1,0,0,1}', '019: the Sunday tap counts on a Sunday row';
  assert pg_temp.day_nums('test.d1') = '{15,11,5,6,2,2,4,1,1,3}', 'the rest of the batch added up';
end $$;
select pg_temp.fails($q$insert into scorecard_taps (id, rep_id, button, tapped_at) values (gen_random_uuid(), public.my_rep_id(), 'set', now())$q$, 'write a tap directly');
select pg_temp.fails($q$update scorecard_taps set undone = false$q$, 'change a tap directly');
select pg_temp.fails($q$delete from scorecard_taps$q$, 'delete a tap');
select pg_temp.fails($q$select log_taps('{"id": 1}')$q$, 'not a list of taps');
reset role;
-- Another rep can't read or change Ash's taps
select pg_temp.as_user('gio@x.com');
do $$
declare res jsonb;
begin
  assert (select count(*) from scorecard_taps) = 0, 'Gio can''t read Ash''s taps, admin or not';
  res := log_taps(jsonb_build_array(pg_temp.tap(5, 'pitched', true, 'test.d1', true)));
  assert res -> 0 ->> 'ok' = 'false' and res -> 0 ->> 'error' = 'reject: not your tap', 'Gio can''t undo or answer Ash''s tap';
  assert pg_temp.day_nums('test.d1') = '{0,0,0,0,0,0,0,0,0,0}', 'nothing landed on Gio''s day';
end $$;
reset role;
do $$ begin
  assert (select (undone, connected) = (false, false) from scorecard_taps where id = '00000000-0000-0000-0000-000000000005'), 'Ash''s tap unchanged';
  assert (select count(*) from scorecard_taps) = 19, 'every good tap stored once, nothing else';
end $$;
-- Inactive (Matt left above), a stranger and logged out: an error and nothing saved
select pg_temp.as_user('matt@x.com');
select pg_temp.fails($q$select log_taps(jsonb_build_array(pg_temp.tap(90, 'no_answer', null, 'test.d1')))$q$, 'inactive rep logs a tap');
do $$ begin assert (select count(*) from scorecard_taps) = 0, 'inactive rep reads no taps'; end $$;
reset role;
select pg_temp.as_user('stranger@x.com');
select pg_temp.fails($q$select log_taps(jsonb_build_array(pg_temp.tap(91, 'no_answer', null, 'test.d1')))$q$, 'stranger logs a tap');
reset role;
set role anon;
select pg_temp.fails($q$select log_taps('[]')$q$, 'logged out logs a tap');
select pg_temp.fails('select 1 from scorecard_taps', 'anon reads taps');
reset role;
do $$ begin assert (select count(*) from scorecard_taps) = 19, 'nothing saved for them'; end $$;
-- Old days never change. A day saved before 016 (no taps, nothing listed): running 016 again
-- lists its filled-in numbers without touching them, and later taps leave those numbers alone.
select set_config('turfscope.clicker_add_up', 'on', false);
insert into scorecard_days (rep_id, day, knocked, answered, sat, updated_at)
  values ((select id from reps where name = 'Ash'), current_setting('test.d2')::date, 50, 20, 2, '2026-01-02 10:00+00');
select set_config('turfscope.clicker_add_up', 'off', false);
\i supabase/016_scorecard_clicker.sql
\i supabase/017_scorecard_more_numbers.sql
-- 016 again brings back its Sunday skip: a Sunday tap made now waits, and 019 adds it up.
insert into scorecard_taps (id, rep_id, button, tapped_at)
  values ('00000000-0000-0000-0000-000000000026', (select id from reps where name = 'Ash'), 'no_answer',
          (current_setting('test.sun')::date + time '13:00') at time zone 'America/New_York');
select pg_temp.as_user('ash@x.com');
do $$ begin assert log_taps('[]') = '[]' and pg_temp.day_nums('test.sun') = '{1,1,1,1,0,0,1,0,0,1}', 'with 016 alone the new Sunday tap is not counted yet'; end $$;
reset role;
\i supabase/019_scorecard_sunday.sql
\i supabase/020_scorecard_tap_outcomes.sql
select pg_temp.as_user('ash@x.com');
do $$ begin assert pg_temp.day_nums('test.sun') = '{2,1,1,1,0,0,1,0,0,1}', '019 adds up Sunday taps already made'; end $$;
reset role;
do $$ begin
  assert (select (hand_edited, knocked, answered, connections, sat, updated_at) is not distinct from ('{knocked,answered}'::text[], 50, 20, null::int, 2, '2026-01-02 10:00+00'::timestamptz)
          from scorecard_days where day = current_setting('test.d2')::date), 'an old day is listed as typed and nothing on it changed';
  assert (select hand_edited = '{}' and knocked = 15 from scorecard_days where day = current_setting('test.d1')::date), 'running 016 again leaves clicker days alone';
end $$;
select pg_temp.as_user('ash@x.com');
do $$
declare res jsonb;
begin
  res := log_taps(jsonb_build_array(pg_temp.tap(25, 'pitched', true, 'test.d2')));
  assert pg_temp.all_ok(res), 'tap on an old day saved';
  assert (select (knocked, answered, connections, pitches, pitches_connected, sat) = (50, 20, 1, 1, 1, 2)
          from scorecard_days where day = current_setting('test.d2')::date), 'old typed numbers stay; blank ones start counting';
end $$;
reset role;
-- Admins see pitches_connected; reflections still private unless shared (013)
select pg_temp.as_user('gio@x.com');
do $$ begin
  assert (select (pitches_connected, win) is not distinct from (3, null::text) from scorecard_team_days() where day = current_setting('test.d1')::date and rep_id = (select id from reps where name = 'Ash')),
    'admin team view has pitches_connected, reflections still private';
  assert (select pitches_connected from scorecard_tract_kpis where rep = 'Ash' and tract = '36081019400') = 3, 'per-tract pitches_connected';
end $$;
reset role;

-- 019: Sunday shows everywhere the scorecard reads
select pg_temp.as_user('ash@x.com');
do $$ begin assert scorecard_has_sunday(), 'the scorecard''s Sunday switch is on for a signed-in rep'; end $$;
update scorecard_days set tract = '36081019400' where day = current_setting('test.sun')::date;
select set_config('test.ashcode', scorecard_share_on(), false);
do $$ begin
  assert (select knocked from scorecard_kpi_days() where day = current_setting('test.sun')::date) = 2, 'Sunday in the rep''s own tract numbers';
  assert (select week = current_setting('test.sun')::date - 6 from scorecard_days where day = current_setting('test.sun')::date), 'a Sunday belongs to the week that started the Monday before';
end $$;
reset role;
set role anon;
select pg_temp.fails('select scorecard_has_sunday()', 'anon calls the Sunday switch');
do $$ begin assert (select knocked from scorecard_shared(current_setting('test.ashcode')) where day = current_setting('test.sun')::date) = 2, 'Sunday on the Claude link'; end $$;
reset role;
select pg_temp.as_user('gio@x.com');
do $$ begin
  assert (select knocked from scorecard_team_days() where day = current_setting('test.sun')::date and rep_id = (select id from reps where name = 'Ash')) = 2, 'Sunday in the admin team view';
  assert (select knocked from scorecard_team_days(current_setting('test.sun')::date - 6) where day = current_setting('test.sun')::date and rep_id = (select id from reps where name = 'Ash')) = 2, 'and in that week''s admin view';
  assert (select last_day from scorecard_tract_kpis where rep = 'Ash' and tract = '36081019400') >= current_setting('test.sun')::date, 'Sunday in the per-tract numbers';
end $$;
reset role;
select pg_temp.as_user('ash@x.com');
select scorecard_share_off();
reset role;

-- 020: several outcomes at one door. Each tap's change to the day is checked, so earlier taps don't matter.
create function pg_temp.otap(n int, button text, outcomes jsonb, connected boolean default null, undone boolean default false) returns jsonb language sql as $$
  select pg_temp.tap(n, button, connected, 'test.d1', undone) || jsonb_build_object('outcomes', outcomes) $$;
create function pg_temp.delta(a int[], b int[]) returns int[] language sql as $$
  select array_agg(b[i] - a[i] order by i) from generate_subscripts(a, 1) i $$;
select pg_temp.as_user('ash@x.com');
do $$
declare before int[]; res jsonb;
begin
  -- a warm lead that was pitched first: one door, a pitch, a connection, a warm
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(pg_temp.otap(30, 'warm', '["answered","warm"]')));
  assert pg_temp.all_ok(res) and pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,1,0,0,1,0,0,0,0,0}', 'warm with answered, warm';
  res := log_taps(jsonb_build_array(pg_temp.otap(30, 'warm', '["answered","connected","pitched","warm"]')));
  assert pg_temp.all_ok(res) and pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,1,1,1,1,0,0,0,0,1}', 'sending the same tap with a longer list: now a pitch and a connection too, still one door';
  res := log_taps(jsonb_build_array(pg_temp.tap(30, 'warm', null, 'test.d1')));
  assert pg_temp.all_ok(res) and pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,1,1,1,1,0,0,0,0,1}', 'sending it again without a list keeps the list';
  assert (select outcomes = '{answered,connected,pitched,warm}' from scorecard_taps where id = '00000000-0000-0000-0000-000000000030'), 'list stored in order';

  -- the clicker moves a door further: the old tap undone, a new one in its place
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(pg_temp.otap(31, 'pitched', '["answered","pitched"]')));
  res := log_taps(jsonb_build_array(pg_temp.otap(31, 'pitched', '["answered","pitched"]', null, true), pg_temp.otap(32, 'set', '["answered","pitched","set"]')));
  assert pg_temp.all_ok(res) and pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,1,0,1,0,0,1,0,0,0}', 'replaced tap: one door, one pitch, one set';

  -- other cases
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(pg_temp.otap(33, 'no_answer', '["no_answer"]')));
  assert pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,0,0,0,0,0,0,0,0,0}', 'no answer in the list: knocked only';
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(pg_temp.otap(34, 'warm', '["answered","warm"]', true)));
  assert pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{1,1,1,0,1,0,0,0,0,0}', 'rep said yes to connected: a connection without the word in the list';
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(pg_temp.otap(35, 'warm_to_set', '["answered","set"]')));
  assert pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{0,0,0,0,0,0,1,1,0,0}', 'a warm-to-set is not a new door, list or not';

  -- bad lists are refused, good taps around them saved
  before := pg_temp.day_nums('test.d1');
  res := log_taps(jsonb_build_array(
    pg_temp.otap(36, 'no_answer', '[]'),
    pg_temp.otap(37, 'pitched', '["pitched","bogus"]'),
    pg_temp.otap(38, 'pitched', '"pitched"'),
    pg_temp.otap(39, 'pitched', '["answered","answered","answered","answered","answered","answered","answered","answered","answered","pitched"]'),
    pg_temp.otap(40, 'pitched', '[1]'),
    pg_temp.otap(41, 'answered', 'null')));
  assert (select array_agg(e ->> 'ok' order by i) from jsonb_array_elements(res) with ordinality x(e, i)) = '{true,false,false,false,false,true}', 'bad lists refused, good taps saved';
  assert res -> 1 ->> 'error' = 'reject: unknown outcome' and res -> 2 ->> 'error' = 'reject: outcomes must be a list'
     and res -> 3 ->> 'error' = 'reject: too many outcomes (9 at most)' and res -> 4 ->> 'error' = 'reject: unknown outcome', 'clear reasons';
  assert (select count(*) from scorecard_taps where id in ('00000000-0000-0000-0000-000000000036', '00000000-0000-0000-0000-000000000041') and outcomes is null) = 2, 'an empty or null list is stored as no list';
  assert pg_temp.delta(before, pg_temp.day_nums('test.d1')) = '{2,1,0,0,0,0,0,0,0,0}', 'only the good taps counted, by the old rules';
end $$;
select pg_temp.fails($q$update scorecard_taps set outcomes = '{set}'$q$, 'change a list directly');
reset role;
select pg_temp.fails($q$insert into scorecard_taps (id, rep_id, button, tapped_at, outcomes) values (gen_random_uuid(), (select id from reps where name = 'Ash'), 'set', now(), '{set,nope}')$q$, 'an unknown outcome in the table');
select pg_temp.fails($q$insert into scorecard_taps (id, rep_id, button, tapped_at, outcomes) values (gen_random_uuid(), (select id from reps where name = 'Ash'), 'set', now(), '{set,null}')$q$, 'a blank outcome in the table');


-- 018: door pins (knocks with a spot) and turf cuts
update reps set email = 'chris@x.com' where name = 'Christian';
select pg_temp.as_user('ash@x.com');
insert into knocks (client_id, bbl, tract, status, lat, lon) values (gen_random_uuid(), 'P 40.71234 -73.81234', '36081019400', 'no_answer', 40.71234, -73.81234);
insert into knocks (client_id, bbl, tract, status, followup, lat, lon, knocked_at)
  values (gen_random_uuid(), 'P 40.71234 -73.81234', '36081019400', 'come_back', 'after_5pm', 40.71234, -73.81234, now() + interval '1 second');
select pg_temp.fails($q$insert into knocks (client_id, bbl, tract, status, lat) values (gen_random_uuid(), 'P 40.7 -73.8', '36081019400', 'no_answer', 40.7)$q$, 'a spot needs both lat and lon');
select pg_temp.fails($q$insert into knocks (client_id, bbl, tract, status, lat, lon) values (gen_random_uuid(), 'P 30 -73.8', '36081019400', 'no_answer', 30, -73.8)$q$, 'a spot outside NYC / Long Island');
do $$ begin
  assert (select (status, followup, lat, lon, rep) = ('come_back', 'after_5pm', 40.71234::float8, -73.81234::float8, 'Ash')
          from latest_knocks where bbl = 'P 40.71234 -73.81234'), 'a door pin: newest mark wins, spot and rep come back';
  assert (select count(*) from latest_knocks where bbl = 'P 40.71234 -73.81234') = 1, 'one row per pinned house';
end $$;
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, shape) values (gen_random_uuid(), public.my_rep_id(), '[[40.7,-73.8],[40.71,-73.8],[40.71,-73.81]]')$q$, 'a plain rep cuts turf');
reset role;
select pg_temp.as_user('gio@x.com');
do $$ begin assert can_cut_turf(), 'an admin can cut turf'; end $$;
insert into turf_cuts (client_id, rep_id, name, shape)
  values ('00000000-0000-0000-0000-00000000c001', (select id from reps where name = 'Christian'), 'Jamaica Hills north',
          '[[40.712,-73.795],[40.716,-73.795],[40.716,-73.789],[40.712,-73.789]]');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, shape) values (gen_random_uuid(), (select id from reps where name = 'Christian'), '[[40.7,-73.8],[40.71,-73.8]]')$q$, 'a shape needs 3 corners');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, shape) values (gen_random_uuid(), (select id from reps where name = 'Christian'), '[[40.7,-73.8],[40.71,-73.8],[50,-73.8]]')$q$, 'a corner outside the area');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, shape) values (gen_random_uuid(), (select id from reps where name = 'Christian'), '{"a":1}')$q$, 'a shape that isn''t a list');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, name, shape) values (gen_random_uuid(), (select id from reps where name = 'Christian'), 'call 718 555 1234', '[[40.7,-73.8],[40.71,-73.8],[40.71,-73.81]]')$q$, 'a phone number in a cut name');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, cut_by, shape) values (gen_random_uuid(), (select id from reps where name = 'Christian'), (select id from reps where name = 'Ash'), '[[40.7,-73.8],[40.71,-73.8],[40.71,-73.81]]')$q$, 'cut in someone else''s name');
select pg_temp.fails($q$insert into turf_cuts (client_id, rep_id, shape) values (gen_random_uuid(), (select id from reps where name = 'Matt'), '[[40.7,-73.8],[40.71,-73.8],[40.71,-73.81]]')$q$, 'cut for an inactive rep');
reset role;
select pg_temp.as_user('chris@x.com');
do $$ begin
  assert (select (rep, cut_by, name, ended_at is null) = ('Christian', 'Gio', 'Jamaica Hills north', true) from team_turf_cuts), 'Christian sees the turf cut for him and who cut it';
  assert not can_cut_turf(), 'a plain rep can''t cut';
end $$;
update turf_cuts set ended_at = now();                                   -- not allowed: changes nothing
update turf_cuts set shape = '[[40.7,-73.8],[40.71,-73.8],[40.71,-73.81]]';
select pg_temp.fails('delete from turf_cuts', 'delete a cut');
reset role;
select pg_temp.as_user('ash@x.com');
do $$ begin
  assert (select count(*) from team_turf_cuts where rep = 'Christian' and cut_by = 'Gio' and ended_at is null) = 1, 'the team sees every cut, still in place';
  assert (select jsonb_array_length(shape) from team_turf_cuts) = 4, 'a plain rep couldn''t change the shape';
end $$;
reset role;
-- A GNS hub manager can cut too (the hub adds reps.hub_role on live; simulated here)
alter table reps add column hub_role text;
update reps set hub_role = 'manager' where name = 'Ash';
select pg_temp.as_user('ash@x.com');
do $$ begin assert can_cut_turf(), 'a hub manager can cut turf'; end $$;
insert into turf_cuts (client_id, rep_id, shape) values ('00000000-0000-0000-0000-00000000c002', (select id from reps where name = 'Ash'), '[[40.70,-73.80],[40.705,-73.80],[40.705,-73.79]]');
update turf_cuts set ended_at = now(), shape = '[[40.6,-73.8],[40.61,-73.8],[40.61,-73.81]]', name = 'moved' where client_id = '00000000-0000-0000-0000-00000000c001';
do $$ begin
  assert (select (ended_by, cut_by, name, jsonb_array_length(shape)) = ('Ash', 'Gio', 'Jamaica Hills north', 4) from team_turf_cuts where client_id = '00000000-0000-0000-0000-00000000c001'),
    'removing a cut stamps who removed it; nothing else changes';
end $$;
update turf_cuts set ended_at = null where client_id = '00000000-0000-0000-0000-00000000c001';
do $$ begin assert (select ended_at is not null from turf_cuts where client_id = '00000000-0000-0000-0000-00000000c001'), 'removed stays removed (history)'; end $$;
reset role;
update reps set hub_role = 'closer' where name = 'Ash';
select pg_temp.as_user('ash@x.com');
do $$ begin assert not can_cut_turf(), 'a hub closer can''t cut'; end $$;
reset role;
alter table reps drop column hub_role;
-- Logged out and inactive: nothing
set role anon;
select pg_temp.fails('select 1 from team_turf_cuts', 'anon reads turf cuts');
select pg_temp.fails('select 1 from turf_cuts', 'anon reads turf cuts table');
reset role;
select pg_temp.as_user('matt@x.com');
do $$ begin assert (select count(*) from team_turf_cuts) = 0, 'inactive rep sees no cuts'; end $$;
reset role;

\i supabase/021_vionyx_phase1.sql
-- 021: VIONYX Phase 1 (run a second time just above: safe to run twice). Only Gio is an admin here; Matt is inactive. test.vday = a day in the
-- last week (New York dates) where Ash has no taps yet, so the shot starts unlocked.
select set_config('test.vday', (select x::date::text from generate_series((now() at time zone 'America/New_York')::date - 6, (now() at time zone 'America/New_York')::date - 1, interval '1 day') x
                                where not exists (select 1 from scorecard_taps t where t.day = x::date and t.rep_id = (select id from reps where name = 'Ash')) order by x desc limit 1), false);
create function pg_temp.vat(hhmm text) returns timestamptz language sql as $$ select (current_setting('test.vday')::date + hhmm::time) at time zone 'America/New_York' $$;
-- Settings: every rep reads, only an admin changes, logged out gets nothing
select pg_temp.as_user('ash@x.com');
do $$ begin assert vionyx_is_on() and (select enabled from vionyx_settings), 'on by default, any rep can read it'; end $$;
update vionyx_settings set enabled = false;                       -- a plain rep: changes nothing
reset role;
do $$ begin assert (select enabled from vionyx_settings), 'a plain rep can''t turn VIONYX off'; end $$;
select pg_temp.as_user('gio@x.com');
update vionyx_settings set enabled = false;
do $$ begin assert not vionyx_is_on(), 'an admin turns it off'; end $$;
update vionyx_settings set enabled = true;
do $$ begin assert vionyx_is_on(), 'and back on'; end $$;
reset role;
select pg_temp.fails($q$insert into vionyx_settings (singleton, enabled) values (true, false)$q$, 'a second settings row');
-- Shots: through save_vionyx_shot only; locked once the day's first door tap is in; late if called after it
select pg_temp.as_user('ash@x.com');
select save_vionyx_shot(current_setting('test.vday')::date, 60::smallint, 2::smallint, pg_temp.vat('08:00'), pg_temp.vat('08:00'));
select save_vionyx_shot(current_setting('test.vday')::date, 55::smallint, 3::smallint, pg_temp.vat('08:00'), pg_temp.vat('08:30'));
do $$ begin assert (select (doors, sets, late) = (55, 3, false) from vionyx_shots), 'a shot can change before the first tap'; end $$;
do $$ begin assert pg_temp.all_ok(log_taps(jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-0000000000a1', 'button', 'no_answer', 'tapped_at', pg_temp.vat('09:00'))))), 'Ash knocks a door'; end $$;
select save_vionyx_shot(current_setting('test.vday')::date, 80::smallint, 1::smallint, pg_temp.vat('08:00'), pg_temp.vat('12:00'));
do $$ begin assert (select (doors, sets, late) = (55, 3, false) from vionyx_shots), 'after the first tap the shot is locked'; end $$;
select pg_temp.fails($q$insert into vionyx_shots (rep_id, day, doors, sets, called_at, changed_at) values (public.my_rep_id(), current_setting('test.vday')::date - 1, 5, 1, now(), now())$q$, 'write a shot directly');
select pg_temp.fails($q$update vionyx_shots set doors = 1$q$, 'change a shot directly');
select pg_temp.fails($q$select save_vionyx_shot(current_setting('test.vday')::date, 0::smallint, 1::smallint, now(), now())$q$, 'a shot of 0 doors');
select pg_temp.fails($q$select save_vionyx_shot(current_setting('test.vday')::date, 5::smallint, (-1)::smallint, now(), now())$q$, 'negative sets');
-- Picks: own row only, the four boxes only
insert into vionyx_question_picks (rep_id, day, box) values (public.my_rep_id(), current_setting('test.vday')::date, 'win');
update vionyx_question_picks set box = 'improve';
do $$ begin assert (select box from vionyx_question_picks) = 'improve', 'a rep saves and changes their own pick'; end $$;
select pg_temp.fails($q$insert into vionyx_question_picks (rep_id, day, box) values ((select id from reps where name = 'Christian'), current_setting('test.vday')::date, 'win')$q$, 'a pick in someone else''s name');
select pg_temp.fails($q$insert into vionyx_question_picks (rep_id, day, box) values (public.my_rep_id(), current_setting('test.vday')::date - 1, 'money')$q$, 'a box that isn''t one of the four');
select pg_temp.fails($q$update vionyx_question_picks set rep_id = (select id from reps where name = 'Christian')$q$, 'hand a pick to someone else');
reset role;
select pg_temp.as_user('chris@x.com');
do $$ begin assert pg_temp.all_ok(log_taps(jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-0000000000a2', 'button', 'answered', 'tapped_at', pg_temp.vat('09:00'))))), 'Christian knocks a door'; end $$;
select save_vionyx_shot(current_setting('test.vday')::date, 50::smallint, 2::smallint, pg_temp.vat('10:00'), pg_temp.vat('10:00'));
insert into vionyx_question_picks (rep_id, day, box) values (public.my_rep_id(), current_setting('test.vday')::date, 'lost');
do $$ begin
  assert (select late from vionyx_shots), 'a shot called after knocking started is marked late';
  assert (select count(*) from vionyx_shots) = 1 and (select count(*) from vionyx_question_picks) = 1, 'Christian sees only his own shot and pick';
  assert (select count(*) from vionyx_team_week()) = 0, 'a plain rep gets nothing from the team week';
end $$;
reset role;
select pg_temp.as_user('ash@x.com');
do $$ begin assert (select count(*) from vionyx_shots) = 1 and (select box from vionyx_question_picks) = 'improve', 'Ash sees only her own shot and pick'; end $$;
reset role;
-- Admin: the team week (no targets, no words), but not anyone's shots or picks
select pg_temp.as_user('gio@x.com');
do $$ begin
  assert (select count(*) from vionyx_shots) = 0 and (select count(*) from vionyx_question_picks) = 0, 'no admin exception: Gio can''t read the reps'' shots or picks';
  assert (select count(*) from vionyx_team_week()) = 7 * (select count(*) from reps where active), 'the team week: 7 days for every active rep';
  assert (select shot_called and not shot_hit from vionyx_team_week(current_setting('test.vday')::date)
          where rep_id = (select id from reps where name = 'Ash') and day = current_setting('test.vday')::date), 'Ash called a shot today and hasn''t hit it';
  assert (select array_agg(parameter_name::text order by ordinal_position) from information_schema.parameters p join pg_proc f on p.specific_name = f.proname || '_' || f.oid
          where f.proname = 'vionyx_team_week' and p.parameter_mode = 'OUT') = '{rep_id,day,days_logged,shot_called,shot_hit}', 'the team week has no targets or words';
end $$;
reset role;
-- Inactive, stranger, logged out: nothing
select pg_temp.as_user('matt@x.com');
do $$ begin assert (select count(*) from vionyx_shots) = 0 and (select count(*) from vionyx_question_picks) = 0 and (select count(*) from vionyx_team_week()) = 0, 'inactive rep sees nothing'; end $$;
select pg_temp.fails($q$select save_vionyx_shot(current_setting('test.vday')::date, 5::smallint, 1::smallint, now(), now())$q$, 'inactive rep calls a shot');
reset role;
select pg_temp.as_user('stranger@x.com');
select pg_temp.fails($q$select save_vionyx_shot(current_setting('test.vday')::date, 5::smallint, 1::smallint, now(), now())$q$, 'stranger calls a shot');
reset role;
set role anon;
select pg_temp.fails('select 1 from vionyx_shots', 'anon reads shots');
select pg_temp.fails('select 1 from vionyx_question_picks', 'anon reads picks');
select pg_temp.fails('select 1 from vionyx_settings', 'anon reads VIONYX settings');
select pg_temp.fails('select vionyx_is_on()', 'anon asks if VIONYX is on');
select pg_temp.fails('select * from vionyx_team_week()', 'anon reads the team week');
select pg_temp.fails($q$select save_vionyx_shot(current_date, 5::smallint, 1::smallint, now(), now())$q$, 'anon calls a shot');
reset role;
do $$ begin assert (select count(*) from vionyx_shots) = 2 and (select count(*) from vionyx_question_picks) = 2, 'only Ash''s and Christian''s rows were saved'; end $$;

\o
\echo RLS tests passed: 5 active reps (Cody out; Kai, Ash and Christian in); logged-out/stranger blocked; knocks, turf and notes posted only as yourself; anyone can change any status; no edits; retries safe; undo own; admin override; no phone/email in notes or tags; area tags, appointments and their outcomes shared; per-rep results; scorecard days private to each rep (admin reads, nobody else), blank stays blank; inactive locked out; clicker taps count by the table, once each, undo, hand edits win, old days unchanged; Sundays count and show everywhere (019); several outcomes at one door count from the list, old taps by the table (020); appointments canceled, cancel-outs and commission paid save and show to admins; door pins and turf cuts; VIONYX shots and picks private to each rep (no admin exception), settings and team week admin only, shot locks after the first tap, late flag (021)
