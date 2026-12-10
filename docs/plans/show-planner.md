# Live Sales › Show Planner (2026-12-10)

**Ask (Brian):** "For the Live sales Business, I want to build a new Show Planner page. This allows users to plan
shows for the week or month." Previewed in `_preview/live-sales-show-planner.html` (gitignored). His answers to the
preview's six questions, 2026-12-10:

1. Matching planned shows to Whatnot is fine, "but we can add a way to write shows".
2. Hosts: a plain list of names, and a show can have several hosts.
3. Goal: entered by the user; later, an admin uploads a budget.
4. Usual days: "the shows can change", so they are a setting, not fixed.
5. Planner takes Money's slot on the phone bar (Money stays on the Menu).
6. Admins edit.

## Writing shows to Whatnot: not possible through the API

Whatnot's Seller API (`openapi.json` from developers.whatnot.com, read in full 2026-12-10) has two show endpoints,
`GET /shows` and `GET /shows/{id}`, both `read:shows`. It has no `write:shows` scope and no create, edit or cancel
endpoint. Its write scopes cover inventory, merchandising, orders, reports and shipments. A product can be attached to
an existing show (`POST /merchandising/products/{id}`), but a show can't be created.

What the planner does instead:
- **Create in Whatnot** on a planned show that has no Whatnot match copies its title to the clipboard and opens
  Whatnot's seller dashboard (`whatnot.com/dashboard/lives`) in a new tab.
- **Check Whatnot now** (admins) reads both accounts' scheduled shows at once, instead of waiting for the hourly
  sync, so a show just made in Whatnot links in seconds.
- If Whatnot adds a create endpoint later, it fits the same button.

## Rules

- **Store:** a show files to a store by its start time, the same rule the sync uses: before 3:30 PM Eastern it goes
  to BL1 Coliseum, otherwise to BL14 Battle Creek. Stored on the plan, but always recomputed from the start time.
- **Who:** reading follows the Live Sales business gate plus `liveScope` (the stores you see). Editing is for
  superusers, and for users with Live Sales access whose role is admin (`users.role`, or the Live Sales grant's
  role). Anyone else gets 403 `NEED_ADMIN`.
- **Matching:** a plan links to a Whatnot show by its saved `whatnot_id` (set when an admin adopts a Whatnot show or
  picks one). Otherwise it matches on account, Eastern date and start time within 30 minutes, closest first and one
  to one, among shows that weren't removed or cancelled. Matching happens when the plan is read, never by writing.
  Whatnot shows that no plan matches are listed too ("From Whatnot"), so the board shows what's really scheduled.
- **Goal:** the user enters it. "Use $X" offers the average of that title's last 5 ended shows that sold something.
  `goal_source` is `manual` today; a budget upload will write `budget`.
- **Issues (Needs attention):** no host; not planned (a show only Whatnot has); not in Whatnot within 3 days of the
  show; items not pulled within 1 day; overlapping another show on the same account; a usual day with no show and
  not marked as a day off.
- **Copy last week:** copies into slots that are still free. A slot is taken if a plan or a Whatnot show on the same
  account starts within 60 minutes. Past days and days off are skipped. When, title, account, hosts and goal are
  copied; prep (pulled, item count, notes) and the Whatnot link are not. The dialog runs it dry first and says what
  it would add and skip.
- **Saving over someone:** every plan has a `revision`; a save from an older copy is refused (409) instead of
  overwriting.

## Build

- [x] migration-110 (additive, new tables only): `live_show_plans`, `live_plan_days_off`, `live_plan_settings`
- [x] worker, all on the `live` business (`handleLivePlannerAction`):
  - `live-plans` GET: plans, Whatnot shows (with account), links, days off, settings, title averages, `canEdit`
  - POST, admins only, signed in: `live-plan-save`, `live-plan-delete`, `live-plan-copy-week`, `live-plan-day`,
    `live-plan-settings`, `live-plan-check-whatnot`
- [x] page `live-planner` (prefix `pln`: `lp` is the Landing page's): week board and month grid, show drawer
  (several hosts), Needs attention, Copy last week, Planner settings (host names, usual days). Read-only for
  non-admins
- [x] nav: sidebar item after Show Calendar; phone bar Overview · Shows · Calendar · Planner · Menu; listed in
  `FINANCIAL_PAGES`; cache v360
- [x] tests: `scripts/test-live-planner.mjs` through `worker.fetch`; `scripts/browser-live-planner.mjs` in light,
  dark and pure black on phone and desktop

## Budgets (2026-12-10, Brian: "build the goal budget upload next")

Brian chose **a weekly or monthly total per location**, shown as a target next to the planned goals; show goals stay
typed by hand. (Options declined: a daily budget split across the day's shows; a goal per show.) There was no live
budget anywhere before this: the store budgets in the budget Sheet include live sales and are not split out.

- **migration-111** (additive): `live_plan_budgets (period 'week'|'month', period_start, store, amount, …)`, primary
  key `(period, period_start, store)`. A week starts on its Sunday (the fiscal week); a month on its 1st.
- **Worker:** `live-plans` also returns the budgets that overlap the range (null until migration-111, so the planner
  keeps working without it). `live-plan-budgets` (read, the last 60 days on), `live-plan-budget-save` (admins: one
  upload = one kind, up to 200 rows, all or nothing, upserts and never deletes what it doesn't list),
  `live-plan-budget-delete` (admins).
- **Page:** a Budget tile for the week or month on screen (both locations, or the one picked): budget, then sold so
  far + planned goals against it, paced green ≥ 100%, amber ≥ 80%, red below. The week board's location rows show
  their own budget. Admins get **Budgets** (in the header): paste rows or a CSV (`week or month, location, amount`;
  any date in a week means that week; a location is BL1/BL14 or its name), a preview that says what each line does,
  then Save; existing budgets are listed with Remove.
- Show goals are untouched: `goal_source` stays `manual`.

## Later

- Creating shows in Whatnot, if the API ever allows it.
