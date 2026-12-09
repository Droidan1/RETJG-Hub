// Mark Out of Stock at FW2, whole pallets, and the pallet list (migration-109, Brian 2026-12-09).
//
// Driven through worker.fetch against node:sqlite, so the gates (business, page, financial, FW2) are the real ones.
// What has to hold:
//   - FW2 is a place to mark out for Bargain Lane's admins and superusers only, read by those who see the warehouse;
//     every store behaves as before.
//   - A pallet line snapshots the list's name and cost, counts pallets, has no retail price, and is in the month.
//   - The list: admins and superusers write it, MOS users read it; a bulk upload is all-or-nothing and merges.
//   - The tag read matches the list by item #, then name, and writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(a === b, `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const worker = await loadWorker(repo);
const realFetch = globalThis.fetch;

function env0() {
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-062.sql'), 'utf8'));
  applyMigrationAlters(db, repo);          // mos_entries.po (071) and .kind (109), now the table exists
  db.exec(fs.readFileSync(path.join(repo, 'migration-109.sql'), 'utf8').replace(/ALTER TABLE[^;]+;/g, ''));
  return { db, env };
}
const call = (url, opts = {}) => worker.fetch(req(url, opts), opts.env, ctx);
const json = async (r) => { try { return await r.json(); } catch { return {}; } };
const save = (env, user, rows) => call('/?action=mos-pallets-save', { method: 'POST', user, env, body: { rows } });
const list = async (env, user = 'u-admin') => (await json(await call('/?action=mos-pallets', { user, env }))).pallets || [];

console.log('\n── 1. The pallet list: who writes it, who reads it ──');
{
  const { env } = env0();
  let r = await save(env, 'u-admin', [{ name: 'Pallet Amazon IND8', cost: '125.50', item_no: '50201' }]);
  eq(r.status, 200, 'an admin adds a pallet');
  r = await save(env, 'u-su', [{ name: 'GM Mixed', cost: 90 }]);
  eq(r.status, 200, 'a superuser adds one');
  for (const u of ['u-mgr1', 'u-exec', 'u-staff']) {
    r = await save(env, u, [{ name: 'Sneaky', cost: 1 }]);
    eq(r.status, 403, `${u} cannot write the list`);
  }
  r = await call('/?action=mos-pallets-save', { method: 'GET', user: 'u-admin', env });
  ok(r.status !== 200, 'save is POST only');
  const p = await list(env, 'u-mgr1');
  eq(p.length, 2, 'a manager reads the list (to pick a pallet)');
  eq(p.find(x => x.name === 'Pallet Amazon IND8')?.cost_cents, 12550, '$125.50 is stored as 12550 cents');
  eq(p.find(x => x.name === 'GM Mixed')?.item_no, null, 'no item # is null, not ""');
  r = await call('/?action=mos-pallets', { user: 'u-staff', env });
  eq(r.status, 403, 'staff without the MOS page cannot read it');
}
{
  // An associate with the MOS page at view reads the list.
  const { db, env } = env0();
  db.prepare('UPDATE users SET pages = ?, pin_hash = ? WHERE id = ?').run(JSON.stringify({ mos: 'view' }), 'deadbeef', 'u-staff');
  await save(env, 'u-admin', [{ name: 'GM Mixed', cost: 90 }]);
  const r = await call('/?action=mos-pallets', { user: 'u-staff', env });
  eq(r.status, 200, 'an associate given MOS at view reads the list');
  const r2 = await save(env, 'u-staff', [{ name: 'X1', cost: 1 }]);
  eq(r2.status, 403, 'but cannot write it');
}

