# Changelog

What users notice, the newest version first. Versions before 0.1.80 were not public.

## 0.1.83

- The first, short AI tip for a finding (Enterprise) appears faster: the model is asked to think only briefly about it. Detailed answers,
  evaluations and task lists still take the time they need.
- SEO & speed: the headline names the weakest page only when a score is weak. In PDF reports of Enterprise the first page says that its scores are
  those of the start page.
- Load tests with TestBalloon Turbine: new locations Zurich and Querétaro (Mexico), as far as they are open to your account.
- The start dialog of every test uses the website you chose at the top of the page. The field for the website is gone from the dialog, and
  kinds of tests that do not work for this website are not offered.
- "Page list" in function tests: a checkbox takes screenshots or leaves them out. Every kind of function test says whether it takes pictures.
- The table of all runs shows the result with a traffic light: "Good", "Can be improved" or "Action needed". "Failed" is only for runs that did
  not finish.
- The log of a test is open from the start while the test runs. Once you close it, it stays closed.
- Accessibility and SEO & speed say so when only the sign-in page of your website could be checked, and what to do about it.
- References in the table of findings explain themselves with a click and lead to the official rule, for example WCAG 2.4.4.
- SEO & speed shows low findings and notes in the table right away. Your own choice is remembered for every area.
- Findings about pages that did not open appear in the language you chose.
- "Screens" says why a test that follows links has no pictures.
- A stored account belongs to one website and signs in there only. Where its website is not clear after the update, choose it in the
  settings under "Test accounts". Until then tests that open your pages run without this account, and saved tests that name it do
  not start.
- The link below every page leads straight to the registration for the beta of Enterprise.
- A test signs out its test accounts when it ends.
- The basic security check reads the protective headers also behind a redirect, so a page that must not be embedded is recognised.

## 0.1.82

- Our service for large load tests is now called TestBalloon Turbine, with its own symbol. Before, it was named "Load tests from our zones" or
  "load test engine". Your license key, settings and minutes stay as they are. Your own runner keeps its name.
- Load tests name the simulated users "virtual users (VU)", to tell them from real visitors. Minutes are counted as before.
- Load tests with TestBalloon Turbine: choose locations by three groups, Germany, the EU outside Germany and worldwide outside the
  EU, and combine them in one test. New: Falkenstein, Frankfurt, Paris, Milan, Zaragoza, Stockholm, London, Northern Virginia,
  Singapore, São Paulo, Cape Town, Mumbai, Tokyo and Sydney, as far as they are open to your account. Every location shows its provider.
- The map for the locations switches between Europe and the world. The list next to it can be searched by place, country or provider, and an
  info symbol tells which company runs the servers, where they are and which data goes there.
- The start dialog of a load test has a new look: three steps, and next to them always what is about to start, when the result is expected and
  how many minutes it uses at most. The locations are tiles below a larger map. They are named there once you have reached that step, or at once
  when you start a test again.
- A load test usually starts after about 2 minutes, the start dialog now says so. Before, it named 3 to 10 minutes.
- Once all locations of a load test are ready, the live view counts down the seconds until the load starts.
- Start dialog, schedules and weekly test offer only saved tests that fit the chosen website: its own ones and those without a fixed website.
  The server refuses a test of another website. A schedule or weekly test you saved earlier with such a test no longer starts and says so:
  open it and choose a test that fits.
- The maps of a load test, in the start dialog and in the live view, can be zoomed: with buttons, two fingers, Ctrl and the mouse wheel or the
  keyboard. The live view has the switch between Europe and the world too. Names appear at once and larger when you point at a location.
- In the dark appearance the maps show light land on a dark sea, so countries and names are easy to read.
- TestBalloon Turbine now names the locations, so new ones appear without an update of the dashboard.
- While a load test waits, a source without a server says "Waits for a free slot" instead of "being prepared".
- Load tests with TestBalloon Turbine can run for up to 120 minutes, as far as the limit of your account allows. The summary before the
  start names long times in minutes.
- Load tests with TestBalloon Turbine run for 5 to 120 minutes in steps of 5. As soon as the new rule starts, they run for at least
  5 minutes, from 301 users per source for at least 10. Saved durations in between are not changed, the start dialog offers the next step.
  The local load generator stays as it is, and so do small tests that use no minutes.
- A load test that you stop says how long it ran ("Stopped after 2:10 of 10:00 minutes") and keeps the values measured until then.
  You are charged to the end of the current 5-minute block, at least the minimum duration. Before the load begins, stopping is free.
- The live view of a load test shows clearly when the load begins: a box says "No load yet" and changes to "Here we go: the load test is
  running", with the time of the start. The browser tab says it too.
