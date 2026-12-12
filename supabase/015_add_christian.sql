-- 015: Christian joins the team as a rep (not an admin; green on the map).
-- Run once in the Supabase SQL Editor. Safe to run twice. Nothing is deleted.
-- Then create his login (README step 3) and link his email (step 4).

insert into public.reps (name, is_admin) values ('Christian', false)
on conflict (name) do update set active = true;

select name, email, is_admin, active from public.reps order by id;
