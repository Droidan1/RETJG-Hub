// Inventory Receiver — is the quantity on a pallet the one on its tag? (2026-12-22, BOL 7930)
//
// 🔑 WHAT HAPPENED. A creased tag hid "# of Units". The reader had five labels and four values, paired them by
// order as its prompt says, and the PO (5267) landed in units with PO blank. 5267 passes "units must be a count",
// nothing between the read and the save looked at it, and the page, the PDF, the email, the CSV and the agent
// tools all add `units` up. One tag was most of the truck's total.
//
// THE RULES THIS PINS (truckQtyCheck in worker.js):
//   1. A large quantity the tag does not support is SAVED but not COUNTED until a person confirms it. Never
//      refused: a pallet is on the dock whatever its tag says, and the pallet count is a separate question.
//   2. A large quantity is not wrong for being large. One with its own, different PO is counted, and named.
//   3. Judged on every read, from the row and its truck, so a truck received before this existed is judged too,
//      and no stored receipt is rewritten to do it.
//   4. Every change to a pallet keeps what it replaced, who and when, beside what the reader first said.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, recordStatements, nestedScans, req } from './lib/worker-harness.mjs';
import { QUERIES } from '../cli/reporting.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const worker = await loadWorker(repo);
const pending = [];
const ctx = { waitUntil: (p) => { pending.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException: () => {} };
const settle = async () => { while (pending.length) await pending.shift(); };

function env0({ migrated = true } = {}) {
  const { db, env } = makeEnv(repo);
  const run = (f) => db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
  run('migration-065.sql');
  if (migrated) run('migration-118.sql');
  db.exec(`CREATE TABLE IF NOT EXISTS lookup_log (id INTEGER PRIMARY KEY AUTOINCREMENT, manifest_id INTEGER, line_id INTEGER,
    provider TEXT, detail TEXT, credits INTEGER, ok INTEGER, status INTEGER, ms INTEGER, at TEXT)`);
  db.exec(`CREATE TABLE IF NOT EXISTS notification_log (id TEXT PRIMARY KEY, user_id TEXT, type TEXT, event_type TEXT,
    status TEXT, error TEXT, provider_message_id TEXT, created_at TEXT)`);
  db.exec('CREATE TABLE IF NOT EXISTS page_settings (page TEXT PRIMARY KEY, json TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)');
  applyMigrationAlters(db, repo);
  env.ANTHROPIC_API_KEY = 'test-key';
  env.RESEND_API_KEY = 'test-key';
  db.exec(`UPDATE users SET name = 'Dana Dock', pages = '{"inventory-receiver":"edit"}' WHERE id = 'u-staff'`);
  db.exec(`UPDATE users SET name = 'Morgan Manager' WHERE id = 'u-mgr1'`);
  return { db, env };
}

// One fake network: the tag reader answers `reader`, and Resend's mail is kept.
let reader = '{}';
const mails = [], asked = [];
globalThis.fetch = async (u, init) => {
  const body = JSON.parse(init.body);
  if (String(u).includes('anthropic')) {
    asked.push(body);
    const text = typeof reader === 'string' ? reader : JSON.stringify(reader);
    return new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });
  }
  mails.push(body);
  return new Response(JSON.stringify({ id: 're_' + mails.length }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const IMG = { image_b64: 'aGVsbG8=', media_type: 'image/jpeg' };
const api = (env) => async (action, body, user = 'u-staff') => {
  const get = body === undefined || typeof body === 'string';
  const r = await worker.fetch(req(`/?action=${action}${get && body ? '&' + body : ''}`,
    { user, env, ...(get ? {} : { method: 'POST', body }) }), env, ctx);
  let j = {}; try { j = await r.json(); } catch {}
  return { status: r.status, ...j };
};
const openTruck = (db, { store = 'BL1', bol = '7930', count = 10 } = {}) => Number(db.prepare(
  `INSERT INTO trucks (store, bol_no, ship_from, pallet_count, opened_by, opened_at) VALUES (?,?,?,?,?,?)`
).run(store, bol, 'RM1', count, 'Dana Dock', new Date(Date.now() - 3600e3).toISOString()).lastInsertRowid);

// The tag as printed, and as it was read off the creased photo: PO's value under units, PO blank.
const sibling = (n) => ({ barcode: `PRM-10780-${n}`, item_no: '50202', pallet_name: 'PALLET TEST GOODS', sup_ref: null,
  po: '5267', units: 1, created_by_tag: 'Sam Builder', truck_no: '10780' });
const CREASED = { ...sibling(5), po: null, units: 5267 };

// Receive one tag the way the page does: scan it, then send what the popup holds, with the reading beside it.
async function receive(call, truckId, tag, { edit = {}, ...extra } = {}) {
  reader = tag;
  const s = await call('truck-pallet-scan', { ...IMG, truck_id: truckId });
  const r = await call('truck-pallet-log', { truck_id: truckId, ...s.fields, ...edit, scan_raw: s.raw, ...IMG, ...extra });
  return { scan: s, log: r };
}
async function bol7930(opts) {
  const { db, env } = env0(opts);
  const call = api(env), t = openTruck(db);
  for (const n of [1, 2, 3, 4, 6, 7, 8, 9, 10]) await receive(call, t, sibling(n));
  const bad = await receive(call, t, CREASED);
  return { db, env, call, t, bad };
}
const rowOf = (j, code) => (j.pallets || []).find(p => p.barcode === code);
const pdfOf = (m) => Buffer.from(m.attachments[0].content, 'base64').toString('latin1');

// ── 1. BOL 7930: the creased tag and its nine siblings ─────────────────────
{
  const { db, call, t, bad } = await bol7930();
  const c = bad.scan.qty_check;
  eq([c?.level, c?.counted], ['hold', false], '🔑 the scan itself says 5,267 is not to be trusted');
  ok(/PO/.test(c?.why) && /\b9 other pallets\b/.test(c?.why), `...and why: it is the PO on the nine others (${c?.why})`);
  eq(bad.log.status, 200, '🔑 the pallet still goes on: the dock is never stopped by a doubtful quantity');
  eq(bad.log.qty_check?.counted, false, '...and the answer says its units are not counted');

  const cur = await call('truck-current', 'store=BL1');
  eq(cur.pallets.length, 10, 'all ten pallets are received: the pallet count is a separate question');
  eq(cur.totals, { units: 9, units_unverified: 5267, pallets_unverified: 1, pallets_no_units: 0 },
    '🛑 the truck is 9 units, with 5,267 beside it as not confirmed');
  eq(rowOf(cur, 'PRM-10780-5').qty_check.counted, false, 'the row itself is marked');
  eq(rowOf(cur, 'PRM-10780-5').missing, ['PO'], '...and its missing PO is named');
  eq([rowOf(cur, 'PRM-10780-1').qty_check, rowOf(cur, 'PRM-10780-1').missing], [null, []], 'a good sibling carries no mark at all');
  eq(db.prepare("SELECT units FROM truck_pallets WHERE barcode = 'PRM-10780-5'").get().units, 5267, 'what was saved is what was read: nothing is quietly rewritten');

  const list = await call('truck-list', 'store=BL1');
  const { units, units_unverified, pallets_unverified, pallets_no_units, received } = list.rows[0];
  eq({ units, units_unverified, pallets_unverified, pallets_no_units, received },
    { units: 9, units_unverified: 5267, pallets_unverified: 1, pallets_no_units: 0, received: 10 }, '🛑 the Trucks list agrees');

  // The receiving report: email and PDF.
  mails.length = 0;
  const down = await call('truck-down', { truck_id: t });
  await settle();
  eq([down.received, down.expected, down.units, down.units_unverified, down.pallets_unverified], [10, 10, 9, 5267, 1],
    'Truck Down answers with the same split, and 10 of 10 pallets');
  const m = mails[0];
  ok(/5,267 units not confirmed/.test(m?.subject), `the subject says so (${m?.subject})`);
  ok(!/short/.test(m?.subject), '...and does not call a full truck short');
  ok(/<strong>5,267 units not confirmed<\/strong>/.test(m?.html) && /PRM-10780-5/.test(m?.html), 'the email names the quantity and the pallet under Needs a look');
  ok(!/5,276/.test(m?.html), '🛑 the inflated total is nowhere in the email');
  ok(/Not in the total/.test(m?.html), '...and it says the units are left out');
  const pdf = pdfOf(m);
  ok(/NOT CONFIRMED/.test(pdf) && /CHECK/.test(pdf), 'the PDF has a Not confirmed tile, and marks the row');
  ok(!/5,276/.test(pdf), '🛑 ...and the inflated total is not in it');
  ok(/PO \/ WO on 9 other pallets on this truck\. Not in the total\./.test(pdf), '...and its line is printed whole, not cut off at the edge');

  const det = await call('truck-detail', `id=${t}`, 'u-mgr1');
  eq(det.totals, cur.totals, 'the read-back after Truck Down agrees with the dock');
  // The agent tools and the CLI shape the same answers.
  const one = QUERIES.find(x => x.name === 'get_truck').shape(det, {});
  eq([one.palletsReceived, one.units, one.unitsUnverified, one.palletsUnverified], [10, 9, 5267, 1], 'get_truck: 9 units, 5,267 not confirmed');
  const many = QUERIES.find(x => x.name === 'get_trucks').shape(list, {});
  eq([many.totals.byStore.BL1.units, many.totals.byStore.BL1.unitsUnverified], [9, 5267], 'get_trucks: the store total leaves it out, and says how much');
}

// ── 2. The same row received BEFORE this existed: no migration, no history, still judged ──
{
  const { db, env } = env0({ migrated: false });
  const call = api(env), t = openTruck(db);
  const ins = db.prepare(`INSERT INTO truck_pallets (truck_id, store, barcode, item_no, po, units, truck_no, logged_by, logged_at)
    VALUES (?, 'BL1', ?, '50202', ?, ?, '10780', 'x', ?)`);
  for (let n = 1; n <= 10; n++) ins.run(t, `PRM-10780-${n}`, n === 5 ? null : '5267', n === 5 ? 5267 : 1, new Date().toISOString());
  const d = await call('truck-detail', `id=${t}`);
  eq([d.status, d.totals?.units, d.totals?.units_unverified], [200, 9, 5267], '🔑 an old receipt is judged on read, with the history table not there yet');
  eq((await call('truck-list', 'store=BL1')).rows[0].units, 9, '...in the list too');
  // A worker that ships ahead of its migration must not stop a truck.
  const r = await receive(call, t, { ...sibling(11) });
  eq(r.log.status, 200, '🛑 without the table a pallet still goes on');
  const id = db.prepare("SELECT id FROM truck_pallets WHERE barcode = 'PRM-10780-5'").get().id;
  const e = await call('truck-pallet-update', { id, ...sibling(5) });
  eq([e.status, e.code], [503, 'NOT_MIGRATED'], '🛑 ...but a correction that cannot be recorded is refused');
  eq(db.prepare('SELECT units, po FROM truck_pallets WHERE id = ?').get(id).units, 5267, '...and changes nothing');
  eq((await call('truck-pallet-delete', { id }, 'u-mgr1')).code, 'NOT_MIGRATED', '...and so is a removal');
  eq(db.prepare('SELECT COUNT(*) AS n FROM truck_pallets WHERE id = ?').get(id).n, 1, '...which removes nothing');
}

// ── 3. A real 5,267 ────────────────────────────────────────────────────────
{
  const { db, env } = env0();
  const call = api(env), t = openTruck(db);
  // Its own PO, a different number, on no other tag's PO: the tag supports it.
  const good = await receive(call, t, { ...sibling(1), po: '5036', units: 5267 });
  eq([good.log.qty_check?.level, good.log.qty_check?.counted], ['look', true], '🔑 5,267 units with its own PO is counted');
  let cur = await call('truck-current', 'store=BL1');
  eq([cur.totals.units, cur.totals.units_unverified], [5267, 0], '...in full, with no confirmation asked');
  mails.length = 0;
  await call('truck-down', { truck_id: t }); await settle();
  ok(/<strong>5,267 units on one pallet<\/strong>/.test(mails[0]?.html), 'and it is named for a look: large is worth reading, not wrong');
  ok(!/not confirmed/i.test(mails[0]?.subject + mails[0]?.html), '...without being called unconfirmed');

  // No PO to support it: a person who can see the tag does.
  const t2 = openTruck(db, { bol: '7931' });
  const held = await receive(call, t2, { ...sibling(2), po: null, units: 5267 });
  eq(held.log.qty_check?.counted, false, 'with no PO read, nothing on the tag supports it, so it waits');
  const conf = await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units_confirmed: true });
  eq([conf.status, conf.qty_check?.counted, conf.qty_check?.confirmed_by], [200, true, 'Dana Dock'], '🔑 a person confirms it, and is named');
  cur = await call('truck-current', 'store=BL1');
  eq([cur.totals.units, cur.totals.units_unverified], [5267, 0], '...and it counts');
  // Fixing something else does not undo it, nor put the fixer's name on it.
  await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, pallet_name: 'FIXED NAME' }, 'u-mgr1');
  eq(rowOf(await call('truck-current', 'store=BL1'), 'PRM-10780-2').qty_check.confirmed_by, 'Dana Dock', 'an edit that leaves the quantity alone keeps the confirmation, and whose it is');
  eq((await call('truck-detail', `id=${t2}`)).history.map(h => [h.kind, h.by, h.confirmed, h.changes.length]),
    [['edited', 'Morgan Manager', false, 1], ['edited', 'Dana Dock', true, 0]], 'the history puts the confirmation on the change that made it, not on the later edit');
  mails.length = 0;
  await call('truck-down', { truck_id: t2 }); await settle();
  ok(/<strong>5,267 units confirmed by Dana Dock<\/strong>/.test(mails[0]?.html), '🛑 a confirmed one is still named in the email: nothing doubtful is counted silently');

  // Nor a number that changed underneath it, by a hand in the database rather than through an edit.
  db.prepare('UPDATE truck_pallets SET units = 6000 WHERE id = ?').run(held.log.id);
  eq([(await call('truck-detail', `id=${t2}`)).totals.units, (await call('truck-list', 'store=BL1')).rows.find(r => r.id === t2).units], [0, 0], 'a confirmation of 5,267 does not cover 6,000');
  db.prepare('UPDATE truck_pallets SET units = 5267 WHERE id = ?').run(held.log.id);

  // Confirming covers the number confirmed, never the next one.
  await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units: 6267 }, 'u-mgr1');
  eq((await call('truck-detail', `id=${t2}`)).totals.units_unverified, 6267, '🛑 a different quantity is not covered by the old confirmation');
  await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units: 5267 }, 'u-mgr1');
  eq((await call('truck-detail', `id=${t2}`)).totals.units, 0, '🛑 ...nor does going back to the first number revive it');
  // Taking a confirmation back.
  await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units_confirmed: true }, 'u-mgr1');
  await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units_confirmed: false }, 'u-mgr1');
  eq((await call('truck-detail', `id=${t2}`)).totals.units_unverified, 5267, 'unticking it takes the confirmation back');
  for (const v of ['true', 1, 'yes', {}]) {
    await call('truck-pallet-update', { id: held.log.id, ...held.scan.fields, units_confirmed: v }, 'u-mgr1');
    eq((await call('truck-detail', `id=${t2}`)).totals.units, 0, `units_confirmed: ${JSON.stringify(v)} confirms nothing`);
  }
  // Confirmed in the popup, as it is received.
  const t3 = openTruck(db, { bol: '7932', store: 'BL4' });
  eq((await call('truck-pallet-log', { truck_id: t3, ...sibling(3), po: null, units: 5267, units_confirmed: true }, 'u-su')).qty_check?.counted, true, 'it can be confirmed as it is received');
}