console.log('\n── 2. Bulk upload: checked whole, merged, never half-applied ──');
{
  const { env } = env0();
  await save(env, 'u-admin', [{ name: 'Pallet Amazon IND8', cost: '100', item_no: '50201' }]);
  // One bad row refuses the lot.
  let r = await save(env, 'u-admin', [
    { name: 'Toys Mixed', cost: '45' }, { name: 'Bad Cost', cost: 'abc' }, { name: 'Shoes', cost: '$1,200.00' },
  ]);
  let j = await json(r);
  eq(r.status, 400, 'a file with one bad row is refused');
  eq(j.errors?.[0]?.line, 2, 'and the refusal names the line');
  eq((await list(env)).length, 1, '🛑 and nothing from that file was written');
  // A duplicate inside the upload is refused too (case and spacing do not make a new pallet).
  r = await save(env, 'u-admin', [{ name: 'Toys Mixed', cost: 1 }, { name: ' toys   MIXED ', cost: 2 }]);
  j = await json(r);
  eq(r.status, 400, 'a name twice in one upload is refused');
  ok(/line 1/.test(j.error || ''), 'saying which line it repeats');
  // Merge: an existing name updates its cost and keeps its item # when the row leaves it blank.
  r = await save(env, 'u-admin', [
    { name: 'pallet amazon  ind8', cost: '130.25' }, { name: 'Toys Mixed', cost: 45 }, { name: 'Shoes', cost: '$1,200.00' },
  ]);
  j = await json(r);
  eq(r.status, 200, 'a clean upload saves');
  eq(j.added, 2, 'two pallets added');
  eq(j.updated, 1, 'one updated');
  const p = await list(env);
  eq(p.length, 3, 'nothing duplicated');
  const amz = p.find(x => x.name_key === undefined && x.name.toUpperCase() === 'PALLET AMAZON IND8');
  eq(amz?.cost_cents, 13025, 'the listed pallet took the new cost');
  eq(amz?.item_no, '50201', 'and kept its item # (the row left it blank)');
  eq(p.find(x => x.name === 'Shoes')?.cost_cents, 120000, '"$1,200.00" reads');
  // Costs that must not read.
  for (const bad of ['-5', '1.234', '1,00', '1000000', '', null, 'free']) {
    const rr = await save(env, 'u-admin', [{ name: 'Probe', cost: bad }]);
    eq(rr.status, 400, `cost ${JSON.stringify(bad)} is refused`);
  }
  eq((await save(env, 'u-admin', [{ name: 'Zero', cost: '0' }])).status, 200, 'a $0 pallet is allowed (a donation is real)');
  eq((await save(env, 'u-admin', [{ name: 'x', cost: 1 }])).status, 400, 'a one-letter name is refused');
  eq((await save(env, 'u-admin', [{ name: 'Item junk', cost: 1, item_no: '50<b>' }])).status, 400, 'an item # with markup is refused');
  eq((await save(env, 'u-admin', [])).status, 400, 'an empty upload is refused');
  eq((await save(env, 'u-admin', Array.from({ length: 2001 }, (_, i) => ({ name: 'P' + i, cost: 1 })))).status, 400, 'over 2,000 rows is refused');
}

console.log('\n── 3. Editing one pallet, and deleting one ──');
{
  const { env } = env0();
  await save(env, 'u-admin', [{ name: 'Toys Mixed', cost: 45, item_no: '50100' }, { name: 'Shoes', cost: 80 }]);
  let p = await list(env);
  const toys = p.find(x => x.name === 'Toys Mixed');
  let r = await save(env, 'u-admin', [{ id: toys.id, name: 'Toys Mixed A', cost: 50, item_no: '' }]);
  eq(r.status, 200, 'an edit by id saves');
  p = await list(env);
  eq(p.find(x => x.id === toys.id)?.name, 'Toys Mixed A', 'it renames');
  eq(p.find(x => x.id === toys.id)?.item_no, null, 'and an edit CAN clear the item #');
  r = await save(env, 'u-admin', [{ id: toys.id, name: 'shoes', cost: 1 }]);
  eq(r.status, 409, 'renaming onto another listed pallet is refused');
  eq((await list(env)).find(x => x.id === toys.id)?.cost_cents, 5000, 'and changes nothing');
  r = await save(env, 'u-admin', [{ id: 999, name: 'Ghost', cost: 1 }]);
  eq(r.status, 404, 'an id that is gone is a 404, not an insert');
  r = await call('/?action=mos-pallets-delete', { method: 'POST', user: 'u-mgr1', env, body: { id: toys.id } });
  eq(r.status, 403, 'a manager cannot delete a pallet');
  r = await call('/?action=mos-pallets-delete', { method: 'POST', user: 'u-admin', env, body: { id: toys.id } });
  eq(r.status, 200, 'an admin can');
  eq((await list(env)).length, 1, 'it is gone');
  r = await call('/?action=mos-pallets-delete', { method: 'POST', user: 'u-admin', env, body: { id: toys.id } });
  eq(r.status, 404, 'deleting it twice is a 404');
}

