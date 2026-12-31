# ATS export bot (Mac mini)

Status: script built and tested, one real export made from Brian's laptop, and the alert is live (#518, 2026-12-22). The mini is not started. Temporary, until Sellercloud can schedule this export.

## Goal

SkuStack's all-bins export runs by itself at 12 PM and 8 PM ET, Monday to Friday, so the Hub's ATS page (ATS FG and ATS
Processing) is current by about 12:06 and 8:06. Jessica's morning export stays as it is.

## Done means

1. Six scheduled runs in a row (three weekdays) reach the Hub with nobody touching anything.
2. Each run makes exactly one export, covering RM1-Wholesale and AD1.
3. When a run is missed for any reason (Mac asleep, signed out, SkuStack changed), Brian's phone says so within 35 minutes.
4. No password is stored anywhere: not in the script, the repo or the Hub.

## Why a browser on the Mac mini

| Option | Verdict |
|---|---|
| Hub starts the export through Sellercloud's API | Not possible. The API can list and download export jobs but has no call that starts this one. |
| Hub calls the private addresses SkuStack's own page uses | No. Undocumented, and the Hub would have to hold a person's login. |
| Claude scheduled task that clicks through Chrome | Works, but uses Claude usage twice a day and needs the Claude app open. Good fallback. |
| **Small script with its own Chrome window on the mini** | **Chosen.** Same clicks every time, no running cost, and the sign-in stays on Brian's own machine. |

## How a run works

1. The mini's own scheduler (launchd) starts the script at 12:00 and 20:00, Monday to Friday. The
   script checks the day and time itself too: macOS runs a missed start when the Mac wakes, which could be a Saturday.
   It skips a slot that is more than 90 minutes old.
2. It opens SkuStack › Bins › Product Warehouse Bins, filtered to RM1-Wholesale and AD1.
3. It checks before it clicks. It stops if any of these is wrong:
   - it is signed in, and both warehouses show in the filter
   - the page lists at least 4,000 rows
   - "Select all N items" and "N selected" match the page's own total
4. It clicks Export To Excel once, and waits for SkuStack's "Job # …" message.
5. It writes one line to a log, closes Chrome, and is done in about a minute.
6. The Hub's normal check (:05, :20, :35, :50) picks the job up. Nothing in the Hub's import changes.

**If something is wrong before the export click,** it saves a screenshot and tries again 10 minutes later, twice at most.
**After the export click** it never clicks again, even if no message appears.
The only button it can press that does anything is Export To Excel, which changes no stock.

## Missed-run alert (in the Hub, not on the mini)

A mini that is off cannot report itself, so the Hub watches. At 12:35 and 8:35 PM on weekdays, right after its normal check, it
looks for an export of every bin that finished since noon or 8 PM. If there is none, superusers get a phone notification:
"The 12 PM ATS export didn't arrive." Tapping it opens the ATS page.

- The racks-only morning export never counts, whenever it is run.
- If the export came but was held back, or the Hub couldn't reach Sellercloud, the notification says that instead.
- **It starts watching with the first export that arrives on time, and stops after three misses in a row.** So it is quiet until
  the mini is set up and after the bot is retired, with nothing to switch. It also means the mini's very first scheduled run is
  not watched: check that one by eye.

## Steps

Parts 1 and 2 don't depend on each other.

**Part 1: the script (Claude, from the laptop)**
- [x] Write it (`ats-bot/`), with a pretend SkuStack page to test each way it can go wrong: signed out, one warehouse missing, counts that
      don't match, no Export button, no job message.
- [x] Practice run on real SkuStack that stops just before the export click.
- [x] One real run from the laptop (about 8 seconds); confirm the Hub shows the new time.

**Part 2: the alert (Claude builds, Brian deploys the worker)**
- [x] Add the check to the existing ATS schedule, with tests for: ran, missed, late, three misses, clock changes.
- [x] PR, worker deploy, merge (#518).

**Part 3: the mini (Brian, at the mini)**
- [ ] System Settings › Energy: prevent sleep when the display is off; start up after a power failure.
- [ ] Time zone set to Eastern, Chrome installed, and the Mac left logged in (a locked screen is fine).
- [ ] Run `bash ats-bot/setup.sh` from a copy of the Hub repo. It installs what the script needs and the weekday start times.
- [ ] Sign in to SkuStack once, in the Chrome window that `node ~/ats-bot/bot.mjs signin` opens. Claude never sees or types the password.
- [ ] One practice run and one real run. Then look at the ATS page after the first scheduled run: that one turns the alert on.

**Part 4: prove it**
- [ ] Switch the schedule off for one run and confirm the alert arrives.
- [ ] Six clean scheduled runs, then mark it live.

## Not known until tested

1. **How long SkuStack stays signed in.** If it signs out daily, the bot isn't worth it, and a person should run the export.
2. ~~Whether a second sign-in signs the first one out.~~ It doesn't: the bot's window and everyday Chrome were both signed in.
3. **Whether SkuStack asks for a code on a new computer.** That only matters if it asks again later.

A practice run from the laptop the next day answers 1 before anyone sets up the mini: `node ats-bot/bot.mjs practice`.

## Defaults unless Brian says otherwise

1. Monday to Friday only (Brian, 2026-12-22). Holidays are not skipped.
2. Brian's own SkuStack login. If the bot is still needed after two weeks, ask the admin for a separate login that can only
   see Product Warehouse Bins.
3. The script lives in the Hub repo. It holds no login, customer names or figures, because the repo is public.
4. No 6 AM run. It is easy to add, and would give ATS Processing a morning update too.

## Turning it off

`bash ats-bot/setup.sh uninstall` on the mini removes the schedule and the saved sign-in. The Hub needs no change.
