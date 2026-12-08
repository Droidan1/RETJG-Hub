# Problem Reports — Phase 3 build plan

2026-12-08 · Brian Howard · Line numbers are `main` at 4ea9020. Builds on Phase 1 ([problem-reports.md](problem-reports.md))
and Phase 2 ([problem-reports-phase-2.md](problem-reports-phase-2.md)), both live; changes none of their rules unless
it says so. Revised the same day after a fresh-eyes review against the code; what changed is at the bottom.

## Why

- **A screen that won't scroll, or a tap that does nothing, throws no error,** so today it only reaches Brian if
  someone sends Report a problem.
  - The Android report of the Weekly Retail Summary "getting stuck" was exactly this: a vertical swipe captured by a
    sideways-scrolling table (memory: android-pwa-scroll-and-photo-upload).
  - The page has had leaked scroll locks: the hourly overlay sets `body.style.overflow = 'hidden'` (`index.html:15022`),
    and `navigateToPage` clears a leaked one only on the next page change (`15267`).
- **A noisy kind clutters the list.** Store Wi-Fi drops (`live-sales → no response`) are the likely first. Brian has no
  way to say "I know about this one". After 30 quiet days a kind is forgotten and, if it can push, pushes again.

## Goal

1. hubLog notices four stuck-screen cases and records them as steps; a clear case becomes a report shown as **Stuck
   screen**. Stuck screens **never push** and have **their own cap**, so a misfiring detector can't use up the pushes
   or crowd out real crash reports. The four cases:
   - a swipe or wheel on the page that should have scrolled it but didn't
   - a vertical swipe that scrolled sideways
   - repeated taps on one control that changed nothing on screen
   - taps caught by an invisible layer lying over a control
2. Brian can **mute a kind** from the Admin list.
   - Its reports are hidden by default ("Show muted" brings them back), and it never pushes again.
   - It stays muted until he unmutes it. Reports are still stored.

## Done when

**Stuck-screen hints (page)**
- [ ] **Dead swipe:** a one-finger vertical swipe (`|dy| ≥ 40 px`, `|dy| ≥ 2·|dx|`), or a wheel turn, that should
      have scrolled but moved nothing adds a step: `stuck: swipe didn't scroll <where>`.
      - **Reason**, when one applies: `(page scroll locked)` for computed `overflow-y: hidden` on `html` or `body`, or
        `(touch-action none on #id)`.
      - **"Should have"** means the nearest true vertical scroller had room in the swipe's direction. A true vertical
        scroller has computed `overflow-y` `auto`/`scroll` and `scrollHeight > clientHeight + 1`, or is the document.
      - **"Moved"** is any vertical scroll event during the gesture, or a change in `visualViewport.pageTop` (a pan
        while pinch-zoomed).
- [ ] **Sideways capture:** a vertical swipe that scrolled an ancestor sideways instead adds `stuck: vertical swipe
      scrolled sideways in <where>`. That's Android's direction lock, as on the Weekly Retail Summary.
- [ ] **Rapid taps:** five taps on **the same element** within 4 s, with **nothing changed on screen** since the
      first and no worker call started, adds `stuck: tapped <label> repeatedly`.
      - "Nothing changed" is a MutationObserver flag, started at the 2nd tap and stopped when the count resets.
      - So +/− steppers (Backroom `data-bk-step`, `mosBump()`), which change a number each tap, never count.
