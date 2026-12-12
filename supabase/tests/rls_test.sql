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
  assert (select string_agg(name, ',' order by id) from reps where active) = 'Matt,Gio,Kai,Ash,Christian', 'active reps after 004, 009 and 015';
  assert (select not active from reps where name = 'Cody'), 'Cody deactivated, row kept for history';
  assert (select string_agg(name, ',' order by id) from reps where is_admin and active) = 'Matt,Gio,Kai,Ash', 'Matt, Gio, Kai and Ash are admins after 012; Christian (015) is a rep';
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
  assert (select count(*) from rep_stats) = 5, 'rep_stats lists the team (Christian included)';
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
-- 014: deals cancelled and installed save, blank stays blank, negatives refused
insert into scorecard_days (day, cancelled, installed) values ('2026-12-11', 1, null);
do $$ begin
  assert (select (cancelled, installed is null) = (1, true) from scorecard_days where day = '2026-12-11'), 'cancelled saved, blank installed stays blank';
end $$;
delete from scorecard_days where day = '2026-12-11';
update scorecard_days set cancelled = 2 where day = '2026-12-07';
select pg_temp.fails($q$insert into scorecard_days (day, installed) values ('2026-12-11', -1)$q$, 'negative installs');
select pg_temp.fails($q$insert into scorecard_days (day, knocked) values ('2026-12-13', 5)$q$, 'Sunday is not a work day');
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
  assert (select cancelled from scorecard_team_days() where day = '2026-12-07' and rep_id = (select id from reps where name = 'Matt')) = 2, '014: admin sees deals cancelled';
  assert (select cancelled from scorecard_tract_kpis where rep = 'Matt') = 2, '014: per-tract deals cancelled, admin sees every rep';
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

\o
\echo RLS tests passed: 4 active reps (Cody out, Kai in, Ash in); logged-out/stranger blocked; knocks, turf and notes posted only as yourself; anyone can change any status; no edits; retries safe; undo own; admin override; no phone/email in notes or tags; area tags, appointments and their outcomes shared; per-rep results; scorecard days private to each rep (admin reads, nobody else), blank stays blank; inactive locked out
