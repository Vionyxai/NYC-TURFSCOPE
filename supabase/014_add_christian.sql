-- 014: Christian joins the team (closer and setter; gold on the map). Not an admin.
-- Already added on the live project on Dec 12, 2026 (by the GNS hub's team screen), so on live
-- this changes nothing. Run once in the Supabase SQL Editor on a fresh project. Safe to run twice.

insert into public.reps (name, is_admin) values ('Christian', false)
on conflict (name) do update set active = true;

select name, email, is_admin, active from public.reps order by id;
