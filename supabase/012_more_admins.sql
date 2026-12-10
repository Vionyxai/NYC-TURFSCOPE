-- 012: Matt, Kai and Ash become admins, like Gio, so they can see and manage everything Gio can.
-- Admins can undo anyone's knocks, area changes, notes, tags and appointment updates, and can read
-- every rep's KPI scorecard days (including reflections), but can't change anyone's scorecard.
-- Run once in the Supabase SQL Editor. Safe to run twice. To undo for one person:
--   update public.reps set is_admin = false where name = 'Matt';

update public.reps set is_admin = true where name in ('Matt', 'Kai', 'Ash');

select name, email, is_admin, active from public.reps order by id;