// ── 4. The rules, one tag at a time ────────────────────────────────────────
{
  const { db, env } = env0();
  const call = api(env);
  const judge = async (over, others = []) => {
    db.exec('DELETE FROM truck_pallets; DELETE FROM trucks; DELETE FROM truck_pallet_events');
    const t = openTruck(db);
    for (const o of others) await call('truck-pallet-log', { truck_id: t, ...sibling(20), ...o });
    const r = await call('truck-pallet-log', { truck_id: t, ...sibling(1), po: '5036', units: 5000, ...over });
    // The list judges in SQL and one truck in code: the two must never disagree about a total.
    const row = (await call('truck-list', 'store=BL1&limit=100')).rows.find(x => x.id === t), d = await call('truck-detail', `id=${t}`);
    eq(Object.fromEntries(Object.keys(d.totals).map(k => [k, row[k]])), d.totals, `list and read-back agree: ${JSON.stringify(over)}`);
    const c = r.qty_check;
    return c ? `${c.level}${c.counted ? '' : ' (not counted)'}` : 'fine';
  };
  const HOLD = 'hold (not counted)';
  for (const [over, want, why, others] of [
    [{ units: 1 }, 'fine', 'an ordinary tag'],
    [{ units: 999, po: null }, 'fine', 'below 1,000, a missing PO is only a missing PO'],
    [{ units: 1000, po: null }, HOLD, '1,000 with no PO'],
    [{ units: 1000 }, 'look', '1,000 with its own PO'],
    [{ units: 4200, po: '14001' }, 'look', '4,200 with a five-digit PO'],
    [{ units: 4200, po: 'RM1 - TJX' }, 'look', 'a WO that is words'],
    [{ units: 9999 }, 'look', '9,999 with its own PO'],
    [{ units: 10000 }, HOLD, '10,000 or more waits whatever else the tag says'],
    [{ units: 5036 }, HOLD, 'the quantity equals its own PO'],
    [{ units: 5036, po: '05036' }, HOLD, '...leading zeros and all'],
    [{ units: 5202, item_no: '5202' }, HOLD, 'the quantity equals its item number'],
    [{ units: 1078, truck_no: '1078' }, HOLD, 'the quantity equals its truck number'],
    [{ units: 1078, truck_no: null, barcode: 'PRM-1078-3' }, HOLD, '...or the truck number in its barcode'],
    [{ units: 4000, po: '1' }, HOLD, 'a one-digit PO is a quantity that landed in the PO'],
    [{ units: 4000, po: '$4' }, HOLD, 'a price is not a PO'],
    [{ units: 5267 }, HOLD, 'the PO on another pallet of this truck, even beside its own PO', [{ po: '5267' }]],
    [{ units: 5267 }, 'look', '...but not one on a different truck'],
    [{ units: null, po: '15' }, 'blank (not counted)', 'no quantity'],
  ]) eq(await judge(over, others), want, why);

  // A quantity that slid the other way, into the PO (six receipts did this before today).
  const t = openTruck(db, { store: 'BL4' });
  const r = await call('truck-pallet-log', { truck_id: t, ...sibling(7), po: '15', units: null }, 'u-su');
  ok(/PO \/ WO reads 15, which may be the quantity/.test(r.qty_check?.why), `a blank quantity beside a small PO says where it may be (${r.qty_check?.why})`);
  const cur = await call('truck-current', 'store=BL4', 'u-su');
  eq([cur.totals.pallets_no_units, cur.totals.units, cur.totals.pallets_unverified], [1, 0, 0], 'a blank quantity is counted as missing, not as unconfirmed');
  eq((await call('truck-list', 'store=BL4', 'u-su')).rows[0].pallets_no_units, 1, '...in the list too');
}

