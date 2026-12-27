# Supabase setup: knock tracking for the 4-man team

About 15 minutes, all in the browser. You only do this once.

## How it's set up (plain version)

- **`reps`:** one row per rep: Matt, Gio, Kai and Ash, all admins (012). Cody left the team (his row stays, inactive, so his history keeps his name). Each row gets that rep's login email, and that's how a login becomes "Matt".
- **`knocks`:** every tap on a door (house status), stamped with the rep who made it.
- **`turf_log`:** every change to an area's status: **Claimed / Finished / Avoid / Open**, stamped with the rep. This is how you see who picked which turf.
- **`notes`:** team notes, on a **house**, on a **whole tract (area)**, or as a **pin** dropped on the map.
- One table per kind of thing, with every row stamped with its rep. Each rep has their own trail (their "My stuff" in the app), and reports across the team stay simple. Adding a 5th rep is just one more row.

**Who can do what (row-level security, RLS):**
- Logged out, or logged in but not on the reps list: sees nothing.
- **Every rep sees everything the team does:** all house statuses, who claimed which turf, all notes and pins, with names and times.
- **Every rep can change any house's status and any area's status,** no matter who set it before. The newest change wins, and it's recorded under whoever made it.
- Nobody can post as someone else, and nobody can edit history. A rep can undo or delete their **own** entries; admins (Gio, Matt, Kai and Ash) can remove anyone's.

**Notes and privacy:** notes are free text up to 280 characters so the team can coordinate ("Big dog, use side gate", "Block party Saturday, skip until Monday"). The database **refuses any note with a phone number or email address**. Don't write homeowners' names either; the app reminds reps.

All of this is in [`001_team_tracking.sql`](001_team_tracking.sql) and tested by `npm run test:sql`.

## Step 1: create the project
1. Go to supabase.com → **New project**. Name: `turfscope`. Region: **East US (North Virginia)**. Save the database password somewhere safe; the app never needs it.
2. Wait for it to finish setting up (about 1 minute).

## Step 2: build the tables and security rules
1. Left menu → **SQL Editor** → **New query**.
2. Paste the **entire** contents of `supabase/001_team_tracking.sql` and press **Run**. You should see "Success. No rows returned."
3. Left menu → **Table Editor**. You should see `reps` with Matt, Cody and Gio.

## Step 3: lock down sign-ups and create the 4 logins
1. **Authentication → Sign In / Providers → Email:** turn **off** "Allow new users to sign up". Only you create accounts. (Even if a stranger got an account, the RLS rules would show them nothing. This is a second lock.)
2. **Authentication → Users → Add user → Create new user**, four times, one per rep:
   - Their email and a password (you tell them the password).
   - Check **Auto Confirm User**.

## Step 4: link each login to a rep
SQL Editor → New query. Put in the real emails, then Run:

```sql
update public.reps set email = 'matt@example.com'  where name = 'Matt';
update public.reps set email = 'kai@example.com'   where name = 'Kai';
update public.reps set email = 'gio@example.com'   where name = 'Gio';
update public.reps set email = 'ash@example.com'   where name = 'Ash';
select name, email, is_admin, active from public.reps order by id;
```