- [ ] **Invisible layer:** a tap where `document.elementsFromPoint` shows that the topmost element paints nothing and
      a control lies under it adds `stuck: an invisible layer <where> is over <control label>`.
      - Painting nothing means opacity under 0.1, or a transparent background with no image, no border, and no text.
      - The check walks down from the top; a painted layer reached before any control ends it with nothing to report.
      - So a dark viewer (Bin Dump's lightbox, whose `#bd-lb-stage` is transparent over a dark panel) and visible scrims
        (the sidebar overlay, `rgba(0,0,0,0.4)` at `index.html:962`) never count.
- [ ] **Never counted:**
      - a gesture inside a `position: fixed` element, an `[aria-modal="true"]` or `[role="dialog"]` (a modal locks the
        page on purpose)
      - a gesture whose `touchmove` or `wheel` was `defaultPrevented` (the swipe-back edge, the lightbox's pan and zoom)
      - a `ctrlKey` wheel (a trackpad pinch)
      - more than one finger
      - a swipe toward an edge with no room (pull-to-refresh, `overscroll-behavior: none` at `index.html:796`)
- [ ] `<where>` is `page`, the scroller's id, or the nearest ancestor id. **Every digit in a stuck step or message is
      masked to `#`**, because ids here carry record numbers (`sr-detail-${…}` at `16053`, `ps-rq-${…}` at `32079`,
      `lh-cd-${…}` at `44280`). The same masking now applies to Phase 2 tap labels.
- [ ] **A clear case becomes a report,** kind `error`, message beginning `Stuck: `, no numbers (the count goes in
      `count`):
      - 4 dead swipes in 20 s
      - 2 sideways captures in 20 s
      - one rapid-tap case
      - 3 invisible-layer taps in 20 s

      Stuck reports have **their own cap: 3 an hour per open app.** They don't use the 10 for crashes and server calls.
- [ ] **Stuck kinds never push.** The worker treats a message starting `Stuck: ` like `no response`.
- [ ] **In the Admin list:** a stuck report is tagged **Stuck screen** (amber), not **Crash**. The kind filter gains
      **Stuck screens**, and **Crashes** leaves them out.
- [ ] **Scrolling isn't slowed.** `touchstart` keeps only the point, time, target, `scrollY` and
      `visualViewport.pageTop`. A passive, capture-phase `scroll` listener notes which scroller moved. Style reads
      (`getComputedStyle`, layout sizes) happen only at `touchend`, and only for a swipe of 40 px or more after which
      nothing moved. That matters because the swipe-back handler's `touchmove` is not passive (`index.html:47087`).

**Mute a kind (worker, migration, page)**
- [ ] A report's detail row (not a note, which isn't a kind) has **Mute this kind** for the superuser, behind a
      confirm, and **Unmute** for a muted one.
- [ ] The request names a **report id**. The worker reads that report, refuses a `user` note, and works out the
      fingerprint, kind and sample itself; nothing about the kind is taken from the request.
- [ ] A muted kind never pushes, and the daily purge never forgets it.
- [ ] Muting covers both Phase 1's message form and Phase 2's (with and without ` in <function>`).
- [ ] The list hides muted reports **before** its 500-row limit, unless **Show muted** is on, and says how many it hid.
- [ ] A **Muted kinds** panel lists each one (sample, kind, when muted, last seen) with **Unmute**.
- [ ] A kind seen only signed out can be muted.
- [ ] Only a signed-in superuser can mute or unmute.
- [ ] `npm test` passes; the browser checks pass in both themes.

## What it still can't see

- **A stuck screen that isn't scrolling or tapping.** A spinner that never ends, or a frozen main thread, are later
  phases. A frozen thread can't run hubLog anyway.
- **Android's direction lock itself.** Emulated input can't reproduce it (memory). The sideways hint catches its
  effect; only a real phone confirms it.

## Design

### 1. Stuck-screen hints (hubLog, the first script on the page)

**Gesture state.** All listeners are passive and on `document`, capture phase, except the two that read
`defaultPrevented`: they listen on `window` in the bubble phase, after every page handler has run.
- **On `touchstart`** with one finger, it keeps the point, time, target, `scrollY` and `visualViewport.pageTop`, and
  clears the "moved" record. Nothing else.
- **On `scroll`** (capture), it notes whether the element (or the document) that scrolled moved vertically or
  sideways, and which one it was.
- **On `touchmove`** (window, bubble), if `defaultPrevented`, it marks the gesture as handled by the page.
- **On `touchend`:** a vertical swipe that the page didn't handle and that isn't in a fixed or modal ancestor is
  judged:
  1. **Moved vertically**, or `visualViewport.pageTop` changed: fine. That resets the dead-swipe count.
  2. **Moved only sideways:** `stuck: vertical swipe scrolled sideways in <where>`.
  3. **Moved nothing:** now, and only now, it reads styles. If the nearest true vertical scroller had room in the
     swipe's direction: `stuck: swipe didn't scroll <where>`, with the reason (`page scroll locked`, `touch-action none
     on #id`, or `inside a sideways scroller #id` when the touch began in one). If there was no room, nothing.
- **A second check 250 ms after `touchend`** catches momentum scrolling that hadn't started yet.

**Wheel (desktop).** Deltas are summed per 300 ms pause and judged the same way. A `ctrlKey` (pinch) or
`defaultPrevented` wheel is ignored, and sideways-only deltas are ignored.

**Rapid taps.** These are counted per element (a `WeakRef` to the last tapped element), apart from the step
collapsing.
- At the 2nd tap on the same element, a `MutationObserver` on `document.body` (subtree, child list, attributes,
  character data) starts and sets a "changed" flag.
- A worker call starting (in the fetch wrapper) sets the same flag.
- The 5th tap within 4 s of the 1st, with the flag still unset, adds the step.
- Any other tap, a changed flag, or 4 s passing resets the count and stops the observer.

**Invisible layer.** On a tap with no control under the tapped element, it walks `elementsFromPoint(x, y)` from the
top:
- it skips elements that paint nothing
- it stops at the first one that paints
- it reports only if it reaches a control first

The label is the control's Phase 2 code name; `<where>` is the topmost element's id, or its nearest ancestor id.

**Reports.**

| Case | Threshold | Message |
|---|---|---|
| dead swipes | 4 in 20 s | `Stuck: swipe didn't scroll page (page scroll locked)` |
| sideways capture | 2 in 20 s | `Stuck: vertical swipe scrolled sideways in #<id>` |
| rapid taps | 5 in 4 s, nothing changed | `Stuck: tapped data-print=portrait repeatedly` |
| invisible layer | 3 in 20 s | `Stuck: an invisible layer #<id> is over #<control>` |

- **Kind `error`.** A new kind would mean rebuilding the table: migration-103 has `CHECK (kind IN …)`, and a D1 table
  rebuild cascades deletes (memory: d1-table-rebuild-cascade).
- **Digits masked** to `#` in the message.
- **Sent through `report()`,** so it gets the collapsing and offline hold. It checks a **separate counter, `MAX_STUCK =
  3` an hour**, not `MAX_AUTO`.
- **The worker never pushes `Stuck: ` kinds:** `problemAfterStore`'s candidate test (`worker.js:11253`) gains that
  prefix beside `no response` / `timed out`.

**Digit masking for Phase 2 tap labels too.** `tapLabel` masks digits in the id and nearest-id parts (`#sr-detail-#`),
so a record number never sits in a step. It keeps the 1–2 digit `data-*` values (Sign Studio's steps), which are
code. This is a small change to Phase 2's privacy rule, stated here.

### 2. Mute a kind

**Migration-106** (next free number at build time): `ALTER TABLE problem_kinds ADD COLUMN muted_at TEXT` and
`ADD COLUMN muted_by TEXT` (a user id). Additive.

**Worker:**
- **The action:** `POST ?action=problem-kind-mute` `{ id, mute: true|false }`, signed-in superuser only
  (`SUPERUSER_ONLY`).
  - It reads `problem_reports` row `id` and refuses a missing row or a `user` note.
  - It computes the fingerprint with `problemFingerprint` (`worker.js:11227`) and the Phase 1 base (without
    ` in <function>`, the rule at `11267`).
  - It runs `problemSeedKinds` first: a mute row in an empty `problem_kinds` would stop the seed ever running
    (`11235`).
  - It upserts **both fingerprints** (`INSERT … ON CONFLICT(fingerprint) DO UPDATE SET muted_at, muted_by`), with
    `kind`, `sample`, `first_seen` and `last_seen` from the report (NOT NULL since migration-104).
  - Unmute clears both.
  - Classified in `BUSINESS_AGNOSTIC_ACTIONS` (`worker.js:5786`), not in `NON_FINANCIAL_ACTIONS` (a superuser is a
    financial user).
- **The list** (`handleProblemReports`, `11295`). Fingerprints live in JS (a regex strip), not on report rows, and D1
  has no regex replace, so:
  1. Read the muted fingerprints (one query).
  2. Read `DISTINCT kind, message` for the range and filters, and fingerprint each in JS. The pairs whose fingerprint
     or base is muted are the muted pairs.
  3. With `muted=hide` (the default), the main query adds
     `p.kind || '|' || p.message NOT IN (SELECT value FROM json_each(?))`, one parameter holding the muted pairs as a
     JSON array. That respects D1's 100-parameter limit (memory), and the 500 limit applies after it.
  4. `mutedHidden` counts with the opposite condition.
  5. Each report gets `muted`; the response gets `mutedKinds`: fingerprint, kind, sample, muted at, last seen, seen.
- **The kind filter** gains `kind=stuck`: `kind = 'error' AND message LIKE 'Stuck: %'`. `kind=error` adds
  `AND message NOT LIKE 'Stuck: %'`.
- **The push:** the kinds upsert in `problemAfterStore` returns `muted_at` with `seen`; a muted kind is never a
  candidate (a muted base counts too). The purge (`11327`) deletes only kinds that are idle **and not muted**.

**Page (Admin › Hub › Problem reports):**
- The detail row (`prbDetail`, `index.html:28644`) gains **Mute this kind** / **Unmute**, sent with the report's `id`,
  behind `uiConfirm`: "Mute this kind? It won't push again, and its reports are hidden unless Show muted is on."
- The bar gains **Show muted** (an `ad-seg`-style toggle); the status line says "N reports of muted kinds hidden".
- **Muted kinds** (count) opens a panel with **Unmute** for each.
- The kind select (`index.html:9125`) gains **Stuck screens**; a stuck report is tagged **Stuck screen** (amber).
- Colours are the `--ad-*` tokens; both themes; contrast ≥ 4.5:1; DESIGN.md §4.8's traps checked.

## Privacy rules (additions)

- **A stuck-screen step or report holds** only code names (ids, slugs, function names) with every digit masked, and
  reasons from a fixed list. Never text from the screen, a coordinate, or a scroll position.
- **Tap labels (Phase 2) mask digits** in ids too.
- **Muting stores** the superuser's user id and a time on the kind; it reveals nothing new.

## Tests (each must fail before the change)

**`scripts/test-problem-reports-2.mjs`** (worker):
- **Muting by report id:**
  - by the superuser
  - admin, manager, associate, the snapshot secret and signed out are refused
  - a `user` note is refused
  - a missing id is refused
- **Muting covers both message forms:** a Phase 1 row (no ` in fn`) and a Phase 2 row of the same crash are both
  hidden.
- **A muted kind never pushes:** after muting, a report of it is never a push candidate and takes no slot of the 6;
  muting an unseen kind and then reporting it pushes nothing.
- **The purge** keeps a muted kind idle 31 days and drops an unmuted one.
- **Muting into an empty `problem_kinds`** still seeds it, so old kinds aren't pushed as new afterwards.
- **A kind seen only signed out** can be muted.
- **The list:**
  - hides muted reports by default and counts them in `mutedHidden`
  - `muted=show` returns them with `muted: true`
  - `mutedKinds` lists them
  - 600 muted rows don't push 3 real ones past the 500 limit
- **The kind filter:** `kind=stuck` returns only stuck reports; `kind=error` leaves them out.
- **A `Stuck: ` kind never pushes,** even when new.
- **Gate lists:** `problem-kind-mute` is in `BUSINESS_AGNOSTIC_ACTIONS` and not in `NON_FINANCIAL_ACTIONS`.

**`scripts/browser-problem-reports.mjs`** (page). Touch goes through Chrome DevTools Protocol
(`Input.dispatchTouchEvent`), wheel through `page.mouse.wheel`. **Precondition, checked first:** an unlocked swipe
must move `scrollY`, so a harness that never scrolls can't pass the "dead" checks.
- **Dead swipes:**
  - `body.style.overflow = 'hidden'` on an ordinary page, four swipes up → steps, then the report
  - an unlocked page → nothing
  - a swipe down at the top → nothing
- **Never counted:**
  - inside the hourly overlay (fixed, with the page locked on purpose)
  - inside Bin Dump's lightbox (`touch-action: none`, its own pan and zoom)
  - a swipe from the left edge (swipe-back's `preventDefault`)
  - a `ctrlKey` wheel
  - while pinch-zoomed with `visualViewport` moving
- **Sideways capture:** a sideways scroller with the vertical scroll locked, a diagonal swipe that moves it → the step;
  twice → the report.
- **Rapid taps:**
  - five taps on a button whose handler changes nothing → the step and report
  - five taps on a Backroom +/− (the count changes) → nothing
  - five taps on two different unnamed buttons alternating → nothing
  - five taps each starting a worker call → nothing
- **Invisible layer:**
  - an `opacity: 0` full-window layer over a button → steps, and the report at 3
  - the visible sidebar overlay → nothing
  - a tap on `#bd-lb-stage` in Bin Dump's lightbox → nothing
- **Caps and masking:**
  - four different stuck reports in an hour → 3 sent
  - 10 crash reports still go in the same hour
  - a stuck step on an element with id `sr-detail-123` reads `#sr-detail-#`; no step or report holds screen text
    (the Phase 2 sentinels)
- **Performance:** `getComputedStyle` is never called during `touchstart` or `touchmove` (counted by wrapping it in the
  test).
- **Admin list:**
  - the **Stuck screen** tag and the **Stuck screens** filter
  - Mute and Unmute (with the confirm; the request carries the report `id`)
  - Show muted, the hidden count, the Muted kinds panel
  - light and dark, contrast ≥ 4.5:1
- **Existing checks** still pass: `mobile-menu`, `admin-page`, and `sign-studio` (same failures as `main`). None of them
  touches the touch listeners, so the swipe checks above stand on their own.
- **`npm test`:** all green.
- **Cache:** `CACHE_NAME` and `HUB_VERSION` bumped; the shell-cache fixture updated.

## Deploy order

1. `migration-106.sql` on staging, then prod (Brian runs it; rule 7). It's additive.
2. Worker, deployed from an up-to-date `main`, or from the branch while it still contains `main` (the guard checks).
   Verify byte-identical, 100%, 3 passes. The mute action and list fields do nothing until the page uses them, and the
   "never push `Stuck: `" rule waits for reports that only the new page sends.
3. Merge → Pages ships the page (hints and the mute UI).

## Decisions assumed (say if any is wrong)

1. **Stuck-screen hints** are steps always, and a report only at the thresholds above. Reports are stored as `error`,
   shown as **Stuck screen**, **never pushed**, and capped at **3 an hour** per open app, apart from crashes.
2. **Muting hides** a kind's reports from the list by default **and stops its pushes for good,** until unmuted. Reports
   are still stored (30-day purge as now). Brian mutes from a report; the worker works out the kind.
3. **Only the superuser** mutes.
4. **Report a problem notes can't be muted** (they aren't kinds).
5. **Phase 2 tap labels mask digits in ids** (`#sr-detail-#`), so no record number sits in a step.

## Later (not in Phase 3)

- Spinners that never finish (a "loading" state held past N seconds)
- Muting a whole family of kinds (e.g. every `… → no response`) with one switch

## What the review changed

A fresh-eyes review against the code (same day) found these in the first draft:

- **"Rapid taps" would have fired on ordinary +/− steppers.** Backroom's `data-bk-step` buttons and `mosBump()` all
  read alike, and step collapsing means "nothing in between" for steps only. Now it counts per element and requires
  that nothing changed on screen.
- **Gestures that lock or handle scrolling on purpose** would have read as dead swipes: the hourly overlay, Bin Dump's
  lightbox (`touch-action: none`, its own wheel zoom), pinch-zoom panning, and `ctrlKey` wheels. Now they're skipped.
- **The invisible-layer test looked only at the tapped element,** so Bin Dump's transparent stage would have passed. It
  now walks `elementsFromPoint` and needs a control under unpainted layers. The planned negative (the sidebar overlay)
  never reached the test.
- **The mute filter's SQL couldn't be written as described** (fingerprints exist only in JS). Now it reads
  `DISTINCT kind, message` and excludes by one `json_each` parameter.
- **Muting trusted the request's fingerprint, kind and sample.** Now it's by report id. It also missed the Phase 1/2
  message forms, the NOT NULL dates, and the seed.
- **Stuck kinds would have pushed as "Crash" and shared the 10 an hour,** so a misfire could crowd out crash reports.
  Now they never push and have their own cap of 3.
- **Ids carry record numbers,** so "no numbers" wasn't true: digits are now masked, in Phase 2 tap labels too.
- **The "nearest scroller" mixed sideways and vertical scrollers,** which could miss the real Android case.
- **Style reads at `touchstart`** would have delayed scrolling behind swipe-back's non-passive `touchmove`. They're
  now only at `touchend`.
- **Tests:** a precondition that the harness really scrolls; must-fail tests for every negative; `browser-sidebar-scroll`
  doesn't cover touch; and `npm test` was missing.

## Built (2026-12-08, branch `claude/problem-reports-phase-3`)

Built with the five decisions as written. Where the code differs from the design above, after a fresh-eyes code
review:

- **Mute is by the kind's own fingerprint only, not its base too.** Writing both muted the same message in every
  other function: muting `TypeError … in renderA` would have hidden, and never pushed, a new `… in renderB`. It
  also listed one mute twice in Muted kinds, and the base entry's Unmute left the real kind muted. The rule now:
  - a kind is muted if its own fingerprint is;
  - a message with no ` in fn` (a Phase 1 row, or an anonymous function) also reads muted when a muted kind's base
    is it, so muting a new report still hides the older rows of the same crash;
  - Unmute on a report clears everything that hides it; Unmute in the Muted kinds panel clears that one kind.
- **Unmute also works by fingerprint**, from the Muted kinds panel (a muted kind may have no report left in the
  range). It can only clear a flag; muting still needs a report id.
- **Before migration-106**, mute and unmute answer 503 `MIGRATION_PENDING` (not a worker exception with no CORS
  headers). The list and the purge work without it.
- **`kind=stuck` matches `Stuck: ` exactly** (`substr`, not `LIKE`, which ignores case), as the page and the push do.
- **A new reason, "overscroll contain on #x".** Chrome now applies `overscroll-behavior` to a scroll box that has
  nothing to scroll (blink-dev "Respect overscroll-behavior on non-scrollable scroll containers", PSA September
  2025). It is measured in the test browser (Chrome 158). On a phone, `#main-scroll` is exactly that:
  - `overflow-y: auto` + `max-lg:overscroll-contain`
  - inside a `min-h-screen` flex parent, so it never overflows and the document scrolls
  - result: a swipe that starts on the app's own content doesn't move the page
  
  Not checked on a real phone; see "Found" in the todo. The browser checks put their tall page over the app for
  this reason.
- **The document's bottom is found from `innerHeight`.** On Android Chrome the document's `clientHeight` stays at the
  URL-bar-shown height when the bar hides, which would leave a bar's worth of "room" at the true bottom.
- **Sideways capture** needs the box that moved to hold the finger, and room to scroll in the swipe's direction. A box
  moved by code meanwhile (a carousel) leaves the swipe to be judged as usual.
- **Rapid taps:**
  - an attribute set to the value it already had is not a change; the app's document click handlers re-set the
    date-range chips' `class` and `aria-expanded` on every click
  - a checkbox or radio never counts: its checked state changes and no observer sees it
  - any fetch counts as a change, not only worker calls (a printer bridge)
  - the observer stops at the first change or after 4 s
- **Invisible layers:**
  - a layer's own text counts, not its children's; `innerText` read the whole subtree, forcing layout
  - images, canvases, video, iframes, SVG and form fields paint
  - a touch tap is judged at `touchend`, because iOS sends no click for a tap on an element with no handler of its
    own; the click that may follow is not judged again
- **`chose #id` select steps mask digits** too.
- **Wheel messages say "wheel didn't scroll …"**, swipes "swipe didn't scroll …": a separate counter for each, so a
  wheel and a swipe never add up to one report.
- **`hubLog.peek()`** returns a copy of the steps, for the browser checks.

Known and left alone:
- At its limit, Bin Dump's lightbox zoom (`bdLbStep`) sets the same transform again. Five taps on Zoom in at full
  zoom would read "tapped #bd-lb-in repeatedly". Nothing happened, so that is true, and it is never pushed.
- Effects that touch no DOM and start no fetch (`scrollBy`, a canvas redraw, setting `.value`) read as
  "nothing changed".

### Tests

- **Worker** (`scripts/test-problem-reports-2.mjs`):
  - mute by id, superuser only; refusals (no id, a note, a missing report)
  - both message forms; muting renderA leaves renderB alone (list and push); one mute is one Muted kinds entry;
    Unmute on the Phase 1 row
  - hiding before LIMIT 500 (600 muted rows + 3 real); `mutedHidden`, `mutedKinds`, `muted=show`
  - a muted kind never pushes; the purge keeps muted kinds; a mute seeds an empty `problem_kinds`
  - stuck reports never push; `kind=stuck` / `kind=error`, case included
  - before migration-106: the list, and a 503 from mute and unmute
- **Browser** (`scripts/browser-problem-reports.mjs` 18–23):
  - swipes: unlocked, at the top, at the true bottom with the URL bar hidden, a fixed modal, a layer that handles its
    own touch, a locked page ×4 → report, swipe-back from the edge, overscroll contain
  - sideways capture: a thumb's arc locks the gesture sideways; not at the bottom
  - wheel: ctrl+wheel skipped
  - rapid taps: not stuck for a counter, alternating buttons, a worker or printer call, or a checkbox; stuck for a dead
    button; masked ids; the observer's lifetime; the cap of 3, apart from 10 crashes
  - invisible layers: by click and by touch, with and without a following click; not for a scrim, a dark viewer or a
    canvas; a layer with text elsewhere still counts
  - no `getComputedStyle` during touchstart/touchmove
  - the Admin pane in both themes
- **Deliberate breakages:** 37, each a one-line change that undoes one rule above, in the page (24) or the worker
  (13). Every one makes a test fail. Two that first passed unnoticed got tests of their own:
  - a carousel moving by code during a dead swipe
  - the observer stopping on an attribute change