// Many on one truck are one line each kind, not a wall of them.
{
  const { db, env } = env0();
  const call = api(env), t = openTruck(db, { count: null });
  for (let n = 1; n <= 4; n++) {
    await call('truck-pallet-log', { truck_id: t, ...sibling(n), po: null, units: 2000 });
    await call('truck-pallet-log', { truck_id: t, ...sibling(n + 10), po: `70${n}1`, units: 3000 });
  }
  mails.length = 0;
  await call('truck-down', { truck_id: t }); await settle();
  const h = mails[0]?.html || '';
  ok(/<strong>8,000 units not confirmed<\/strong> on 4 pallets/.test(h) && !/2,000 units/.test(h), 'four held quantities are one line, with their sum');
  ok(/<strong>4 pallets of 1,000 units or more<\/strong>/.test(h) && !/3,000 units/.test(h), '...and so are four large ones');
}

// ── 5. Tags that do not read: missing PO, missing quantity, unreadable labels ──
{
  const { db, env } = env0();
  const call = api(env), t = openTruck(db);
  const noPo = await receive(call, t, { ...sibling(1), po: null });
  eq([noPo.scan.fields.po, noPo.scan.fields.units, noPo.log.qty_check], [null, 1, null], 'a missing PO leaves a small quantity alone');
  const noQty = await receive(call, t, { ...sibling(2), units: null });
  eq([noQty.scan.fields.units, noQty.log.qty_check?.level], [null, 'blank'], 'a missing quantity is blank, not zero and not a guess');
  const cur = await call('truck-current', 'store=BL1');
  eq([rowOf(cur, 'PRM-10780-1').missing, rowOf(cur, 'PRM-10780-2').missing], [['PO'], ['unit count']], 'the page is told which fields each tag is missing');

  // Nothing at all readable: words instead of JSON.
  reader = 'The photo is too blurred to read any label.';
  const bad = await call('truck-pallet-scan', { ...IMG, truck_id: t });
  eq([bad.status, bad.read], [200, 0], 'an unreadable tag is an empty form, not an error');
  ok(Object.values(bad.fields).every(v => v === null), '...with nothing invented');
  eq(bad.raw, reader, '...and what the reader said is handed back to be kept');
  eq((await call('truck-pallet-log', { truck_id: t, ...bad.fields })).status, 400, 'an empty form cannot be received');

  // units is a number on the tag, or it is nothing. "RM1 - TJX" used to become 1.
  for (const [raw, want] of [['1,240', 1240], ['240 units', 240], ['240', 240], [240, 240], ['Qty: 12', 12], ['12 ea.', 12],
    ['5267.0', 5267], ['0', 0], ['RM1 - TJX', null], ['12.5', null], ['$1.50', null], ['5 of 10', null], ['PRM-10780-5', null], ['12/15', null],
    ['-4', null], ['Sam Builder', null], ['', null], [null, null]]) {
    reader = { ...sibling(3), units: raw };
    eq((await call('truck-pallet-scan', { ...IMG, truck_id: t })).fields.units, want, `units ${JSON.stringify(raw)}`);
  }

  // The sibling count comes from a truck the caller may see, and its failure never costs the read.
  const t4 = openTruck(db, { store: 'BL4' });
  await call('truck-pallet-log', { truck_id: t4, ...sibling(30) }, 'u-su');
  reader = CREASED;
  ok(!/other pallet/.test((await call('truck-pallet-scan', { ...IMG, truck_id: t4 })).qty_check?.why), "🛑 nothing about another store's truck leaks into the reason");
  for (const id of [999, 'x', null]) eq((await call('truck-pallet-scan', { ...IMG, truck_id: id })).qty_check?.level, 'hold', `truck_id ${id}: the read still answers, and still judges the tag`);
}