The emails must match the logins from step 3 exactly (upper/lower case doesn't matter).

## Step 4b: allow Long Island house IDs
Long Island walk lists use the state's parcel IDs instead of NYC's 10-digit lot numbers. Paste the contents of `supabase/002_long_island_ids.sql` into a new SQL Editor tab and press **Run** (once). Until then, knocks and house notes on Long Island houses won't save.

## Step 4c: saved turfs
Paste the contents of `supabase/003_saved_turfs.sql` into a new SQL Editor tab and press **Run** (once). Until then the Saved list stays empty.

## Step 4d: Cody out, Kai in
Paste `supabase/004_replace_cody_with_kai.sql` and press **Run** (once). Then create Kai's login (step 3) and link it (step 4). Cody's old login stops working the moment 004 runs; you can also delete his user under Authentication → Users.

## Step 4e: area tags
Paste `supabase/005_area_tags.sql` and press **Run** (once). Reps can then tag a tract ("Good weekend turf", "Bring a Creole speaker") from its card; the whole team sees tags with who added them. Until then the Area tags box shows but tags won't save.

## Step 4f: appointments
Paste `supabase/006_appointments.sql` and press **Run** (once). Until then appointments show on your own phone but won't save for the team.

## Step 4g: appointment outcomes
Paste `supabase/007_appointment_outcomes.sql` and press **Run** (once). Until then the outcome buttons show but changes won't save for the team.

## Step 4h: My fit (each rep's own turf map)
Paste `supabase/008_rep_results.sql` and press **Run** (once). It adds one read-only view, `rep_tract_results`: per rep, per tract, the houses they knocked, their last knock, and the appointments they booked there with how far each got. Nothing new is stored. Until it's run, the My fit option stays hidden.

## Step 4i: Ash joins
Paste `supabase/009_add_ash.sql` and press **Run** (once). Then create Ash's login (step 3) and link the email (step 4).

## Step 4j: two more appointment outcomes
Paste `supabase/010_more_outcomes.sql` and press **Run** (once). It adds **Sat, didn't sign** and **Credit fail** to the outcomes a rep can pick, and counts both as sits in the My fit results. Nothing is deleted. Until it's run, tapping either of those two buttons won't save.

## Step 4k: the setter scorecard
Paste `supabase/011_scorecard.sql` and press **Run** (once; running it again is safe). It adds `scorecard_days`, where the scorecard site (slkpiscorecard.netlify.app) saves each rep's daily numbers, the turf they worked, and their end-of-day reflections. Reps sign in to the scorecard with their TurfScope email and password; nobody new needs an account.

- Each rep sees and edits only their own days. Other reps can't see them.
- You (admin) can read everyone's days, but can't change them.
- `scorecard_tract_kpis` gives per rep, per tract: doors, answer rate, connection rate, appointments per 100 doors and sit rate. A day with a blank number is left out of that rate (blank is not zero).
- Adding a rep later is the same as always: create their login (step 3) and add one row to `reps` with their email (step 4). The scorecard works for them right away.
- TurfScope shows these numbers by itself: **Scorecard here** on a tract card and **My scorecard by turf** in My stuff (you see everyone's), and My fit learns from them. The two sites never link to each other; they share this database.

## Step 4l: more admins
`supabase/012_more_admins.sql` makes Matt, Kai and Ash admins like Gio (already applied). Admins can undo anyone's entries and read every rep's KPI scorecard days, including reflections. To take it away from one person: `update public.reps set is_admin = false where name = 'Matt';`

## Step 4m: private reflections
`supabase/013_reflections_private.sql` keeps each rep's end-of-day reflections private. Admins still see every rep's scorecard numbers (through `scorecard_team_days()` and `scorecard_tract_kpis`), but a rep's five reflection answers come back blank unless that rep turns on **Share my reflections with admins** on their scorecard Week tab. Saved in `scorecard_prefs`, off by default.

## Step 4n: Christian joins
`supabase/014_add_christian.sql` adds Christian (closer and setter, gold on the map, not an admin). On the live project Christian was already added on Dec 12 through the GNS hub, so there is nothing to run there. His login works on TurfScope, the KPI scorecard and the GNS hub because his login email matches his rep row.

## Step 4o: deals cancelled and installed on the scorecard
`supabase/015_scorecard_cancel_install.sql` adds **Deals cancelled** and **Deals installed** to each scorecard day (logged on the day it happened; blank stays blank), and to the admin team view, the per-tract numbers and the Claude link. Reflections stay private as in 013. Already applied on the live project on Dec 11, so there is nothing to run there. Safe to run twice. Nothing is deleted.

## Step 4p: the door clicker
`supabase/016_scorecard_clicker.sql` stores each door tap from the scorecard's clicker page and adds them up into 9 of the day's numbers (doors, answered, connections, pitches, warm, callbacks, sets, warm to set, callback to set), plus `pitches_connected`. The phone sends taps through `log_taps(taps)`. The same tap sent twice counts once; undo lowers the count; Sunday taps are stored but not added up. A number a rep types wins over the taps (listed in `hand_edited`); clearing it goes back to the tap count. Every number already saved on older days is listed as typed, so the clicker never changes it. Sat, closed, cancelled, installed, commission, turf and reflections are never touched. Already applied on the live project on Dec 26, 2026, so there is nothing to run there. Safe to run twice. Nothing is deleted.

## Step 4q: three more scorecard numbers
`supabase/017_scorecard_more_numbers.sql` adds **Appointments canceled** (`appt_cancelled`: set, then canceled before they sat), **Cancel-outs** (`cancel_out`: deals cancelled for reasons outside the setter's and closer's control, separate from `cancelled`) and **Commission paid** (`commission_paid`, dollars) to each scorecard day, and to the admin team view and the Claude link. Old days get blanks; reflections stay private as in 013. Already applied on the live project on Dec 26, 2026, so there is nothing to run there. Safe to run twice. Nothing is deleted.

## Step 4r: door pins and turf cuts
`supabase/018_door_pins_and_turf_cuts.sql` adds two things.
- **Door pins.** Reps press and hold on a house and tap Not home, Not interested, Warm lead or Call back. Each tap is a row in `knocks` with the house's spot (`lat`, `lon`). The house key is the spot (`P 40.71234 -73.81234`), so a later tap on the same house replaces what the map shows, and every tap is kept. Door counts, the scoreboard and My fit count them like any knock.
- **Turf cuts.** A leader draws an area on the map and cuts it for a rep (`turf_cuts`, shown through `team_turf_cuts` with who it's for and who cut it). Leaders are TurfScope admins plus anyone the GNS hub made an owner or manager (`can_cut_turf()`, which reads the hub's `hub_role` if it's there). The whole team sees every cut; others get a heads-up there but can still knock. Removing a cut keeps it as history, stamped with who removed it. Nobody can delete one.

Already applied on the live project on Dec 26, 2026 (Gio typed "apply to live"), so there is nothing to run there. Safe to run twice. Nothing is deleted, and no existing row changes.

## Step 4s: Sunday on the scorecard
`supabase/019_scorecard_sunday.sql` lets a scorecard day be a Sunday (it was Monday to Saturday), and the clicker's add-up now counts Sunday taps. Sunday taps already stored are added up once when you run it. `scorecard_has_sunday()` tells the scorecard to show its Sunday tab. A Sunday belongs to the week that started the Monday before (weeks run Monday to Sunday).

Already applied on the live project on Dec 27, 2026 (Gio typed "apply to live"), so there is nothing to run there. Safe to run twice. Nothing is deleted, and no number anyone already saved changes.

## Step 4t: several outcomes at one door
`supabase/020_scorecard_tap_outcomes.sql` adds `outcomes` to `scorecard_taps`: every outcome tapped at one door, for example answered, connected, pitched, warm. `log_taps` stores it, and a resend of the same tap can update it. When a tap has the list, answered, connections and pitches count from it, so a door that was pitched and then became a warm lead also counts as a pitch. Taps without a list (every tap made before this) count exactly as before.

Already applied on the live project on Dec 27, 2026 (Gio typed "apply to live"), so there is nothing to run there. Safe to run twice. Nothing is deleted, and no number anyone already saved changes.

## Step 4u: VIONYX Phase 1
`supabase/021_vionyx_phase1.sql` is the database side of the scorecard's VIONYX button (said vs. did, plus one question a night).
- `vionyx_shots`: one shot per rep per day, the doors and sets they call that morning. It's written only through `save_vionyx_shot`. It locks once the day's first door tap is in, and a shot called after knocking started is marked late.
- `vionyx_question_picks`: which reflection box tonight's question is about (win, lost, objection or improve).
- `vionyx_settings`: one on/off switch. Any rep reads it; only admins change it. `vionyx_is_on()` reads it.
- `vionyx_team_week(week_of)`: admins only. Per rep and day: logged a day, called a shot, hit it. No targets and no words.

Shots and picks are private to each rep, with no admin exception. To hide the VIONYX button for everyone without deleting anything, run: `update vionyx_settings set enabled = false;` (`true` brings it back).

Already applied on the live project and the TEST project on Dec 27, 2026 (by the Vionyx V2 session), so there is nothing to run there. The file is what live ran, plus one `drop policy if exists` line so it's safe to run twice. Nothing is deleted, and no existing row changes.

## Connected tools on this database
- **KPI scorecard** (repo `Vionyxai/SL-KPI-SCORECARD`): daily numbers and reflections. Its tables and functions are the scorecard files here (011, 013, 015, 016, 017, 019, 020, 021).
- **GNS hub** (repo `Vionyxai/GNS-HUB`): the team schedule. Its own migrations (0001 onward) live in that repo, not here. They add hub-only tables and functions, and hub appointments (`source = 'hub'`) show on TurfScope's map once they have an address. Appointments TurfScope books keep `source = 'turfscope'`. Nobody deletes appointments; a cancel is a status.
- All three use the same logins: a login works once its email matches the rep's row (step 4).

## Step 5: connect the app
1. **Project Settings → API Keys** (or **API**). Copy:
   - **Project URL**, like `https://abcd1234.supabase.co`
   - the **publishable** key (`sb_publishable_…`, or the legacy **anon** key)
2. Send both to Claude, or put them in `config/supabase.json` yourself, then run `npm run app-config` and commit.
   - The app refuses the **secret / service_role** key if it's pasted by mistake. Never share that one.
3. Vercel redeploys on the commit. Open the site: a **Sign in** button appears top right.

## Step 6: set up each iPhone
1. Open the Vercel link in **Safari** (not Chrome, and not a link opened inside Messages or Gmail's built-in browser).
2. Tap **Share → Add to Home Screen → Add**. Use the green TurfScope icon from now on.
3. Open it, tap **Sign in**, and enter the email and password from step 3. Reps stay signed in; nobody has to log in every morning.
4. Tap the **locate** button (top right under +/−) and choose **Allow While Using App**.
   - If it was denied: Settings → Privacy & Security → Location Services → Safari Websites → While Using the App. Then reopen TurfScope.
5. Test it: tap the magnifier, search an address you know, tap **Set appointment here**, save, then open the dot and delete it.

Heads-up: the home-screen app and Safari keep separate logins. Sign in inside the home-screen app.

## Day to day

New reps: tap your name (or Sign in) → **Training: how to use TurfScope**. It walks through every part of the app on the phone, at their own pace.

- **Pick turf:** tap a tract → **Claim**. The map outlines it in your color with your name (Ash purple, Matt teal, Kai pink, Gio brown, Christian gold). **Finished** makes it dashed; **Avoid** makes it dark dotted; **Open** releases it. Any rep can change any area. "Undo last area change" takes back your own.
- **Doors:** count them in the KPI scorecard at the end of the day. (House-by-house walk lists and knock buttons were taken out in December 2026.)
- **Appointments:** search the address (magnifier); the map flies to the house and a small appointment tab opens (time and a note are optional, then **Save appointment**). Or use the pin button → **Appointment** to drop one at your location or anywhere you tap. Appointments are small dots in the booking rep's color (an amber ring means it needs an update); zoomed out, the ones in the same area merge into a number bubble you can tap to zoom in. By default you see **your own** appointments (pins, tract card counts, **My stuff** lists, **My results**, **Where I book most**); tap the **Team appts** chip in the header (or the Mine / Team switch at the top of My stuff) to see the whole team's. Target → Color the map by → **Appointments** shows the hot spots. No homeowner names or phone numbers in the note.
- **After an appointment:** tap its pin (or tap it in **My stuff**) and tap what happened: **Sat**, **Sat, didn't sign**, **Credit fail**, **Closed**, **Delayed** (pick the new time), **Canceled** or **Installed**. Add an optional note. Every change is stamped with your name, kept in the appointment's **History**, and can be undone. Past appointments with no outcome show under **My appointments that need an update** and as "N need update" on your name button. **My results** (or **Team results**) in My stuff shows the close rate.
- **Find an address:** tap the magnifier (top right of the map), type the house number, street and town (the ZIP helps), tap Search. One exact match flies there and opens that tract's card. Otherwise you get close matches marked **Exact match**, **Different house number** or **Street only**; pick the right one.
- **Area tags:** on a tract card, tap a suggestion ("+ Lots of dogs") or type your own (40 characters, no names or numbers). Everyone sees them with your name; × removes your own.
- **Notes:** on a tract card (area notes), or tap the **pin** button (top right, under locate) to drop a pin at your location or anywhere you tap. Everyone sees them right away.
- **My stuff:** tap your name, top right. It shows your appointments, results, scorecard by turf, claimed turf and the team's numbers today. The **Mine** button shows only your turf on the map.
- **No signal?** Keep going. Claims, notes and appointments save on the phone ("waiting to sync") and go up by themselves when signal returns. Signing out is blocked until everything has synced.
- Teammates' changes show up within about a minute, or right away when you reopen the app.

## Office side (Supabase dashboard)
- **All knocks:** Table Editor → `knocks`, or `latest_knocks` for one row per house (with address). **Export → CSV**.
- **Who has which turf:** `turf_status`. Full history: `turf_log`.
- **All notes and pins:** `team_notes`.
- **Scoreboard:** Table Editor → `rep_stats`.
- **Someone leaves:** `update public.reps set active = false where name = 'Cody';` removes their access right away and keeps their knock history.
- **Add a rep:** `insert into public.reps (name, email) values ('New Rep', 'new@example.com');`, then create their login (step 3). Also add them to `config/team.json` so the files stay in sync (`npm test` checks this).

## Good to know
- **Free plan pause:** Supabase pauses free projects after about a week with no activity. Daily knocking keeps it awake. If the team is off for a while, open the dashboard and click **Restore** before the next shift.
- **Changing statuses or follow-up choices:** they live in `config/team.json` and in the check rules in the SQL. Change both, since `npm test` fails if they drift apart, and apply the SQL change in the editor. Ask Claude to write the migration.
