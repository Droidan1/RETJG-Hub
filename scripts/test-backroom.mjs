// Backroom Inventory, Phase 1 — driven through the REAL worker.fetch on real sqlite.
//
// docs/plans/backroom-inventory.md, "Phase 1 — API contract". The clock is fixed and moved through one
// count's life: Thursday (not open), Monday (open, to the end of 11:59 PM), Tuesday (late), the next
// Sunday (locked), so every window rule is exercised against the code that ships, not a copy of it.
// Also: who may read and write (manager, associate with and without the grant, executive, admin), a
// blank saved as 0, category changes landing on the next count only, and both clock-change weekends.
process.removeAllListeners('warning');   // node:sqlite is experimental in this Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

let NOW = '2026-12-03T20:00:00.000Z';
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...a) { if (a.length === 0) super(NOW); else super(...a); }
  static now() { return new RealDate(NOW).getTime(); }
}
globalThis.Date = FixedDate;
blockNetwork();
const worker = await loadWorker(repo);
const SRC = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
const MIGRATION = fs.readFileSync(path.join(repo, 'migration-097.sql'), 'utf8');
// The full schema: Phase 2's photo table too (scripts/test-backroom-photos.mjs covers 097 without 098).
const MIGRATION_098 = fs.readFileSync(path.join(repo, 'migration-098.sql'), 'utf8');