// ── 6. Duplicate scans ─────────────────────────────────────────────────────
{
  const { db, call, t } = await bol7930();
  const again = await call('truck-pallet-log', { truck_id: t, ...CREASED, units_confirmed: true, ...IMG });
  eq([again.status, again.code], [409, 'DUPLICATE_BARCODE'], 'the creased tag scanned twice is refused as before');
  const cur = await call('truck-current', 'store=BL1');
  eq([cur.pallets.length, cur.totals.units, cur.totals.units_unverified], [10, 9, 5267], '...and moves neither total');
  eq(db.prepare("SELECT COUNT(*) AS n FROM truck_pallet_events WHERE after_json LIKE '%PRM-10780-5\"%'").get().n, 1, '...and records no second receipt');
}

// ── 7. What the reader said, and every change after ────────────────────────
{
  const { db, call, t, bad } = await bol7930();
  const id = bad.log.id;
  const ev = () => db.prepare('SELECT * FROM truck_pallet_events WHERE pallet_id = ? ORDER BY id').all(id);
  eq(JSON.parse(ev()[0].scan_raw), CREASED, '🔑 the reading itself is kept, word for word');
  eq([ev()[0].kind, ev()[0].actor, ev()[0].confirmed_by, JSON.parse(ev()[0].after_json).units], ['received', 'Dana Dock', null, 5267], '...with who received it and what was saved');

  // The correction, by an associate while the truck is on the dock.
  const fix = await call('truck-pallet-update', { id, ...sibling(5) });
  eq([fix.status, fix.qty_check], [200, null], 'PO and quantity corrected');
  const e = ev()[1];
  eq([e.kind, e.actor, JSON.parse(e.before_json).units, JSON.parse(e.before_json).po, JSON.parse(e.after_json).units, JSON.parse(e.after_json).po],
    ['edited', 'Dana Dock', 5267, null, 1, '5267'], '🔑 the old and new values are both kept, with who changed them');
  let cur = await call('truck-current', 'store=BL1');
  eq(cur.totals, { units: 10, units_unverified: 0, pallets_unverified: 0, pallets_no_units: 0 }, 'the corrected truck is ten units, nothing waiting');
  const h = (await call('truck-detail', `id=${t}`)).history.find(x => x.kind === 'edited');
  eq([h.barcode, h.by, h.changes], ['PRM-10780-5', 'Dana Dock', [{ field: 'po', from: null, to: '5267' }, { field: 'units', from: 5267, to: 1 }]],
    'the read-back lists the correction as from → to');

  // After Truck Down it is a manager's, as it was.
  await call('truck-down', { truck_id: t }); await settle();
  const no = await call('truck-pallet-update', { id, ...sibling(5), units: 2 });
  eq([no.status, no.code, ev().length], [403, 'NEED_MANAGER', 2], '🛑 an associate cannot correct a truck that is down, and nothing is recorded');
  eq((await call('truck-pallet-update', { id, ...sibling(5), units: 2 }, 'u-mgr2')).status, 200, 'a manager of that store can');
  // Removing one keeps what it was.
  eq((await call('truck-pallet-delete', { id }, 'u-mgr1')).status, 200, 'a manager removes the pallet');
  const last = ev().at(-1);
  eq([last.kind, last.actor, JSON.parse(last.before_json).units, last.after_json], ['removed', 'Morgan Manager', 2, null], '🔑 the removed pallet is still on the record');
  ok((await call('truck-detail', `id=${t}`)).history.some(x => x.kind === 'removed' && x.barcode === 'PRM-10780-5'), '...and in the read-back');

  // A value fixed in the popup, before it was ever saved, is a change from the reading.
  const { db: db2, env: env2 } = env0();
  const call2 = api(env2), t2 = openTruck(db2);
  await receive(call2, t2, CREASED, { edit: { po: '5267', units: '1' } });
  await receive(call2, t2, sibling(6));
  const h2 = (await call2('truck-detail', `id=${t2}`)).history;
  eq(h2.map(x => [x.kind, x.barcode, x.changes]), [['received', 'PRM-10780-5', [{ field: 'po', from: null, to: '5267' }, { field: 'units', from: 5267, to: 1 }]]],
    'fixed in the popup: the history shows the reading and what was saved, and a clean scan adds no line');
  // A client can send anything as the reading.
  await call2('truck-pallet-log', { truck_id: t2, ...sibling(8), scan_raw: 'x'.repeat(50000) });
  eq(db2.prepare('SELECT MAX(length(scan_raw)) AS n FROM truck_pallet_events').get().n, 2000, 'a reading is kept to 2,000 characters');
  await call2('truck-pallet-log', { truck_id: t2, ...sibling(9), scan_raw: { a: 1 } });
  eq((await call2('truck-detail', `id=${t2}`)).status, 200, '...and one that is not text does not break the read-back');

  // The change and its record land together or not at all.
  db2.exec("CREATE TRIGGER no_edit BEFORE INSERT ON truck_pallet_events WHEN NEW.kind = 'edited' BEGIN SELECT RAISE(ABORT, 'disk says no'); END");
  const id2 = db2.prepare("SELECT id FROM truck_pallets WHERE barcode = 'PRM-10780-6'").get().id;
  ok((await call2('truck-pallet-update', { id: id2, ...sibling(6), units: 77 })).status >= 500, 'a correction whose record fails is an error');
  eq(db2.prepare('SELECT units FROM truck_pallets WHERE id = ?').get(id2).units, 1, '🛑 ...and the pallet is unchanged');
}