console.log('\n── 4. Marking out a pallet ──');
{
  const { db, env } = env0();
  await save(env, 'u-admin', [{ name: 'Pallet Amazon IND8', cost: '125.50', item_no: '50201' }]);
  const pal = (await list(env))[0];
  const log = (user, body) => call('/?action=mos-log', { method: 'POST', user, env, body });
  let r = await log('u-mgr1', { store: 'BL1', kind: 'pallet', pallet_id: pal.id, qty: 2, reason: 'Damaged', barcode: 'prm-10490-30' });
  let j = await json(r);
  eq(r.status, 200, 'a manager marks out two pallets at their store');
  eq(j.kind, 'pallet', 'the answer says it was a pallet');
  const row = db.prepare('SELECT * FROM mos_entries WHERE id = ?').get(j.id);
  eq(row.kind, 'pallet', 'the row is a pallet line');
  eq(row.qty, 2, 'qty counts pallets');
  eq(row.unit_cost_cents, 12550, 'the pallet cost is snapshotted');
  eq(row.unit_price_cents, null, 'a pallet has no retail price (NULL, never 0)');
  eq(row.description, 'Pallet Amazon IND8', 'the name is snapshotted');
  eq(row.item_no, '50201', 'and its item #');
  eq(row.code, 'PRM-10490-30', 'the tag barcode is the line code, upper-cased');
  // A later price change does not rewrite the line.
  await save(env, 'u-admin', [{ id: pal.id, name: 'Pallet Amazon IND8', cost: 1, item_no: '50201' }]);
  eq(db.prepare('SELECT unit_cost_cents FROM mos_entries WHERE id = ?').get(j.id).unit_cost_cents, 12550,
     '🔑 a later cost change does not rewrite the past line');
  // No barcode / a junk barcode → PALLET.
  r = await log('u-mgr1', { store: 'BL1', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Stolen', barcode: '<script>' });
  eq(db.prepare('SELECT code FROM mos_entries WHERE id = ?').get((await json(r)).id).code, 'PALLET', 'a barcode with markup is not kept');
  // Refusals.
  eq((await log('u-mgr1', { store: 'BL1', kind: 'pallet', pallet_id: 999, qty: 1, reason: 'Stolen' })).status, 400, 'an unknown pallet is refused');
  eq((await log('u-mgr1', { store: 'BL1', kind: 'pallet', qty: 1, reason: 'Stolen' })).status, 400, 'no pallet is refused');
  eq((await log('u-mgr1', { store: 'BL1', kind: 'pallet', pallet_id: pal.id, qty: '1.5', reason: 'Stolen' })).status, 400, 'half a pallet is refused');
  eq((await log('u-mgr1', { store: 'BL1', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Lost' })).status, 400, 'a made-up reason is refused');
  eq((await log('u-mgr1', { store: 'BL4', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Stolen' })).status, 403, "another store's pallet is refused");
  eq((await log('u-staff', { store: 'BL1', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Stolen' })).status, 403, 'staff without the page are refused');
  // The month: pallet cost is in shrink, and a pallet is not "a sticker with no price".
  r = await call('/?action=mos-list&store=BL1', { user: 'u-mgr1', env });
  j = await json(r);
  eq(r.status, 200, 'the log lists');
  const m = j.months[0];
  eq(m.lines, 2, 'both pallet lines are in the month');
  eq(m.pallets, 3, 'pallets are counted as pallets');
  eq(m.units, 0, 'and not as units');
  // Two pallets at $125.50, then one at $1.00 — the cost was changed between the two saves.
  eq(m.cost_cents, 2 * 12550 + 100, 'the month cost includes them, each at the cost it was saved with');
  eq(m.shrink_cents, 2 * 12550 + 100, 'as shrink');
  eq(m.lines_without_price, 0, '🔑 a pallet is not counted as a sticker missing its price');
  ok(j.rows.every(x => x.kind === 'pallet'), 'rows carry kind');
  // A sticker line is unchanged: kind null.
  env.SALES_SNAPSHOTS.put('sticker:category-codes:BL1', JSON.stringify({ map: { 'FG BL TOYS': '50100' }, field: 'code', codes: [], at: new Date().toISOString() }));
  r = await log('u-mgr1', { store: 'BL1', code: 'BL-50100', qty: 1, reason: 'Stolen' });
  eq(r.status, 200, 'a sticker still marks out');
  eq(db.prepare('SELECT kind FROM mos_entries WHERE id = ?').get((await json(r)).id).kind, null, 'with kind NULL');
  j = await json(await call('/?action=mos-list&store=BL1', { user: 'u-mgr1', env }));
  eq(j.months[0].lines_without_price, 1, 'and a priceless sticker still counts as one without a price');
  eq(j.months[0].units, 1, 'its unit is a unit');
  eq(j.months[0].pallets, 3, 'beside the three pallets');
}

console.log('\n── 5. FW2 ──');
{
  const { db, env } = env0();
  // An executive who holds every open store sees the warehouse (backroomSeesWarehouse), as in test-backroom-locations.
  const OPEN = '["BL1","BL2","BL4","BL14","BL16"]';
  db.prepare("UPDATE user_grants SET units = ? WHERE user_id = 'u-exec'").run(OPEN);
  db.prepare("UPDATE users SET stores = ? WHERE id = 'u-exec'").run(OPEN);
  await save(env, 'u-admin', [{ name: 'GM Mixed', cost: 90 }]);
  const pal = (await list(env))[0];
  const log = (user, body) => call('/?action=mos-log', { method: 'POST', user, env, body });
  let r = await log('u-admin', { store: 'FW2', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Damaged' });
  eq(r.status, 200, 'an admin marks a pallet out at FW2');
  const id = (await json(r)).id;
  eq(db.prepare('SELECT store FROM mos_entries WHERE id = ?').get(id).store, 'FW2', 'filed under FW2');
  eq((await log('u-su', { store: 'fw2', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Store Use' })).status, 200, 'a superuser too (any case)');
  eq((await log('u-mgr1', { store: 'FW2', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Damaged' })).status, 403, 'a manager cannot mark out at FW2');
  r = await log('u-exec', { store: 'FW2', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Damaged' });
  eq(r.status, 403, 'an executive cannot either (sees, does not write)');
  eq((await json(r)).code, 'ADMIN_ONLY', 'and is told why');
  // Stickers at FW2 too.
  env.SALES_SNAPSHOTS.put('sticker:category-codes:BL1', JSON.stringify({ map: { 'FG BL TOYS': '50100' }, field: 'code', codes: [], at: new Date().toISOString() }));
  r = await call('/?action=mos-lookup&store=FW2&code=BL-50100-2', { user: 'u-admin', env });
  eq(r.status, 200, 'a sticker looks up at FW2 (named from a store catalogue)');
  eq((await json(r)).description, 'FG BL TOYS', 'with its name');
  eq((await call('/?action=mos-lookup&store=FW2&code=BL-50100-2', { user: 'u-mgr1', env })).status, 403, 'not for a manager');
  r = await log('u-admin', { store: 'FW2', code: 'BL-50100-2', qty: 3, reason: 'Expired' });
  eq(r.status, 200, 'a sticker marks out at FW2');
  // Reading FW2's log.
  r = await call('/?action=mos-list&store=FW2', { user: 'u-exec', env });
  eq(r.status, 200, 'an executive who holds every store reads FW2');
  eq((await json(r)).rows.length, 3, 'all three FW2 lines');
  eq((await call('/?action=mos-list&store=FW2', { user: 'u-mgr2', env })).status, 403, 'a manager cannot read FW2');
  r = await call('/?action=mos-list&store=ALL', { user: 'u-mgr2', env });
  ok(!(await json(r)).rows.some(x => x.store === 'FW2'), '🛑 and "All stores" for a manager leaves FW2 out');
  r = await call('/?action=mos-list&store=ALL', { user: 'u-admin', env });
  eq((await json(r)).rows.filter(x => x.store === 'FW2').length, 3, '"All stores" for an admin includes FW2');
  // An executive scoped to some stores does not see the warehouse.
  db.prepare("UPDATE user_grants SET units = ? WHERE user_id = 'u-exec'").run('["BL1"]');
  db.prepare("UPDATE users SET stores = ? WHERE id = 'u-exec'").run('["BL1"]');
  eq((await call('/?action=mos-list&store=FW2', { user: 'u-exec', env })).status, 403, 'a scoped executive cannot read FW2');
  r = await call('/?action=mos-list&store=ALL', { user: 'u-exec', env });
  ok(!(await json(r)).rows.some(x => x.store === 'FW2'), 'nor see it under All stores');
  // Edit and remove an FW2 line: admin yes, manager no.
  eq((await call('/?action=mos-update', { method: 'POST', user: 'u-admin', env, body: { id, qty: 2, reason: 'Stolen' } })).status, 200, 'an admin edits an FW2 line');
  eq((await call('/?action=mos-update', { method: 'POST', user: 'u-mgr1', env, body: { id, qty: 2, reason: 'Stolen' } })).status, 403, 'a manager cannot');
  eq((await call('/?action=mos-delete', { method: 'POST', user: 'u-mgr1', env, body: { id } })).status, 403, 'nor remove it');
  eq((await call('/?action=mos-delete', { method: 'POST', user: 'u-admin', env, body: { id } })).status, 200, 'an admin removes it');
  // Other non-stores stay refused.
  eq((await log('u-admin', { store: 'LIVE', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Damaged' })).status, 400, 'LIVE is not a MOS location');
  eq((await log('u-admin', { store: 'FW3', kind: 'pallet', pallet_id: pal.id, qty: 1, reason: 'Damaged' })).status, 400, 'nor a made-up one');
}

console.log('\n── 6. Reading a pallet tag ──');
{
  const { db, env } = env0();
  env.ANTHROPIC_API_KEY = 'test-key';
  await save(env, 'u-admin', [
    { name: 'PALLET AMAZON IND8', cost: 125, item_no: '50201' },
    { name: 'FG BL CONSUMABLES - FOOD - SNACKS', cost: 60, item_no: '50007' },
    { name: 'Snacks B', cost: 70, item_no: '50007' },
  ]);
  const reply = (fields) => { globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(fields) }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const scan = (user = 'u-mgr1') => call('/?action=mos-pallet-scan', { method: 'POST', user, env, body: { image_b64: 'aGVsbG8=', media_type: 'image/jpeg' } });
  const before = db.prepare('SELECT COUNT(*) n FROM mos_entries').get().n;

  reply({ barcode: 'PRM-10490-30', item_no: '50201', pallet_name: 'something misread', units: '1' });
  let j = await json(await scan());
  eq(j.match?.name, 'PALLET AMAZON IND8', 'a unique item # matches, whatever the name read');
  eq(j.match_by, 'item', 'by item');
  eq(j.fields.barcode, 'PRM-10490-30', 'the barcode comes back for the line');

  reply({ item_no: '50007', pallet_name: 'FG BL CONSUMABLES - FOOD -  SNACKS' });
  j = await json(await scan());
  eq(j.match?.name, 'FG BL CONSUMABLES - FOOD - SNACKS', 'an item # two pallets share falls to the name');
  eq(j.match_by, 'name', 'by name');

  reply({ item_no: '50007', pallet_name: 'nothing like it' });
  j = await json(await scan());
  eq(j.match, null, 'a shared item # with no name match is no match — the person picks');

  reply({ item_no: null, pallet_name: 'pallet amazon ind8' });
  j = await json(await scan());
  eq(j.match?.name, 'PALLET AMAZON IND8', 'no item # read: matched by name');

  reply({});
  j = await json(await scan());
  eq(j.ok, true, 'an unreadable tag is still an answer');
  eq(j.match, null, 'with no match');

  globalThis.fetch = async () => new Response('overloaded', { status: 529 });
  eq((await scan()).status, 502, 'a failed read is a 502 the page can explain');

  eq(db.prepare('SELECT COUNT(*) n FROM mos_entries').get().n, before, '🛑 scanning wrote nothing');
  eq((await scan('u-staff')).status, 403, 'staff without the page cannot scan');
  env.ANTHROPIC_API_KEY = '';
  eq((await scan()).status, 400, 'no key on this environment: refused, not a crash');
  globalThis.fetch = realFetch;
}

console.log('\n── 7. Before migration-109 ──');
{
  const { db, env } = makeEnv(repo);
  db.exec(fs.readFileSync(path.join(repo, 'migration-062.sql'), 'utf8'));
  let r = await call('/?action=mos-pallets', { user: 'u-admin', env });
  eq(r.status, 503, 'the list answers 503 NOT_MIGRATED, not a 500');
  eq((await json(r)).code, 'NOT_MIGRATED', 'and says why');
  r = await save(env, 'u-admin', [{ name: 'GM Mixed', cost: 1 }]);
  eq(r.status, 503, 'saving too');
}

console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