- A load test that the load service ended early because too many requests failed says so and after how many minutes.
- A load test has at least 3 users and runs for at least 60 seconds. Smaller values in saved settings are raised when you open them.
- Start dialog of a load test: choose between "Local load generator" and "TestBalloon Turbine". Below TestBalloon Turbine you see that it
  costs load test minutes and how many you have left.
- "Pages for the tests" moved from the settings to "Domains" in the menu at the top right: one list per website, each page with a switch. Pages that tests found are in the same list. A search,
  filters and actions for several pages (switch on, switch off, remove) help with long lists. A removed page stays away until you enter it again. The start page always belongs to the list, and the accounts moved to
  "Test accounts".
- Enterprise, "Find pages": searches public pages without an account and without a paired website, or signed in with a test account of the
  plugin or your own. Needs the runner of this version to follow links over the whole website.
- Enterprise, accounts for "Find pages" and for the pictures of all pages: only accounts that work are offered. Test accounts have to exist on
  the website (needs plugin 0.10.3 for Moodle or 0.4.3 for WordPress), your own ones are offered after "Check sign-in".
- "Domains" has a new look: one card per website with its proof, its plugin and its pages. A website without a proof shows the steps to get it.
- "General settings" is tidier: four groups on one page (website and tests, notices and AI, display and reports, dashboard and access). Every
  row says what it is for and what applies now, and opens with a click. The search hides groups without a match.
- "Set up test" in QA offers the page list right away. From there you see and change the list, and with Enterprise you find pages.
- Following links leaves out links with an action also when the website masks their address twice, as Moodle does for "Add to contacts".
- "Pages for the tests" follows a changed test account or pairing without a reload.
- Function test with the page list: when only the start page is switched on for the chosen domain, the start dialog says so and leads to the list.
- The button at the top of every area is called "Set up test", because it opens the settings first. The test starts with the last button there.
- On your own server, tests ask only the name server of the server for addresses, and a typing error in `TEST_NETWORKS` is reported by the
  installation right away.
- Security results name the protective headers that are missing, and explain the finding about the issuer of the certificate.
- Comparisons start with "At a glance": both traffic lights, what changed in one sentence, the values as bars, the response times of
  two load tests in one chart, and every function test by name.
- Findings in comparisons have the same names as on the result page, and the same finding on several pages is one entry.
- Comparisons of the basic security check show what was fixed and what is new.
- Accessibility tests also check what a page loads after its first display.
- A website that is down for a moment keeps its place among your proven domains. Before, one failed check took the proof away until
  somebody checked it again under "Domains". A test still starts only with a fresh proof.
- A website without a proof is grey and marked "Not verified" wherever you choose or see it. Where a test cannot start, the page says why
  and leads to "Domains". Earlier results stay readable.
- The start dialog says already when you choose a website that it does not answer at the moment, and how a website without a proof can be
  chosen.
- Enterprise, PDF reports: a clear first page on white paper with the verdict, the values with their traffic light and scale, what to do first and
  what was tested. Symbols and states also print when the browser leaves out backgrounds.
- Function tests show errors that the browser noted on the pages: failed server requests, missing files and script errors. A test that passed
  with such errors is yellow and says so. Before, it said that everything works.
- A function test that follows links names the pages that did not open, with the page that links to them, and is yellow then. Earlier runs show
  it too.
- Enterprise: the start dialog of a function test stays with the website you chose. Before, it moved to another one when yours had no plugin.
  Kinds of tests that need the plugin are offered only for websites that have it.
- The location search of load tests finds countries by their other common names, such as "UK" or "USA".

## 0.1.81

- PDF reports of security scans: the column with the finding is wide enough again, all columns fit the page.
- The runner is separated better from the tests it executes, the check of saved tests is stricter, and the dashboard reminds you to
  save only tests you trust.
- On your own server, tests reach public addresses only. **If you test a website in your own network, add that network to
  `TEST_NETWORKS` in `.env` and run `./testballoon.sh install` again**, see "Good to know" in the guide.
- Requests and uploaded results have limits for size, number and time.
- A corrected result without findings replaces the earlier findings of that run.
- PDF reports without findings of high or medium severity no longer show an empty table.
- The message about a test that is not allowed names every reason.
- A result says when a trace was too large to be kept.

## 0.1.80

First public version of the open source edition:

- Function tests with Playwright, accessibility tests with axe, SEO and loading time with Lighthouse
- A basic security check, monitoring, and small load tests with up to 100 users from your own server
- One automatic test per week and all results in one JSON file
- Installation with one script, updates with a backup and automatic rollback
- Interface in English and German
