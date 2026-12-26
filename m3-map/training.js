// TurfScope training: the lessons a rep goes through inside the app (Account → Training).
// Plain script: defines window.TurfTraining (npm test loads it too). Content only, plus small pure helpers.
//
// When a feature changes, update the lesson here (CLAUDE.md rule). Each step can point at a real control with
// `show` (a CSS selector for something on the main screen); "Show me" scrolls to it and rings it. npm test checks
// every `show` exists in index.html. `needs` says what has to happen first when the control isn't on screen:
// 'signin' (sign in first). No emojis anywhere.
(function (root) {
  'use strict';

  const lessons = [
    {
      id: 'start', title: 'Getting started', minutes: 1,
      steps: [
        { title: 'What TurfScope is', text: 'TurfScope helps you pick better turf. Every colored area on the map is a census tract (a neighborhood of a few hundred homes). It scores each one for heat pump sales and keeps track of what the team has done there.' },
        { title: 'Put it on your home screen', text: 'In Safari, tap Share, then Add to Home Screen. TurfScope then opens full screen like an app. Open it from that icon from now on.' },
        { title: 'Sign in', text: 'Tap Sign in at the top right and use the email and password Gio gave you. Once you\'re in, the button shows your name. Signing in turns on turf, notes and appointments.', show: '#acctBtn' },
        { title: 'Come back anytime', text: 'This training lives behind your name button at the top right (Training: how to use TurfScope). Your progress is saved on this phone.', show: '#acctBtn' },
      ],
    },
    {
      id: 'map', title: 'Reading the map', minutes: 1,
      steps: [
        { title: 'Colors are the TurfScore', text: 'Each tract is colored by its TurfScore from 0 to 100: red is weak, green is strong. The score mixes how many 1 to 4 family homes there are, heating fuel (oil scores best), older homes, homeowners, and extra incentives (DAC areas).', show: '.legend' },
        { title: 'Outlines are the utility', text: 'The outline color shows the electric utility: Con Edison, PSEG Long Island, or a village that runs its own electric (those homes may not get PSEG LI rebates). The key at the bottom shows which is which.', show: '.legend' },
        { title: 'Narrow it down', text: 'Use All / Con Ed / PSEG LI / Village to show one utility. DAC only shows Disadvantaged Community tracts, where incentives are higher. The Min score slider hides tracts below a score.', show: '#utilSeg' },
        { title: 'Tap a tract', text: 'Tap any colored area to open its card with all the details. Zoom with two fingers or the + and - buttons.' },
      ],
    },
    {
      id: 'card', title: 'The tract card', minutes: 2,
      steps: [
        { title: 'The big number', text: 'The top of the card shows the TurfScore, the county and tract number, the utility and badges like DAC or renter-heavy. If you\'re signed in, the next line is Your fit (see the My fit lesson).' },
        { title: 'The numbers', text: '1 to 4 unit homes, median income, home age, how many were built before 1980, owners vs renters, homeowner ages, house size, and heating fuel (oil, gas, electric). In NYC the home counts come from the tax roll, so they are exact.' },
        { title: 'Who lives here', text: 'Languages spoken at home (and how many speak limited English), where people were born, the neighborhood presidential vote, and how many households are retired. These are neighborhood numbers from the Census, never about one house.' },
        { title: 'Your scorecard numbers', text: 'If you logged days in this turf on the KPI Scorecard, the card shows Scorecard here: your days, doors, answer rate, connection rate, appointments per 100 doors and sit rate for this tract. Admins see each rep\'s line.', needs: 'signin' },
        { title: 'Why it scores what it does', text: 'The bars show each part of the score, so you can see whether a tract is strong because of oil heat, older homes, lots of homes, or incentives.' },
        { title: 'Financing-ready', text: 'High, Medium or Low compared with the rest of the turf. It is a stand-in for credit built from public mortgage records: how many applications get approved, how few are denied for credit, and how many owners have no mortgage. It is not anyone\'s credit score.' },
        { title: 'Street View and Aerial', text: 'Street View and Aerial open Google Maps at the tract (or at the address you searched), so you can see the actual houses and the block layout before you go.' },
      ],
    },
    {
      id: 'target', title: 'Target filters', minutes: 2,
      steps: [
        { title: 'Open Target', text: 'Tap Target to pick the kind of turf you want. Pick any mix. Nothing picked in a group means any.', show: '#targetBtn' },
        { title: 'Oil focus', text: 'Oil focus is one tap: PSEG Long Island tracts with lots of oil heat, colored by oil, with Best turf sorted by most oil.' },
        { title: 'The groups', text: 'Heating oil share, income, home age, homeowner age, house size, presidential vote, retired households, language at home, and Financing-ready. The Show button at the bottom tells you how many tracts match.' },
        { title: 'Clear it', text: 'Clear all resets every group. The Target button shows how many picks are on (Target 3).', show: '#targetBtn' },
      ],
    },
    {
      id: 'color', title: 'Color the map by', minutes: 1,
      steps: [
        { title: 'Four ways to color', text: 'In Target, under Color the map by: TurfScore (normal), Oil % (share of homes on oil), Appointments (where appointments were booked), and My fit (your own map, once you\'re signed in).', show: '#targetBtn' },
        { title: 'Read the legend', text: 'The legend at the bottom always says what the colors mean right now.', show: '.legend' },
      ],
    },
    {
      id: 'best', title: 'Best turf', minutes: 1,
      steps: [
        { title: 'The top 25', text: 'Best turf lists the 25 best tracts that match your filters. Tap one to fly there and open its card.', show: '#bestBtn' },
        { title: 'Sort it', text: 'Top score, Most oil, or For me (your My fit score). For me leaves out turf a teammate claimed or worked in the last two weeks; tap Include teammates\' turf to see it anyway.', show: '#bestBtn' },
      ],
    },
    {
      id: 'fit', title: 'My fit: your own turf map', minutes: 2,
      steps: [
        { title: 'What it learns', text: 'The doors you log in the KPI Scorecard and every appointment you book and close teach TurfScope which kinds of turf work for you: home age, income, oil, language, county and more. My fit is the TurfScore adjusted for you.', needs: 'signin' },
        { title: 'Learning at first', text: 'Until you have about 200 doors logged, My fit uses the team\'s pattern and says Learning. Keep logging your doors in the scorecard every day and it becomes yours.', needs: 'signin' },
        { title: 'See it', text: 'Target, Color the map by, My fit. The card shows Your fit with the reasons (for example + Before 1940 homes). Your name button, then What works for you, lists what works and what is harder for you.', show: '#targetBtn', needs: 'signin' },
        { title: 'Faded turf', text: 'On the My fit map, turf a teammate claimed or knocked in the last two weeks is faded and labeled with their name, so you don\'t double-knock.', needs: 'signin' },
      ],
    },
    {
      id: 'turf', title: 'Claiming and saving turf', minutes: 2,
      steps: [
        { title: 'Claim an area', text: 'Open a tract card and tap Claim. The map outlines it in your color with your name. Finished makes it dashed (every door done), Avoid makes it dark (skip for now), Open releases it. Any rep can change any area; Undo last area change takes back your own.', needs: 'signin' },
        { title: 'Heads up before stepping on toes', text: 'If a teammate claimed the area or knocked it in the last two weeks, TurfScope asks before you claim it. You can still go ahead.', needs: 'signin' },
        { title: 'Save it for later', text: 'On the card, Save turf with Today, Tomorrow, This week, a date, or no date. It goes on your Saved list without claiming it.', needs: 'signin' },
        { title: 'Your lists', text: 'Saved shows your saved turf (or the team\'s), split into Working and Queued. Tap one to open it. Mine shows only the areas you claimed.', show: '#savedBtn', needs: 'signin' },
      ],
    },
    {
      id: 'tags', title: 'Area tags and notes', minutes: 1,
      steps: [
        { title: 'Tags', text: 'On a tract card, add short tags like Good weekend turf or Bring a Spanish speaker. Everyone sees them. Tap the x on your own tag to remove it.', needs: 'signin' },
        { title: 'Area notes', text: 'Area notes are for the team: HOA rules, block parties, gated streets. Never put homeowner names, phone numbers or emails in notes or tags; the app refuses them.', needs: 'signin' },
      ],
    },
    {
      id: 'search', title: 'Finding an address', minutes: 1,
      steps: [
        { title: 'Search', text: 'Tap the magnifier and type the house number, street and town (you can paste an address from Apple Maps). Adding the ZIP helps.', show: '#searchBtn' },
        { title: 'Exact or close', text: 'When there is one exact match, the map flies to the house (a red dot). When there isn\'t, you get a short list of close matches, each marked Exact match, Different house number, or Street only. Pick the right one; it never jumps to a different house on its own.' },
        { title: 'Mark it or book it', text: 'At the house, a small tab opens under the map. Mark this door has the four door buttons (Not home, Not interested, Warm lead, Call back). Or book it: pick the time, add a note if you want, and tap Save appointment. The appointment keeps the address you typed. Tract details opens the full card, which also has Set appointment here.', needs: 'signin' },
        { title: 'If search isn\'t answering', text: 'Search asks several address services in turn. If it says the address services aren\'t answering, your phone is fine: try again in a minute, or use the pin button to tap the spot yourself. No signal only shows when your phone is really offline.' },
      ],
    },
    {
      id: 'doors', title: 'Door pins', minutes: 2,
      steps: [
        { title: 'Press and hold a house', text: 'Zoom in and press and hold on a house. A small tab opens with four buttons: Not home, Not interested, Warm lead and Call back. One tap saves it for the whole team, stamped with your name.', needs: 'signin' },
        { title: 'The address', text: 'The top of the tab shows the house\'s address, found from the spot. Tap Copy to paste it into a text, a note or the scorecard. If it is wrong or missing, type it in; it saves with your next tap.', needs: 'signin' },
        { title: 'Call back', text: 'Tap Call back, pick when if you know (After 5pm, Weekend, Owner not home, Wants info first), then tap Save call back.', needs: 'signin' },
        { title: 'Update a door', text: 'Next time, press the same house again or tap its dot. The tab opens that door and shows what it is now and who tapped it. Your new tap replaces it on the map.', needs: 'signin' },
        { title: 'Wrong door or wrong button', text: 'Tap Undo in the message right away, or open the door and tap Undo my tap (wrong door or wrong button). If you were the only one to tap it, the pin comes off the map. My doors today also lists today\'s taps with Undo. You can undo only your own taps (admins: anyone\'s).', needs: 'signin' },
        { title: 'Notes on a home', text: 'The tab has a note box above the buttons. Type what the team should know (Back Saturday, both owners home), then tap the button: the note saves with your tap. On a home already marked, Save note only adds a note without changing it. Notes on this home lists them all. No homeowner names, phone numbers or emails; the app refuses them.', needs: 'signin' },
        { title: 'From search', text: 'Search an address: the tab at the house has the same four buttons, above the appointment.', show: '#searchBtn', needs: 'signin' },
        { title: 'The dots', text: 'Gray is Not home, red Not interested, amber Warm lead, blue Call back, green Booked. Dots show when you zoom in close, for the last 30 days, for the whole team, so nobody knocks the same door twice.', needs: 'signin' },
        { title: 'Your day', text: 'Your name button, My doors today: how many doors you pinned today for each button, today\'s taps with Undo, and your call backs and warm leads. Tap one to go straight to that door.', show: '#acctBtn', needs: 'signin' },
      ],
    },
    {
      id: 'cuts', title: 'Turf cut for you', minutes: 1,
      steps: [
        { title: 'What it is', text: 'A leader (an admin or a manager) can cut turf for you: a dashed outline in your color, labeled Cut for you by the leader who cut it.', needs: 'signin' },
        { title: 'Find yours', text: 'Your name button, My turf: turf cut for you is listed first, with who cut it and when. Tap it to go there.', show: '#acctBtn', needs: 'signin' },
        { title: 'Someone else\'s cut', text: 'Turf cut for a teammate shows their name (Cut for Christian by Gio). You can still knock there, but you get a heads up first. Tap the label for the details.', needs: 'signin' },
      ],
    },
    {
      id: 'pins', title: 'Pins', minutes: 1,
      steps: [
        { title: 'Drop a pin', text: 'Tap the pin button, choose Note or Appointment, then At my location or Tap a spot on the map.', show: '#pinBtn', needs: 'signin' },
        { title: 'Read and remove', text: 'Note pins are round, in the rep\'s color. Tap one to read it or walk there. You can delete your own.', needs: 'signin' },
      ],
    },
    {
      id: 'appts', title: 'Appointments', minutes: 3,
      steps: [
        { title: 'Pin one', text: 'Fastest: search the address and use the appointment tab that opens at the house. Or use the pin button, choose Appointment, then At my location or Tap a spot on the map.', show: '#searchBtn', needs: 'signin' },
        { title: 'On the map', text: 'Each appointment is a small dot in the booking rep\'s color. Zoomed out, the dots in one area merge into a number bubble; tap it to zoom in. An amber ring means it needs an update.', needs: 'signin' },
        { title: 'Yours or the team\'s', text: 'By default you see only your own appointments. Tap Team appts in the header to see the whole team\'s, and tap again to go back.', show: '#teamApptBtn', needs: 'signin' },
        { title: 'After the appointment', text: 'Tap the dot and tap what happened: Sat, Sat didn\'t sign, Credit fail, Closed, Delayed (pick the new time), Canceled, or Installed. Add a note if you want.', needs: 'signin' },
        { title: 'History and undo', text: 'Every change is stamped with who made it and kept in History. Undo takes back your own change.', needs: 'signin' },
        { title: 'Needs an update', text: 'When an appointment\'s time has passed with no outcome, your name button shows how many need an update. Keep them current; it is what teaches My fit.', show: '#acctBtn', needs: 'signin' },
      ],
    },
    {
      id: 'mystuff', title: 'My stuff', minutes: 1,
      steps: [
        { title: 'Open it', text: 'Tap your name at the top right.', show: '#acctBtn', needs: 'signin' },
        { title: 'What\'s inside', text: 'My doors today, Turf cuts (leaders), Appointments (Mine or Team) that need an update and upcoming ones, My results with close rates, Where I book most, My scorecard by turf (from the KPI Scorecard), What works for you, My turf (with turf cut for you), and Team today (the scoreboard).', needs: 'signin' },
      ],
    },
    {
      id: 'scorecard', title: 'The KPI Scorecard', minutes: 3,
      steps: [
        { title: 'What it is', text: 'The KPI Scorecard is the setters\' daily numbers app. It is a separate website your team admin gives you. You use it on its own, at the end of each work day (Monday to Saturday). TurfScope and the scorecard are not linked buttons; they are connected by the data.' },
        { title: 'Why it matters', text: 'TurfScope helps you pick turf. The scorecard tracks what happened at the doors: how many answered, talked, heard the pitch and set. Put together, they show which turf works for you at every step, not just where appointments landed. Later this becomes your history in the TurfScope CRM.' },
        { title: 'How they connect', text: 'Sign in to the scorecard with your TurfScope email and password. For each day, pick the turf you worked: your saved TurfScope turf shows first, or find it by zip code. Your numbers save into the same database as TurfScope, so they show up in TurfScope by themselves.' },
        { title: 'What you enter each day', text: 'Doors knocked, doors answered, connections, pitches, appointments set, warm leads and how many of them set, callbacks and how many of them set, appointments sat, deals closed, and your commission. Leave a box blank if you don\'t know; blank is not zero.' },
        { title: 'What it shows you', text: 'Your rates: door answer, connection, pitch, appointment set, warm lead set, callback set, sit and close rate, each with a good or needs-work range and a tip. It flags numbers that don\'t add up (more answers than doors). The Week tab has totals, the door-to-close funnel and how you compare to last week.' },
        { title: 'End-of-day reflection', text: 'Five questions: biggest win, where you lost prospects, the top objection, warm leads to follow up tomorrow, and one thing to improve. No homeowner names, phone numbers or emails.' },
        { title: 'Who can see it', text: 'Only you can see and change your days. Admins (Gio, Matt, Kai and Ash) see your numbers on the Team tab but can\'t change them. Your reflections are private: admins only see them if you turn on Share my reflections with admins on your Week tab, and you can turn it off anytime. Claude access is a separate private link, off unless you turn it on.' },
        { title: 'Where it shows in TurfScope', text: 'Open a tract you worked: the card shows Scorecard here with your days, doors and rates for that turf. Your name button shows My scorecard by turf, best turf first. And My fit learns from your scorecard numbers too, so your own map gets sharper the more days you log.', show: '#acctBtn', needs: 'signin' },
      ],
    },
    {
      id: 'street', title: 'On the street', minutes: 1,
      steps: [
        { title: 'Follow me', text: 'The location button shows you as a blue dot and follows you. A box shows which tract you are standing in; tap it for the card. Tap again to stop. Your location never leaves the phone.', show: '#locateBtn' },
        { title: 'Look around', text: 'Tap the eye button, then tap any spot on the map to open Street View there.', show: '#lookBtn' },
        { title: 'No signal', text: 'Notes, claims and appointments save on the phone first and go up as soon as you have signal. Your name button shows how many are waiting to sync.', needs: 'signin' },
        { title: 'Signing out', text: 'Your name button, then Sign out. Do this on a shared phone.', needs: 'signin' },
      ],
    },
    {
      id: 'leaders', title: 'For leaders', minutes: 2, leaders: true,
      steps: [
        { title: 'See the whole team', text: 'Team appts and the Team switch in My stuff show everyone\'s appointments. Saved, then Team shows everyone\'s saved turf.', show: '#teamApptBtn', needs: 'signin' },
        { title: 'View as a rep', text: 'Target, Color the map by, My fit, then Whose fit map: pick any rep to see their map and recommend turf that suits them.', show: '#targetBtn', needs: 'signin' },
        { title: 'Admin undo', text: 'Admins (Gio, Matt, Kai and Ash) can undo anyone\'s area change, note, tag or appointment update.', needs: 'signin' },
        { title: 'Team scorecard', text: 'As admin you see every rep\'s KPI Scorecard numbers in TurfScope: one line per rep on each tract card, and Team scorecard by turf under your name button. The scorecard site\'s own Team tab has the weekly view and downloads.', needs: 'signin' },
        { title: 'Cut turf for a rep', text: 'Admins and managers: your name button, Cut turf for a rep. Tap the corners around the blocks in order, tap Done, pick the rep, add a name if you want, and Save. Tap the label on the map, then Remove cut, to take it off (it stays in the history).', show: '#acctBtn', needs: 'signin' },
        { title: 'Where the team books', text: 'Color the map by Appointments with Team on shows the hot spots. My stuff, Where the team books most ranks tracts by closes.', needs: 'signin' },
      ],
    },
  ];

  // Progress: done is a list of finished lesson ids. next = the first lesson not done yet (null when all done).
  function summary(done) {
    const set = new Set(done || []);
    const ids = lessons.map((l) => l.id);
    const count = ids.filter((id) => set.has(id)).length;
    return { done: count, total: ids.length, next: ids.find((id) => !set.has(id)) || null, minutes: lessons.reduce((s, l) => s + l.minutes, 0) };
  }

  root.TurfTraining = { lessons, summary };
})(typeof window !== 'undefined' ? window : globalThis);