const ASSOC = 'u-assoc', ASSOC_V = 'u-assoc-view';
function env0({ migrate = true } = {}) {
  const { db, env } = makeEnv(repo);
  if (migrate) { db.exec(MIGRATION); db.exec(MIGRATION_098); applyMigrationAlters(db, repo); }
  db.prepare("UPDATE sessions SET expires_at = '2099-01-01T00:00:00.000Z'").run();
  const user = (id, email, role, units, extra = {}) => {
    db.prepare(`INSERT INTO users (id, email, role, stores, status, created_at, name, pin_hash, pages) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, email, role, units, 'active', '2026-01-01', extra.name || null, extra.pin || null, extra.pages || null);
    db.prepare('INSERT INTO user_grants (user_id, business_id, role, units) VALUES (?,?,?,?)').run(id, 'bl', role, units);
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?,?,?,?)').run('sess-' + id, id, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  };
  user('u-mgr3', 'bc@example.com', 'manager', '["BL14"]');
  user('u-mgr4', 'ie@example.com', 'manager', '["BL16"]');
  user('u-exec2', 'exec2@example.com', 'executive', '["BL1","BL4"]');
  // Associates: staff with a code and a page grant, the shape Admin › Associates writes.
  user(ASSOC, 'a1@example.com', 'staff', '["BL1"]', { name: 'Dee Associate', pin: 'a'.repeat(64), pages: '{"backroom":"edit"}' });
  user(ASSOC_V, 'a2@example.com', 'staff', '["BL1"]', { name: 'Vi Viewer', pin: 'b'.repeat(64), pages: '{"backroom":"view"}' });
  return { db, env };
}
async function call(env, user, action, { method = 'GET', query = '', body } = {}) {
  const res = await worker.fetch(req(`/?action=${action}${query}`, { user, method, body }), env, ctx);
  let json = null;
  try { json = await res.json(); } catch (_) {}
  return { status: res.status, json };
}
const at = (iso) => { NOW = iso; };
const allIds = Array.from({ length: 27 }, (_, i) => i + 1);

// ── Before the migration ──────────────────────────────────────────────────────
{
  const { env } = env0({ migrate: false });
  const r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json && r.json.code], [503, 'NOT_MIGRATED'], 'without migration-097 every action says it is not set up, not a 500');
}

// ── The migration: seed, and safe to run twice ────────────────────────────────
{
  const { db } = env0();
  db.exec(MIGRATION);   // a second run
  eq(db.prepare('SELECT COUNT(*) AS n FROM backroom_categories').get().n, 27, 'the sheet\'s 27 categories, once, after two runs');
  eq(db.prepare("SELECT name, group_name FROM backroom_categories WHERE id IN (1, 12, 27) ORDER BY id").all().map(r => [r.name, r.group_name]),
    [['Food & Beverage', 'Consumables'], ['Furniture', null], ['Other pallets', null]], 'groups and single rows as the sheet has them');
  eq(JSON.parse(db.prepare("SELECT json FROM page_settings WHERE page = 'backroom'").get().json),
    { due_dow: 1, due_time: '23:59', opens_days_before: 1 }, 'due Monday 11:59 PM, opening the day before (Brian, 2026-12-03)');
  ok(!/\bALTER\s+TABLE\b|\bDROP\s+TABLE\b/i.test(MIGRATION.replace(/--[^\n]*/g, '')), 'migration-097 only adds: no ALTER, no DROP');
}

// ── The gates know every action ───────────────────────────────────────────────
for (const a of ['backroom-count', 'backroom-submit', 'backroom-log', 'backroom-all', 'backroom-categories']) {
  ok(new RegExp(`\\["${a}", "bl"\\]`).test(SRC), `${a} is classified Bargain Lane in ACTION_BUSINESS (the business gate refuses anything unclassified)`);
}
ok(/\["backroom-submit",\s+\["backroom", "edit"\]\]/.test(SRC) && /\["backroom-count",\s+\["backroom", "view"\]\]/.test(SRC), 'associates reach count at view and submit at edit');
ok(!/\["backroom-all",\s+\["backroom"/.test(SRC), 'backroom-all is NOT a page action: no associate can see every store');

// ── One count's life, on one database ─────────────────────────────────────────
const { db, env } = env0();

// Thursday Dec 3, 3 PM ET: the Monday Dec 7 count opens Sunday.
at('2026-12-03T20:00:00.000Z');
{
  const r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json.due, r.json.state, r.json.canEdit, r.json.editReason], [200, '2026-12-07', 'closed', false, 'closed'], 'Thursday: next Monday\'s count, not open yet');
  eq([r.json.opensAt, r.json.dueAt], ['2026-12-06T05:00:00.000Z', '2026-12-08T04:59:59.999Z'], 'opens Sunday 12:00 AM ET, due to the end of Monday 11:59 PM ET');
  eq(r.json.categories.length, 27, 'with the 27 categories');
  eq([r.json.counts, r.json.submission, r.json.last], [null, null, null], 'nothing counted yet');
  const s = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 2 } } });
  eq([s.status, s.json.code], [409, 'NOT_OPEN'], 'a count that has not opened cannot be submitted');
}

// Monday Dec 7, 2 PM ET: open.
at('2026-12-07T19:00:00.000Z');
{
  let r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.state, r.json.canEdit], ['open', true], 'Monday afternoon: open, and the manager may count');

  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST',
    body: { store: 'BL1', due: '2026-12-07', counts: { 1: 5, 12: '3', 27: '' }, notes: { 23: ' 3 Gaylords off the truck ' } } });
  eq([r.status, r.json.total], [200, 8], 'a manager submits their store; blanks are 0 and a digit string counts');
  eq([r.json.submission.by, r.json.submission.role, r.json.submission.late], ['howardbrian260@gmail.com', 'manager', false], 'who, as what, on time');
  eq(db.prepare("SELECT COUNT(*) AS n FROM backroom_counts WHERE store = 'BL1' AND due_date = '2026-12-07'").get().n, 27,
    '🔑 a row for every category on the list, so a missing row can only mean "never counted"');
  eq(db.prepare("SELECT pallets FROM backroom_counts WHERE store = 'BL1' AND due_date = '2026-12-07' AND category_id = 2").get().pallets, 0, 'a category left out is saved as 0');
  eq(db.prepare("SELECT note FROM backroom_counts WHERE store = 'BL1' AND due_date = '2026-12-07' AND category_id = 23").get().note, '3 Gaylords off the truck', 'the note, trimmed');

  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([Object.keys(r.json.counts).length, r.json.counts['12'], r.json.notes['23'], r.json.canEdit], [27, 3, '3 Gaylords off the truck', true],
    'read back whole, and still editable until the deadline');

  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL4' });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], 'a manager cannot read another store');
  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL4', due: '2026-12-07', counts: {} } });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], 'nor write it');
  r = await call(env, 'u-mgr2', 'backroom-submit', { method: 'POST', body: { store: 'BL4', due: '2026-12-07', counts: { 7: 14, 24: 9 } } });
  eq([r.status, r.json.total], [200, 23], 'a two-store manager submits their second store');

  r = await call(env, 'u-exec2', 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json.canEdit, r.json.editReason], [200, false, 'read_only'], 'an executive reads a count…');
  r = await call(env, 'u-exec2', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [403, 'READ_ONLY'], '…and cannot change one (Brian, 2026-12-03)');

  r = await call(env, 'u-staff', 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json.code], [403, 'NEED_PAGE_VIEW'], 'staff without the page cannot read it');

  r = await call(env, ASSOC, 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 6, 12: 3 } } });
  eq([r.status, r.json.total], [200, 9], 'an associate with the page at edit can count');
  eq([r.json.submission.by, r.json.submission.editedBy, r.json.submission.late], ['howardbrian260@gmail.com', 'Dee Associate', false],
    'a second submit is an edit: the first submitter stays, the editor is recorded by name');
  r = await call(env, ASSOC, 'backroom-count', { query: '&store=BL4' });
  eq(r.status, 403, 'an associate reads only their own stores');
  r = await call(env, ASSOC_V, 'backroom-count', { query: '&store=BL1' });
  eq([r.status, r.json.canEdit], [200, false], 'an associate with view reads, read-only');
  r = await call(env, ASSOC_V, 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [403, 'NEED_PAGE_EDIT'], 'and cannot submit');

  const bad = async (body, code, m) => {
    const x = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', ...body } });
    eq([x.status, x.json.code], [400, code], m);
  };
  await bad({ counts: { 9999: 1 } }, 'UNKNOWN_CATEGORY', 'a category not on the list is refused');
  await bad({ counts: { 1: -1 } }, 'BAD_COUNT', 'a negative count is refused');
  await bad({ counts: { 1: 1000 } }, 'BAD_COUNT', 'over 999 is refused');
  // Halves are allowed (2026-12-08, scripts/test-backroom-live.mjs); anything finer is not.
  await bad({ counts: { 1: 2.25 } }, 'BAD_COUNT', 'a quarter pallet is refused: whole or half only');
  await bad({ counts: { 1: 999.5 } }, 'BAD_COUNT', 'over 999 by a half is refused');
  await bad({ counts: { 1: '2.50' } }, 'BAD_COUNT', 'a string count is digits, or digits and .5');
  await bad({ notes: { 1: 'x'.repeat(201) } }, 'BAD_NOTE', 'a note over 200 characters is refused');
  await bad({ due: '2026-12-08' }, 'BAD_DUE', 'a Tuesday is not a due date');
  await bad({ counts: [1, 2] }, 'BAD_BODY', 'counts must be an object');
  eq(db.prepare("SELECT COUNT(*) AS n FROM backroom_submission_log WHERE store = 'BL1'").get().n, 2, 'every successful submit, and only those, is in the undo log');
  const snap = JSON.parse(db.prepare("SELECT snapshot_json FROM backroom_submission_log WHERE store = 'BL1' ORDER BY id LIMIT 1").get().snapshot_json);
  eq([snap.counts['1'], snap.counts['12'], snap.total, snap.notes['23']], [5, 3, 8, '3 Gaylords off the truck'], 'the log holds the whole first submission');

  // Categories: a change made while Dec 7 is open lands on Dec 14, never on Dec 7.
  r = await call(env, 'u-mgr1', 'backroom-categories', { method: 'POST', body: { add: [{ name: 'Nope', group: null }] } });
  eq([r.status, r.json.code], [403, 'ADMIN_ONLY'], 'a manager cannot change the categories');
  r = await call(env, ASSOC, 'backroom-categories', { method: 'POST', body: { retire: [1] } });
  eq([r.status, r.json.code], [403, 'ADMIN_ONLY'], 'nor can an associate, whatever their page grant');
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST',
    body: { add: [{ name: 'Electronics', group: 'hardlines' }, { name: 'Tools', group: 'Workshop' }, { name: 'Mattresses' }], retire: [10] } });
  eq([r.status, r.json.effectiveFrom], [200, '2026-12-14'], 'an admin\'s change takes effect from the next count that has not opened');
  const names = r.json.categories.map(c => c.name);
  ok(names.indexOf('Electronics') === names.indexOf('Paper & Office') + 1, 'a category added to a group goes last in that group (matched case-blind)');
  eq(r.json.categories.find(c => c.name === 'Electronics').group, 'Hardlines', 'and takes the group\'s own spelling');
  eq(names.slice(-2), ['Tools', 'Mattresses'], 'a new group, or a row of its own, goes last');
  eq(r.json.categories.find(c => c.id === 10).retiredFrom, '2026-12-14', 'a removal waits for Dec 14, so it can still be put back');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  ok(r.json.categories.length === 27 && r.json.categories.some(c => c.id === 10) && !r.json.categories.some(c => c.name === 'Electronics'),
    '🔑 the open Dec 7 count keeps its list: nothing changes under someone halfway through');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1&due=2026-12-14' });
  ok(r.json.categories.length === 29 && !r.json.categories.some(c => c.id === 10) && r.json.categories.some(c => c.name === 'Electronics'),
    'the Dec 14 count has the new list: three added, Toys gone');

  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { add: [{ name: ' kitchen ' }] } });
  eq([r.status, r.json.code], [409, 'DUPLICATE_NAME'], 'a name already in use is refused, case-blind and trimmed');
  const elec = (await call(env, 'u-admin', 'backroom-categories')).json.categories.find(c => c.name === 'Electronics').id;
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { retire: [elec], restore: [10] } });
  ok(r.status === 200 && !db.prepare('SELECT 1 FROM backroom_categories WHERE id = ?').get(elec), 'removing a category never counted, before it starts, deletes it');
  eq(r.json.categories.find(c => c.id === 10).retiredFrom, null, 'and Toys is put back');
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { restore: [10] } });
  eq([r.status, r.json.code], [409, 'CANNOT_RESTORE'], 'only a waiting removal can be put back');
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { retire: [10] } });
  eq(r.json.categories.find(c => c.id === 10).retiredFrom, '2026-12-14', 'and removed again for Dec 14');
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { add: [{ name: 'Toys', group: 'Hardlines' }] } });
  eq(r.status, 200, 'a name being removed can be added again as a new category');
  const toys2 = r.json.categories.find(c => c.name === 'Toys' && c.id !== 10).id;
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { restore: [10] } });
  eq([r.status, r.json.code], [409, 'DUPLICATE_NAME'], '🔑 and then putting the old one back is refused: two "Toys" on one list');
  r = await call(env, 'u-admin', 'backroom-categories', { method: 'POST', body: { retire: [toys2] } });
  ok(r.status === 200 && !db.prepare('SELECT 1 FROM backroom_categories WHERE id = ?').get(toys2), '(the new one, never counted, removed again)');
  r = await call(env, 'u-exec2', 'backroom-categories', { method: 'POST', body: { retire: [1] } });
  eq([r.status, r.json.code], [403, 'ADMIN_ONLY'], 'an executive cannot change the categories either');
  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', notes: { 9999: 'x' } } });
  eq([r.status, r.json.code], [400, 'UNKNOWN_CATEGORY'], 'a note on a category not on the list is refused');
  r = await call(env, 'u-mgr1', 'backroom-log', { query: '&store=BL4' });
  eq([r.status, r.json.code], [403, 'NO_STORE_ACCESS'], 'a manager cannot read another store\'s log');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1&due=2027-02-29' });
  eq([r.status, r.json.code], [400, 'BAD_DUE'], '🔑 a date that does not exist is not a due date (2027-02-29 would parse as Monday Mar 1)');
}

// Monday 11:59:30 PM ET is still on time; 12:00:30 AM Tuesday is late.
at('2026-12-08T04:59:30.000Z');
eq((await call(env, 'u-mgr3', 'backroom-count', { query: '&store=BL14' })).json.state, 'open', '"by 11:59 PM" includes 11:59:30');
at('2026-12-08T05:00:30.000Z');
eq((await call(env, 'u-mgr3', 'backroom-count', { query: '&store=BL14' })).json.state, 'late', 'and 12:00:30 AM is late');

// Tuesday Dec 8, 9:30 AM ET: late.
at('2026-12-08T14:30:00.000Z');
{
  let r = await call(env, 'u-mgr3', 'backroom-count', { query: '&store=BL14' });
  eq([r.json.due, r.json.state, r.json.canEdit], ['2026-12-07', 'late', true], 'a store that missed Monday opens on the overdue count, and may still submit it');
  r = await call(env, 'u-mgr3', 'backroom-submit', { method: 'POST', body: { store: 'BL14', due: '2026-12-07', counts: { 1: 4 } } });
  eq([r.status, r.json.submission.late], [200, true], 'submitted late, and marked so');
  r = await call(env, 'u-mgr3', 'backroom-submit', { method: 'POST', body: { store: 'BL14', due: '2026-12-07', counts: { 1: 5 } } });
  eq([r.status, r.json.code], [409, 'SUBMITTED_LATE_ADMIN_ONLY'], 'after the deadline a submitted count is an admin\'s to change');
  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [409, 'SUBMITTED_LATE_ADMIN_ONLY'], 'even one submitted on time');
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL14', due: '2026-12-07', counts: { 1: 5 } } });
  eq([r.status, r.json.total, r.json.submission.late], [200, 5, true], 'an admin may; the edit does not clear "late"');
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 6, 12: 3 } } });
  eq([r.status, r.json.total, r.json.submission.late, r.json.submission.editedBy], [200, 9, false, 'bgeorges@retjg.com'],
    '🔑 nor does an admin\'s edit after the deadline make an on-time count late');
  r = await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.due, r.json.state], ['2026-12-14', 'closed'], 'a store that is done moves on to next week, not open until Sunday');
  eq([r.json.last.due, r.json.last.total], ['2026-12-07', 9], 'with last week\'s count beside it');
}

// Sunday Dec 13, 10 AM ET: Dec 14 is open, so Dec 7 is locked.
at('2026-12-13T15:00:00.000Z');
{
  let r = await call(env, 'u-mgr4', 'backroom-submit', { method: 'POST', body: { store: 'BL16', due: '2026-12-07', counts: { 1: 1 } } });
  eq([r.status, r.json.code], [409, 'LOCKED'], 'once the next count opens, a manager can no longer submit the old one');
  r = await call(env, 'u-mgr4', 'backroom-count', { query: '&store=BL16' });
  eq([r.json.due, r.json.state], ['2026-12-14', 'open'], 'and their page has moved on to the open count');

  r = await call(env, 'u-mgr1', 'backroom-all', { query: '&due=2026-12-07' });
  eq([r.status, r.json.code], [403, 'NOT_ALLOWED'], 'a manager cannot see every store');
  r = await call(env, ASSOC, 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.status, 403, 'nor can an associate');
  r = await call(env, 'u-exec', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores, [], 'an executive with no Bargain Lane stores on their grant sees none (a NULL bl grant is no stores, on purpose)');
  r = await call(env, 'u-exec2', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.map(x => x.store), ['BL1', 'BL4'], 'an executive sees the stores their grant lists');

  const rec = recordStatements(env);
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-07' });
  eq(r.json.stores.map(x => x.store), ['BL1', 'BL2', 'BL4', 'BL14', 'BL16', 'FW2', 'LIVE'], 'an admin sees every open store, then the FW2 warehouse and Live Sales; Holland is closed and left out');
  eq(Object.fromEntries(r.json.stores.map(x => [x.store, x.status])), { BL1: 'ok', BL2: 'missed', BL4: 'ok', BL14: 'late', BL16: 'missed', FW2: 'missed', LIVE: 'none' },
    'on time, late, and missed once the next count opened; Live Sales has not started (its first count is Dec 14)');
  eq([r.json.stores[0].total, r.json.stores[2].total, r.json.stores[1].total, r.json.stores[1].counts], [9, 23, null, null], 'totals, and nothing invented for a store that did not count');
  eq([r.json.prevDue, r.json.stores[0].prevTotal], ['2026-11-30', null], 'the week before Backroom Inventory started has no total, not 0');
  ok(r.json.categories.some(c => c.id === 10) && r.json.categories.length === 27, 'Dec 7 is shown with the list it was counted with');

  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL16', due: '2026-12-07', counts: { 26: 12 } } });
  eq([r.status, r.json.submission.late, r.json.submission.role], [200, true, 'admin'], 'an admin can still enter a missed week; it is late');
  r = await call(env, 'u-admin', 'backroom-log', { query: '&store=BL1&weeks=8' });
  eq(r.json.weeks.map(w => [w.due, w.status, w.total]), [['2026-12-07', 'ok', 9]], 'the log starts at the first week anyone counted, not 8 weeks of "missed"');
  eq(nestedScans(db, rec), [], 'no nested full scans in the all-stores or log queries');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-11-30' });
  eq([...new Set(r.json.stores.map(x => x.status))], ['none'], 'a week before Backroom Inventory started is "none" for every store, not "missed"');
  r = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL2', due: '2026-11-30', counts: {} } });
  eq([r.status, r.json.code], [409, 'BEFORE_START'], '🔑 not even an admin enters a week before the first one counted: it would make every store\'s earlier weeks Missed');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&due=2026-12-08' });
  eq([r.status, r.json.code], [400, 'BAD_DUE'], 'All stores refuses a date that is not a due date');
  r = await call(env, 'u-exec2', 'backroom-all', { query: '&view=weeks' });
  eq(r.json.stores.map(x => x.store), ['BL1', 'BL4'], 'the week view is limited to an executive\'s stores too');
  const sec = await worker.fetch(req('/?action=backroom-all', { secret: 'harness-secret-not-used' }), { ...env, SNAPSHOT_SECRET: 'harness-secret-not-used' }, ctx);
  ok(sec.status === 401 || (sec.status === 403 && (await sec.json()).code === 'NEEDS_USER'), '🛑 the shared X-Snapshot-Secret reads no backroom counts: a signed-in person only');
  const sec2 = await worker.fetch(req('/?action=backroom-count&store=BL1', { secret: 'harness-secret-not-used' }), { ...env, SNAPSHOT_SECRET: 'harness-secret-not-used' }, ctx);
  ok(sec2.status === 401 || sec2.status === 403, '…not one store\'s either');
}

// Monday Dec 14, noon: the new list is live.
at('2026-12-14T17:00:00.000Z');
{
  let r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-14', counts: { 10: 1 } } });
  eq([r.status, r.json.code], [400, 'UNKNOWN_CATEGORY'], 'a removed category cannot be counted from the week it left');
  const tools = (await call(env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' })).json.categories.find(c => c.name === 'Tools').id;
  r = await call(env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-14', counts: { 1: 7, [tools]: 2 } } });
  eq([r.status, r.json.total], [200, 9], 'a new one can');
  eq(db.prepare("SELECT COUNT(*) AS n FROM backroom_counts WHERE store = 'BL1' AND due_date = '2026-12-14'").get().n, 28, 'and the week has a row for each of its 28');
  r = await call(env, 'u-admin', 'backroom-categories');
  eq([r.json.effectiveFrom, r.json.effectiveOpensAt], ['2026-12-21', '2026-12-20T05:00:00.000Z'], 'with Dec 14 open, the next change lands on Dec 21, which opens Sunday Dec 20');
}

// Tuesday Dec 22: three weeks of history.
at('2026-12-22T15:00:00.000Z');
{
  const rec = recordStatements(env);
  let r = await call(env, 'u-mgr1', 'backroom-log', { query: '&store=BL1&weeks=13' });
  eq(r.json.weeks.map(w => [w.due, w.status]), [['2026-12-21', 'due'], ['2026-12-14', 'ok'], ['2026-12-07', 'ok']],
    'newest first; this week is "due", not missed, until the next count opens');
  ok(r.json.categories.find(c => c.id === 10).retiredFrom === '2026-12-14' && !('10' in r.json.weeks[1].counts) && r.json.weeks[2].counts['10'] === 0,
    'a removed category stays in the log for the weeks it was counted, and has no cell after');
  r = await call(env, 'u-admin', 'backroom-all', { query: '&view=weeks&weeks=8' });
  eq(r.json.dues, ['2026-12-28', '2026-12-21', '2026-12-14', '2026-12-07'], 'week view: the upcoming week, then back to the first counted one');
  eq(r.json.stores.find(x => x.store === 'BL1').weeks.map(w => [w.status, w.total]), [['due', null], ['due', null], ['ok', 9], ['ok', 9]], 'BL1 week by week');
  eq(r.json.stores.find(x => x.store === 'BL2').weeks.map(w => w.status), ['due', 'due', 'missed', 'missed'], 'a store that never counts reads missed, week by week');
  eq(nestedScans(db, rec), [], 'no nested full scans in the log or the week view');
}

// A closed store reads, never writes.
{
  const r = await call(env, 'u-admin', 'backroom-count', { query: '&store=BL8' });
  eq([r.status, r.json.canEdit], [200, false], 'Holland can be read');
  const s = await call(env, 'u-admin', 'backroom-submit', { method: 'POST', body: { store: 'BL8', due: '2026-12-21', counts: {} } });
  eq(s.status, 409, 'and not counted');
  eq((await call(env, 'u-admin', 'backroom-log', { query: '&store=BL8' })).json.weeks, [], 'and its log has no weeks after it closed, not weeks of "missed"');
}

// A double tap, or two managers at once: both read "not submitted", and only one may win.
{
  const t = env0();
  at('2026-12-07T19:00:00.000Z');
  let r = await call(t.env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 4 } } });
  eq(r.status, 200, 'the first submission lands');
  at('2026-12-08T14:30:00.000Z');
  const prepare = t.env.DB.prepare.bind(t.env.DB);
  let stale = 1;   // the next read of the submission answers as if the first had not landed yet
  t.env.DB.prepare = (sql) => (stale && /SELECT \* FROM backroom_submissions WHERE store = \? AND due_date = \?/.test(sql)
    ? { bind: () => ({ first: async () => { stale--; return null; } }) } : prepare(sql));
  r = await call(t.env, 'u-mgr1', 'backroom-submit', { method: 'POST', body: { store: 'BL1', due: '2026-12-07', counts: { 1: 99 } } });
  eq([r.status, r.json.code], [409, 'ALREADY_SUBMITTED'], '🔑 the second, racing in after the deadline, is refused, not written over the first');
  eq([t.db.prepare("SELECT pallets FROM backroom_counts WHERE store = 'BL1' AND due_date = '2026-12-07' AND category_id = 1").get().pallets,
      t.db.prepare("SELECT COUNT(*) AS n FROM backroom_submission_log").get().n], [4, 1], 'and nothing of it was kept: the batch rolled back whole');
  t.env.DB.prepare = prepare;
  r = await call(t.env, 'u-su', 'backroom-submit', { method: 'POST', body: { store: 'BL2', due: '2026-12-07', counts: { 2: 3 } } });
  eq([r.status, r.json.submission.role, r.json.submission.late], [200, 'superuser', true], 'a superuser can enter a late week for any store');
}

// Settings: blanks keep their defaults; real values move the window.
{
  const t = env0();
  const put = (json) => t.db.prepare("UPDATE page_settings SET json = ? WHERE page = 'backroom'").run(json);
  put('{"due_dow":null,"due_time":"","opens_days_before":""}');
  at('2026-12-03T20:00:00.000Z');
  let r = await call(t.env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.due, r.json.opensAt, r.json.dueAt], ['2026-12-07', '2026-12-06T05:00:00.000Z', '2026-12-08T04:59:59.999Z'],
    '🛑 a blank or null setting keeps its default: Number(null) is 0, which would make it Sunday, opening on the day');
  put('{"due_dow":5,"due_time":"17:00","opens_days_before":0}');
  at('2026-12-04T21:59:00.000Z');
  r = await call(t.env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.due, r.json.state, r.json.opensAt, r.json.dueAt], ['2026-12-04', 'open', '2026-12-04T05:00:00.000Z', '2026-12-04T22:00:59.999Z'],
    'due Friday 5 PM, opening that morning');
  at('2026-12-04T22:01:00.000Z');
  eq((await call(t.env, 'u-mgr1', 'backroom-count', { query: '&store=BL1&due=2026-12-04' })).json.state, 'late', 'and late at 5:01 PM');
  r = await call(t.env, 'u-mgr1', 'backroom-count', { query: '&store=BL1&due=2026-12-07' });
  eq([r.status, r.json.code], [400, 'BAD_DUE'], 'a Monday is no longer a due date');
}

// The business gate, driven: someone with no Bargain Lane grant at all.
{
  const t = env0();
  t.db.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('ecom','E-Commerce','company','sellercloud',1)").run();
  t.db.prepare("INSERT INTO users (id,email,role,stores,status,created_at) VALUES ('u-ecom','ec@example.com','manager',NULL,'active','2026-01-01')").run();
  t.db.prepare("INSERT INTO user_grants (user_id,business_id,role,units) VALUES ('u-ecom','ecom','manager',NULL)").run();
  t.db.prepare("INSERT INTO sessions (id,user_id,expires_at,created_at) VALUES ('sess-u-ecom','u-ecom','2099-01-01T00:00:00.000Z','2026-01-01')").run();
  at('2026-12-07T19:00:00.000Z');
  const r = await call(t.env, 'u-ecom', 'backroom-count', { query: '&store=BL1' });
  eq(r.status, 403, 'a manager of another business only is refused by the business gate');
}

// Before anyone has counted, nobody opens on an "overdue" week that predates Backroom Inventory.
{
  const fresh = env0();
  at('2026-12-08T14:30:00.000Z');
  const r = await call(fresh.env, 'u-mgr1', 'backroom-count', { query: '&store=BL1' });
  eq([r.json.due, r.json.state], ['2026-12-14', 'closed'], 'launch day: the next count, not last week\'s as overdue');
  eq((await call(fresh.env, 'u-mgr1', 'backroom-log', { query: '&store=BL1' })).json.weeks, [], 'and an empty log, not weeks of "missed"');
}

// Both clock changes. Fall back: Sun Nov 1 2026 (EDT → EST). Spring forward: Sun Mar 14 2027.
{
  const t = env0();
  const state = async (iso, due) => { at(iso); return (await call(t.env, 'u-admin', 'backroom-count', { query: `&store=BL1&due=${due}` })).json; };
  let j = await state('2026-11-01T03:59:00.000Z', '2026-11-02');
  eq([j.state, j.opensAt, j.dueAt], ['closed', '2026-11-01T04:00:00.000Z', '2026-11-03T04:59:59.999Z'],
    'fall back: opens at midnight EDT on the Sunday, due 11:59 PM EST on the Monday');
  eq((await state('2026-11-01T04:00:00.000Z', '2026-11-02')).state, 'open', 'and is open from that midnight');
  j = await state('2027-03-16T03:59:30.000Z', '2027-03-15');
  eq([j.state, j.opensAt, j.dueAt], ['open', '2027-03-14T05:00:00.000Z', '2027-03-16T03:59:59.999Z'],
    'spring forward: opens at midnight EST, due 11:59 PM EDT');
  eq((await state('2027-03-16T04:00:30.000Z', '2027-03-15')).state, 'late', 'and is late one minute after');
}

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