// ── 8. Many trucks at once ─────────────────────────────────────────────────
{
  const { db, env } = env0();
  const call = api(env);
  const now = new Date().toISOString();
  const tr = db.prepare("INSERT INTO trucks (store, bol_no, opened_by, opened_at, closed_at) VALUES ('BL1', ?, 'x', ?, ?)");
  const pl = db.prepare("INSERT INTO truck_pallets (truck_id, store, barcode, po, units, logged_by, logged_at) VALUES (?, 'BL1', ?, ?, ?, 'x', ?)");
  db.exec('BEGIN');
  for (let i = 0; i < 150; i++) {
    const id = tr.run('B' + i, now, now).lastInsertRowid;
    pl.run(id, `P-${i}-1`, '5267', 1, now); pl.run(id, `P-${i}-2`, null, 5267, now); pl.run(id, `P-${i}-3`, '5036', 2000, now);
  }
  db.exec('COMMIT');
  const seen = recordStatements(env);
  const l = await call('truck-list', 'store=ALL&limit=2000', 'u-su');
  eq([l.rows?.length, l.rows?.every(r => r.units === 2001 && r.units_unverified === 5267 && r.pallets_unverified === 1)], [150, true],
    '🛑 150 trucks with one to hold each: past D1\'s 100 parameters, and every total is right');
  eq(nestedScans(db, seen), [], 'no query scans a table once per row');
}

// ── 9. The other two pages that share the reader are not held up by this ───
{
  const { db, env } = env0();
  db.exec(fs.readFileSync(path.join(repo, 'migration-058.sql'), 'utf8')); applyMigrationAlters(db, repo);
  const r = await api(env)('bin-dump-log', { store: 'BL1', ...CREASED, ...IMG }, 'u-mgr1');
  eq(r.status, 200, 'Bin Dump logs as before: its totals are a separate change');
  // The prompt: fewer values than labels is the case that slipped.
  asked.length = 0; reader = '{}';
  await api(env)('truck-pallet-scan', { ...IMG });
  ok(/FEWER VALUES THAN LABELS/.test(asked[0].system), 'the reader is told what to do when a value is hidden');
}

console.log(`\n${assertions} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
