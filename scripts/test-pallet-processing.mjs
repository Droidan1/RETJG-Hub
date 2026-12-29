// Pallet Processing (migration-123, Brian 2026-12-29): the worker's side.
//
// Driven through worker.fetch against node:sqlite, so every gate (business, page, store, office) is the real one.
// What has to hold:
//   - A pallet may become only what its type allows; anything else needs a note and is flagged, never refused.
//   - A tag is processed once, across stores, even from two phones at the same moment.
//   - Counts save as they go, and two people on one pallet cannot overwrite each other unseen.
//   - The office ticks the counts it was shown, not ones changed since; after that the pallet is locked.
//   - Executives see and never count; associates only by grant; the office's four actions by no grant at all.
// Every pallet, person and count here is made up.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, ctx, req, recordStatements, nestedScans } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let assertions = 0, failures = 0;
const ok = (c, m) => { assertions++; if (!c) { failures++; console.error('  FAIL ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const worker = await loadWorker(repo);
const realFetch = globalThis.fetch, realNow = Date.now;
const SQL = fs.readFileSync(path.join(repo, 'migration-123.sql'), 'utf8');
const PNG = 'iVBORw0KGgo=';
const DBS = new WeakMap(), IDS = new WeakMap();
// The harness's own people, renamed: no real address is written here.
function env0() {
  const e = makeEnv(repo); e.db.exec(SQL);
  for (const [id, name] of [['u-mgr1', 'Morgan'], ['u-mgr2', 'Riley'], ['u-admin', 'Sam']]) e.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
  DBS.set(e.env, e.db); IDS.set(e.env, new Map());
  return e;
}
const go = async (env, action, { user = 'u-mgr1', body, q = '' } = {}) => {
  const r = await worker.fetch(req(`/?action=${action}${q}`, { user, method: body === undefined ? 'GET' : 'POST', body }), env, ctx);
  let j = {}; try { j = await r.clone().json(); } catch { /* a photo */ }
  return { status: r.status, j, r };
};
let n = 100000, saves = 0;
const tagNo = () => `P-120126-${++n}`, id0 = () => `save-${String(++saves).padStart(6, '0')}`;
const start = (env, o = {}, user) => go(env, 'pallet-start', { user, body: { store: 'BL1', tag: tagNo(), type: '50202', units: 1, start_id: id0(), ...o } });
const linesNow = (env, id) => Object.fromEntries(DBS.get(env).prepare('SELECT item_no, units FROM pallet_lines WHERE pallet_id = ? AND units > 0').all(id).map(l => [l.item_no, l.units]));
// One count. `was` is written here as the number the phone was showing; what goes out is the id of the save that put it
// there, which is remembered for each number.
const line = async (env, id, item, units, was = null, { user, save = id0(), ...more } = {}) => {
  const k = `${id}:${item}:`;
  const r = await go(env, 'pallet-line', { user, body: { id, item, units, save, was: was === null ? null : IDS.get(env).get(k + was) || 'never-saved', ...more } });
  if (r.status === 200) IDS.get(env).set(k + units, save);
  return r;
};
// Finish with the counts as they stand when they add up to `units`; otherwise with some other count.
const finish = (env, id, units, { user, ...more } = {}) => {
  const now = linesNow(env, id), same = Object.values(now).reduce((a, x) => a + x, 0) === units;
  return go(env, 'pallet-finish', { user, body: { id, lines: same ? now : { 50251: units }, ...more } });
};
// Runs `f` just before the statement starting like `sql` is prepared: another phone, in the gap between a check and its write.
const before = (env, sql, f) => {
  const real = env.DB.prepare;
  env.DB.prepare = function (q) { if (q.replace(/\s+/g, ' ').trim().startsWith(sql)) { env.DB.prepare = real; f(); } return real.call(env.DB, q); };
};
const board = async (env, user = 'u-mgr1', q = '') => (await go(env, 'pallet-board', { user, q })).j;
// A finished pallet, in one go.
const made = async (env, o = {}, lines = [['50251', 3]], user) => {
  const p = (await start(env, o, user)).j.pallet;
  for (const [i, u, note] of lines) await line(env, p.id, i, u, null, { note, user });
  return (await finish(env, p.id, lines.reduce((a, l) => a + l[1], 0), { user })).j.pallet;
};

console.log('\n── 1. The lists the migration seeds ──');
{
  const { db, env } = env0();
  db.exec(SQL);
  const b = await board(env);
  eq([b.items.length, b.types.length], [59, 12], 'run twice, the lists are as they were');
  const scg = b.types.find(t => t.no === '50430');
  const seasonal = b.items.filter(i => /SEASONAL|VALENTINES FOOD|CHRISTMAS/.test(i.name)).map(i => i.no).sort();
  eq([...scg.items].sort(), seasonal, 'SCG can become every seasonal item (Brian: "add all the seasonal pairings")');
  ok(!scg.any, 'and only those');
  eq(b.types.find(t => t.no === '50306').items, ['10390'], 'HOME KITCHEN becomes KITCHEN');
  eq(b.types.find(t => t.no === '50310').items, ['10400'], 'BAGS becomes ACCESSORIES');
  ok(b.types.find(t => t.no === '50202').any, 'a TJX pallet can be anything');
  const nos = new Set(b.items.map(i => i.no));
  ok(b.types.every(t => t.items.every(i => nos.has(i))), 'every pairing names an item on the list');
  ok(b.types.every(t => !nos.has(t.no)), 'no number is both a pallet type and a sellable item');
  eq(b.items.slice(0, 3).map(i => i.no), ['50251', '10392', '10377'], 'the usual items come first');
  // An edit survives a second run.
  await go(env, 'pallet-type-save', { user: 'u-admin', body: { type: '50186', any: true } });
  db.exec(SQL);
  ok((await board(env)).types.find(t => t.no === '50186').any, "a second run does not undo the office's edit");
}

console.log('\n── 2. Starting a pallet ──');
{
  const { env } = env0();
  let r = await start(env, { tag: ' prm-10500-7 ' });
  eq([r.status, r.j.pallet.tag, r.j.pallet.type_name, r.j.pallet.status], [200, 'PRM-10500-7', 'PALLET TJX', 'open'], 'a tag starts a pallet, tidied');
  eq(r.j.pallet.started_by, 'Morgan', 'and says who');
  for (const [bad, code] of [[{ tag: 'PRM-10500' }, 'BAD_TAG'], [{ tag: 'P-120126-1234' }, 'BAD_TAG'], [{ tag: '' }, 'BAD_TAG'], [{ tag: '50006' }, 'BAD_TAG'],
    [{ type: '502' }, 'BAD_TYPE'], [{ type: '50202-3' }, 'BAD_TYPE'], [{ units: 0 }, 'BAD_UNITS'], [{ units: '' }, 'BAD_UNITS'], [{ units: 1.5 }, 'BAD_UNITS'], [{ units: -1 }, 'BAD_UNITS']]) {
    r = await start(env, bad);
    eq([r.status, r.j.code], [400, code], `${JSON.stringify(bad)} is refused`);
  }
  r = await start(env, { type: '59999', name: 'fgp tjx - other - lamps' });
  eq(r.j.pallet.type_name, 'FGP TJX - OTHER - LAMPS', "a new pallet type starts, with the tag's own name kept");
  eq((await start(env, { store: 'BL4' })).status, 403, 'not for a store that is not theirs');
  eq((await start(env, { store: 'BL8' }, 'u-admin')).status, 409, 'nor for a closed store');
  eq((await start(env, { store: 'BL99' })).status, 400, 'nor for no store');

  // No tag: the type from the list, and a photo.
  r = await go(env, 'pallet-start', { body: { store: 'BL1', start_id: id0(), no_tag: true, type: '50202' } });
  eq([r.status, r.j.code], [400, 'NO_PHOTO'], 'no tag needs a photo');
  r = await go(env, 'pallet-start', { body: { store: 'BL1', start_id: id0(), no_tag: true, type: '59999', image_b64: PNG } });
  eq([r.status, r.j.code], [400, 'BAD_TYPE'], 'and a type from the list');
  eq(env.MEDIA._store.size, 0, 'a refusal leaves no photo behind');
  r = await go(env, 'pallet-start', { body: { store: 'BL1', start_id: id0(), no_tag: true, type: '50202', image_b64: PNG, media_type: 'image/png' } });
  eq([r.status, r.j.pallet.tag, r.j.pallet.tag_units, r.j.pallet.photo], [200, null, 1, true], 'then it starts');
  const id = r.j.pallet.id;
  eq((await go(env, 'pallet-start', { body: { store: 'BL1', start_id: id0(), no_tag: true, type: '50202', image_b64: PNG } })).status, 200, 'and a second one with no tag is not a repeat');
  r = await go(env, 'pallet-photo', { q: `&id=${id}` });
  eq([r.status, r.r.headers.get('content-type')], [200, 'image/png'], 'the photo opens');
  eq((await go(env, 'pallet-photo', { q: `&id=${id}`, user: 'u-staff' })).status, 403, 'not for someone without the page');
  const other = await go(env, 'pallet-start', { user: 'u-mgr2', body: { store: 'BL4', start_id: id0(), no_tag: true, type: '50202', image_b64: PNG } });
  eq((await go(env, 'pallet-photo', { q: `&id=${other.j.pallet.id}` })).status, 403, "nor for another store's pallet");
}

console.log('\n── 3. A tag is processed once ──');
{
  const { db, env } = env0();
  const tag = 'PRM-10501-3';
  const a = (await start(env, { tag })).j.pallet;
  let r = await start(env, { tag: tag.toLowerCase(), image_b64: PNG });
  eq([r.status, r.j.code, r.j.match.open, r.j.match.id], [409, 'DUPLICATE_TAG', true, a.id], 'a tag in progress is refused, whatever its case');
  eq(env.MEDIA._store.size, 0, 'and its photo is not kept');
  r = await start(env, { tag, store: 'BL4' }, 'u-mgr2');
  eq([r.status, r.j.match.by], [409, 'Morgan'], 'at another store too, named to someone who holds both');
  const b4 = (await start(env, { store: 'BL4', tag: 'PRM-10501-4' }, 'u-mgr2')).j.pallet;
  r = await start(env, { tag: 'PRM-10501-4' });
  eq([r.status, Object.keys(r.j.match).sort()], [409, ['day', 'open', 'same_store']], "🛑 another store's pallet gives its day and nothing else");
  ok(b4.id > 0, '(it had started)');
  await line(env, a.id, '50251', 4);
  await finish(env, a.id, 4);
  r = await start(env, { tag });
  eq([r.status, r.j.match.open, r.j.match.units], [409, false, 4], 'a finished one says how many units it made');
  // Two phones at once: the write itself holds the rule.
  const both = await Promise.all([start(env, { tag: 'PRM-10501-9', image_b64: PNG }), start(env, { tag: 'PRM-10501-9', image_b64: PNG })]);
  eq(both.map(x => x.status).sort(), [200, 409], '🛑 two phones on one tag: one starts it');
  eq(db.prepare("SELECT COUNT(*) AS n FROM pallet_jobs WHERE tag = 'PRM-10501-9'").get().n, 1, 'one row');
  eq(env.MEDIA._store.size, 1, 'one photo');
  // The same press sent twice: its answer was lost.
  const once = { tag: 'PRM-10502-1', image_b64: PNG, start_id: 'press-000001' };
  const s1 = await start(env, once), s2 = await start(env, once);
  eq([s2.status, s2.j.pallet.id], [200, s1.j.pallet.id], 'the same start sent twice opens the pallet it started');
  const nt = { store: 'BL1', start_id: 'press-000002', no_tag: true, type: '50202', image_b64: PNG };
  const n1 = await go(env, 'pallet-start', { body: nt }), n2 = await go(env, 'pallet-start', { body: nt });
  eq([n2.status, n2.j.pallet.id], [200, n1.j.pallet.id], '🛑 with no tag too: one pallet, not two');
  eq((await go(env, 'pallet-start', { user: 'u-mgr2', body: { ...nt, store: 'BL4' } })).status, 409, "never another store's");
  eq(env.MEDIA._store.size, 3, 'and one photo each');
  // Cancelled, or over a year old: free again.
  const c = both.find(x => x.status === 200).j.pallet;
  eq((await go(env, 'pallet-cancel', { body: { id: c.id } })).status, 200, 'an open pallet can be cancelled');
  eq((await start(env, { tag: 'PRM-10501-9' })).status, 200, 'and its tag scanned again');
  eq((await go(env, 'pallet-cancel', { body: { id: a.id } })).status, 409, 'a finished one cannot be cancelled');
  db.prepare("UPDATE pallet_jobs SET started_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(a.id);
  eq((await start(env, { tag })).status, 200, 'truck numbers come round again: after a year the tag is free');
}

console.log('\n── 4. Counting, saved as they go ──');
{
  const { db, env } = env0();
  const p = (await start(env)).j.pallet;
  let r = await line(env, p.id, '50251', 3);
  eq([r.status, r.j.units], [200, 3], 'an item and its count save');
  r = await line(env, p.id, '50251', 5, 3, { save: 'phone-a-0001' });
  eq(r.status, 200, 'and change');
  r = await line(env, p.id, '50251', 6, 3);
  eq([r.status, r.j.code, r.j.pallet.lines[0].units], [409, 'CHANGED', 5], '🛑 a count changed by someone else is not overwritten, and comes back');
  r = await line(env, p.id, '50251', 5, 3, { save: 'phone-a-0001' });
  eq(r.status, 200, 'the same save sent twice (its answer was lost) is fine');
  r = await line(env, p.id, '50251', 5, 3);
  eq(r.status, 409, "🛑 another person's save of the same number is not taken for it: two phones each adding one would lose one");
  r = await line(env, p.id, '50251', 9, null);
  eq(r.status, 409, 'adding an item someone else just added asks too');
  eq((await line(env, p.id, '50251', 5, null)).status, 409, 'even with the same count');
  eq((await go(env, 'pallet-line', { body: { id: p.id, item: '50251', units: 6, was: null } })).j.code, 'BAD_BODY', 'a save with no id is refused');
  for (const u of [-1, 1.5, 'abc', 100000, null]) eq((await line(env, p.id, '50251', u, 5)).status, 400, `a count of ${JSON.stringify(u)} is refused`);
  eq((await line(env, p.id, '59999', 1)).j.code, 'BAD_ITEM', 'an item off the sellable list is refused');
  const rm = (was) => go(env, 'pallet-line', { body: { id: p.id, item: '50251', remove: true, was } });
  await line(env, p.id, '50251', 8, 5, { save: 'phone-b-0001', user: 'u-mgr2' });
  r = await rm('phone-a-0001');
  eq([r.status, r.j.pallet.lines[0].units], [409, 8], '🛑 Remove does not take away a count someone else has changed');
  r = await rm('phone-b-0001');
  eq([r.status, (await board(env)).pallets[0].lines.length], [200, 0], 'an item can be removed');
  eq((await rm('phone-b-0001')).status, 200, 'twice is fine');
  eq((await line(env, p.id, '10392', 2, null, { user: 'u-mgr2' })).status, 200, 'a second manager of the store can help');
  eq((await line(env, (await start(env, { store: 'BL4' }, 'u-mgr2')).j.pallet.id, '10392', 2)).status, 403, "not on another store's pallet");
  eq((await line(env, 9999, '10392', 2)).status, 404, 'nor one that does not exist');
  // Finished by the other phone between this save's check and its write.
  const late = (await start(env)).j.pallet; await line(env, late.id, '50251', 1);
  before(env, 'UPDATE pallet_lines SET units', () => db.prepare("UPDATE pallet_jobs SET status = 'review' WHERE id = ?").run(late.id));
  r = await line(env, late.id, '50251', 9, 1);
  eq([r.status, linesNow(env, late.id)], [409, { 50251: 1 }], '🛑 a save that lands as the pallet is finished changes nothing');
  eq(db.prepare('SELECT updated_by FROM pallet_lines WHERE pallet_id = ?').get(p.id).updated_by, 'Riley', 'each count keeps who made it');
}

console.log('\n── 5. What a pallet may become ──');
{
  const { env } = env0();
  let p = (await start(env, { type: '50430' })).j.pallet;
  eq((await line(env, p.id, '10383', 40)).status, 200, 'a seasonal pallet takes Easter');
  let r = await line(env, p.id, '10390', 2);
  eq([r.status, r.j.code], [400, 'NEED_NOTE'], '🛑 kitchen on a seasonal pallet needs a note');
  r = await line(env, p.id, '10390', 2, null, { note: '  Mugs   at the bottom ' });
  eq(r.status, 200, 'and is let through with one');
  r = await finish(env, p.id, 42);
  eq(r.j.pallet.lines.map(l => [l.item, l.off, l.note]), [['10383', false, null], ['10390', true, 'Mugs at the bottom']], 'flagged for the office');
  p = (await start(env, { type: '14279', units: 41 })).j.pallet;
  eq((await line(env, p.id, '14279', 41)).status, 200, 'a pallet that is already sellable becomes itself');
  eq((await line(env, p.id, '10379', 1)).j.code, 'NEED_NOTE', 'and only itself');
  p = (await start(env, { type: '59999' })).j.pallet;
  eq((await line(env, p.id, '10390', 2)).status, 200, 'a new pallet type can become anything');
  // The office widens the list before the store finishes: judged as it stands at the finish.
  p = (await start(env, { type: '50186' })).j.pallet;
  await line(env, p.id, '50054', 6, null, { note: 'Towels' });
  await go(env, 'pallet-type-save', { user: 'u-admin', body: { type: '50186', items: ['50055', '50054'] } });
  r = await finish(env, p.id, 6);
  eq(r.j.pallet.lines[0].off, false, 'an item since added to the list is not flagged');
}

console.log('\n── 6. Finishing ──');
{
  const { env } = env0();
  let p = (await start(env)).j.pallet;
  eq((await finish(env, p.id, 0)).j.code, 'NOTHING', 'an empty pallet cannot be finished');
  await line(env, p.id, '50251', 3); await line(env, p.id, '10392', 0);
  let r = await finish(env, p.id, 3);
  eq([r.status, r.j.code, r.j.item], [400, 'NEED_UNITS', '10392'], 'an item with no count is asked about');
  await line(env, p.id, '10392', 2, 0);
  r = await finish(env, p.id, 4);
  eq([r.status, r.j.code], [409, 'CHANGED'], '🛑 a total that is not the one on the screen is not finished');
  r = await go(env, 'pallet-finish', { body: { id: p.id, lines: { 50251: 1, 10392: 4 } } });
  eq([r.status, r.j.code], [409, 'CHANGED'], '🛑 nor the right total made of other counts');
  before(env, 'UPDATE pallet_jobs SET status = \'review\'', () => DBS.get(env).prepare("UPDATE pallet_lines SET units = 9, save_id = 'other-phone' WHERE pallet_id = ? AND item_no = '50251'").run(p.id));
  r = await finish(env, p.id, 5);
  eq([r.status, r.j.pallet.status, r.j.pallet.lines[0].units], [409, 'open', 9], '🛑 nor counts changed between the check and the write');
  IDS.get(env).set(`${p.id}:50251:9`, 'other-phone'); await line(env, p.id, '50251', 3, 9);
  r = await finish(env, p.id, 5);
  eq([r.status, r.j.pallet.status, r.j.pallet.why], [200, 'review', null], 'a tag that says 1 asks nothing about the difference');
  eq((await line(env, p.id, '50251', 4, 3)).status, 409, 'a finished pallet takes no more counts');
  eq((await finish(env, p.id, 5)).status, 409, 'nor a second finish');
  // The pallet's own list: rows left empty are just unused.
  p = (await start(env, { type: '50430' })).j.pallet;
  await line(env, p.id, '10377', 9); await line(env, p.id, '10379', 0);
  r = await finish(env, p.id, 9);
  eq([r.status, r.j.pallet.lines.length], [200, 1], 'an unused row of its own list is dropped, not asked about');
  // The tag's count.
  p = (await start(env, { type: '14279', units: 41 })).j.pallet;
  await line(env, p.id, '14279', 39);
  r = await finish(env, p.id, 39);
  eq([r.j.code, r.j.short], ['NEED_WHY', 2], 'two short of the tag asks what happened');
  eq((await finish(env, p.id, 39, { why: 'Because' })).j.code, 'NEED_WHY', 'from the four answers only');
  r = await finish(env, p.id, 39, { why: 'Damaged', why_note: 'Two broken' });
  eq([r.j.pallet.why, r.j.pallet.why_note], ['Damaged', 'Two broken'], 'and keeps the answer');
  p = (await start(env, { type: '14279', units: 5 })).j.pallet;
  await line(env, p.id, '14279', 8);
  eq((await finish(env, p.id, 8, { why: 'Damaged' })).j.code, 'NEED_WHY', 'over the tag, only "Tag was wrong" fits');
  eq((await finish(env, p.id, 8, { why: 'Tag was wrong' })).status, 200, 'and finishes');
}

console.log('\n── 7. The office ──');
{
  const { env } = env0();
  const p = await made(env, {}, [['50251', 3], ['10392', 5]]);
  let b = await board(env, 'u-admin');
  eq([b.office, b.pallets.length, b.pallets[0].status], [true, 1, 'review'], 'the office sees the finished pallet');
  eq((await board(env)).office, false, 'a manager is not the office');
  for (const [a, body] of [['pallet-adjust', { id: p.id, rev: p.rev }], ['pallet-ask', { id: p.id, text: 'Hi' }], ['pallet-type-save', { type: '50186', any: true }], ['pallet-item-save', { item: '59998', name: 'X' }]])
    for (const user of ['u-mgr1', 'u-exec', 'u-staff']) eq((await go(env, a, { user, body })).status, 403, `🛑 ${user} cannot ${a}`);
  // A question, an answer.
  eq((await go(env, 'pallet-ask', { user: 'u-admin', body: { id: p.id, text: ' ' } })).j.code, 'NO_TEXT', 'an empty question is refused');
  let r = await go(env, 'pallet-ask', { user: 'u-admin', body: { id: p.id, text: 'Are these tables?' } });
  eq([r.status, r.j.pallet.status, r.j.pallet.talk[0].body], [200, 'question', 'Are these tables?'], 'a question goes to the store');
  eq((await go(env, 'pallet-ask', { user: 'u-su', body: { id: p.id, text: 'Again?' } })).status, 409, 'one at a time');
  eq((await go(env, 'pallet-adjust', { user: 'u-admin', body: { id: p.id, rev: p.rev } })).status, 409, 'and it cannot be adjusted while it waits');
  r = await go(env, 'pallet-answer', { body: { id: p.id, text: 'Yes, three' } });
  eq([r.j.pallet.status, r.j.pallet.talk.map(t => t.office)], ['review', [true, false]], 'the answer sends it back');
  eq((await go(env, 'pallet-answer', { body: { id: p.id, text: 'Yes' } })).status, 409, 'with nothing asked there is nothing to answer');
  eq((await board(env)).pallets[0].talk.length, 2, 'and a refused answer is not kept');
  // The store changes the counts behind the office's screen.
  r = await go(env, 'pallet-reopen', { body: { id: p.id } });
  eq(r.j.pallet.status, 'open', '"Fix a mistake" opens it again');
  eq((await go(env, 'pallet-adjust', { user: 'u-admin', body: { id: p.id, rev: p.rev } })).status, 409, 'an open pallet cannot be adjusted');
  await line(env, p.id, '50251', 4, 3);
  await finish(env, p.id, 9);
  r = await go(env, 'pallet-adjust', { user: 'u-admin', body: { id: p.id, rev: p.rev } });
  eq([r.status, r.j.code, r.j.pallet.lines[0].units], [409, 'CHANGED', 4], '🛑 the office cannot tick counts it was not shown; the new ones come back');
  r = await go(env, 'pallet-adjust', { user: 'u-admin', body: { id: p.id, rev: r.j.pallet.rev } });
  eq([r.status, r.j.pallet.status, r.j.pallet.adjusted_by], [200, 'done', 'Sam'], 'then it can');
  r = await go(env, 'pallet-reopen', { body: { id: p.id } });
  eq([r.status, r.j.code], [409, 'ADJUSTED'], '🛑 after that the store cannot change it');
  eq((await board(env, 'u-admin')).pallets.length, 0, 'and it leaves the board');
  r = await go(env, 'pallet-adjust', { user: 'u-admin', body: { id: p.id, undo: true } });
  eq([r.j.pallet.status, r.j.pallet.adjusted_by], ['review', null], 'an accidental tick can be undone');
}

console.log('\n── 8. Editing the lists ──');
{
  const { env } = env0();
  const save = (body) => go(env, 'pallet-type-save', { user: 'u-admin', body });
  eq((await save({ type: '50186', items: [] })).j.code, 'NO_ITEMS', 'a type needs an item or Anything');
  eq((await save({ type: '50186', items: ['59999'] })).j.code, 'BAD_ITEM', 'from the list');
  eq((await save({ type: '50777', items: ['50055'] })).status, 404, 'an edit of a type that is not there is refused');
  eq((await save({ create: true, type: '50777', name: 'fgp jcps - other', items: ['50055', '50055'] })).status, 200, 'a new type is added');
  let t = (await board(env)).types.find(x => x.no === '50777');
  eq([t.name, t.items], ['FGP JCPS - OTHER', ['50055']], 'tidied');
  for (const type of ['50777', '10390']) eq((await save({ create: true, type, name: 'X', any: true })).j.code, 'TAKEN', `${type} is already on a list`);
  for (const type of ['5077', '', '50777A']) eq((await save({ create: true, type, name: 'X', any: true })).j.code, 'BAD_TYPE', `"${type}" is not an item number`);
  const item = (body) => go(env, 'pallet-item-save', { user: 'u-admin', body });
  eq((await item({ item: '50888', name: 'fg bl home - candles' })).status, 200, 'a new sellable item is added');
  eq((await board(env)).items.find(i => i.no === '50888')?.name, 'FG BL HOME - CANDLES', 'and is on the list');
  eq((await item({ item: '50202', name: 'X' })).j.code, 'TAKEN', 'a pallet type cannot be one too');
}

console.log('\n── 9. The log ──');
{
  const { db, env } = env0();
  // 11:30 PM Eastern on Dec 31 is already January in UTC. The fake clock moves Date.now only; sessions read new Date().
  Date.now = () => Date.parse('2027-01-01T04:30:00Z');
  const p = await made(env);
  Date.now = () => Date.parse('2027-01-01T15:00:00Z');
  let r = await go(env, 'pallet-log', { q: '&month=2026-12' });
  eq([p.finished_day, r.j.pallets.map(x => x.id)], ['2026-12-31', [p.id]], 'a pallet finished late on Dec 31 is in December (Eastern)');
  eq((await go(env, 'pallet-log')).j.pallets.length, 0, 'not in January');
  eq((await go(env, 'pallet-log')).j.months, ['2027-01', '2026-12'], 'the months to pick from');
  // Fixed in January: still December's pallet.
  await go(env, 'pallet-reopen', { body: { id: p.id } });
  eq((await go(env, 'pallet-log', { q: '&month=2026-12' })).j.pallets.length, 0, 'an open pallet is not in the log');
  await finish(env, p.id, 3, { user: 'u-mgr2' });
  r = await go(env, 'pallet-log', { q: '&month=2026-12' });
  eq(r.j.pallets[0].finished_by, 'Morgan', 'and keeps who processed it');
  eq(r.j.pallets.length, 1, 'a fix in January stays in the month it was processed');
  Date.now = () => Date.parse('2027-02-10T15:00:00Z');
  await made(env, { store: 'BL4' }, undefined, 'u-mgr2');
  const all = async (user) => (await go(env, 'pallet-log', { user })).j.pallets.map(x => x.store);
  eq(await all('u-mgr1'), [], "a store sees its own pallets, not another's");
  eq([await all('u-mgr2'), await all('u-admin')], [['BL4'], ['BL4']], 'those who hold the store see it');
  Date.now = realNow;
  Date.now = () => Date.parse('2027-03-10T15:00:00Z');
  eq([(await go(env, 'pallet-log')).j.months, (await go(env, 'pallet-log', { user: 'u-mgr2' })).j.months], [['2027-03', '2026-12'], ['2027-03', '2027-02', '2026-12']], "🛑 a month with only another store's pallets is not offered");
  Date.now = realNow;
  await start(env, { store: 'BL4' }, 'u-mgr2');
  eq([(await board(env)).pallets.map(x => x.store), (await board(env, 'u-mgr2')).pallets.map(x => x.store).sort()], [['BL1'], ['BL1', 'BL4', 'BL4']], "🛑 the board never holds another store's pallets");
  eq((await go(env, 'pallet-board', { q: '&store=BL4' })).status, 403, 'nor by asking');
  eq((await go(env, 'pallet-log', { q: '&store=BL4' })).status, 403, 'asking for it by name is refused');
  eq((await go(env, 'pallet-log', { q: '&month=2026-13' })).status, 400, 'a month that is not one is refused');
  const seen = recordStatements(env);
  await go(env, 'pallet-log', { user: 'u-admin', q: '&month=2026-12' }); await board(env, 'u-admin');
  eq(nestedScans(db, seen.filter(s => /pallet_/.test(s))), [], 'no read compares every row with every other');
}

console.log('\n── 10. Who ──');
{
  const { db, env } = env0();
  const p = (await start(env)).j.pallet;
  let b = await board(env, 'u-exec');
  eq(b.can_edit, false, 'an executive reads');
  for (const [a, body] of [['pallet-start', { store: 'BL1', tag: tagNo(), type: '50202', units: 1, start_id: id0() }], ['pallet-line', { id: p.id, item: '50251', units: 1, was: null, save: id0() }],
    ['pallet-finish', { id: p.id, lines: { 50251: 1 } }], ['pallet-reopen', { id: p.id }], ['pallet-answer', { id: p.id, text: 'x' }], ['pallet-cancel', { id: p.id }], ['pallet-scan', { image_b64: PNG }]]) {
    eq((await go(env, a, { user: 'u-exec', body })).status, 403, `🛑 an executive cannot ${a}`);
    eq((await go(env, a, { user: 'u-staff', body })).status, 403, `nor staff without the page`);
  }
  const grant = (level) => db.prepare('UPDATE users SET pages = ?, pin_hash = ? WHERE id = ?').run(JSON.stringify({ 'pallet-processing': level }), 'deadbeef', 'u-staff');
  grant('view');
  b = await go(env, 'pallet-board', { user: 'u-staff' });
  eq([b.status, b.j.can_edit, b.j.stores.map(s => s.id)], [200, false, ['BL1']], 'an associate given the page at view reads their store');
  eq((await line(env, p.id, '50251', 1, null, { user: 'u-staff' })).status, 403, 'and does not count');
  grant('edit');
  eq((await line(env, p.id, '50251', 1, null, { user: 'u-staff' })).status, 200, 'at edit they do');
  eq((await go(env, 'pallet-ask', { user: 'u-staff', body: { id: p.id, text: 'x' } })).status, 403, '🛑 and are never the office');
  eq((await go(env, 'pallet-board', { user: null })).status, 401, 'signed out: refused');
  const secret = await worker.fetch(req('/?action=pallet-board', { secret: env.SNAPSHOT_SECRET }), env, ctx);
  eq(secret.status, 403, 'the machine secret is not a person');
  eq((await go(env, 'pallet-cancel')).status, 404, 'a GET changes nothing');
  eq((await go(env, 'pallet-bogus', { user: 'u-admin' })).status !== 200, true, 'an unknown action is refused');
}

console.log('\n── 11. Reading a tag ──');
{
  const { db, env } = env0();
  env.ANTHROPIC_API_KEY = 'test-key';
  const reply = (f) => { globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(f) }] }), { status: 200 }); };
  reply({ barcode: 'P-120126-700001', item_no: '50430', pallet_name: 'FGP ONE - SEASONAL - SCG', units: '1', po: 'RM1 - TJX' });
  let r = await go(env, 'pallet-scan', { body: { image_b64: PNG } });
  eq([r.j.tag, r.j.type, r.j.units, r.j.units_doubt], ['P-120126-700001', '50430', 1, null], 'a tag is read');
  reply({ barcode: 'PRM-10500-9', item_no: '50202', pallet_name: 'PALLET TJX', units: '5267' });
  r = await go(env, 'pallet-scan', { body: { image_b64: PNG } });
  ok(/PO/.test(r.j.units_doubt || ''), 'a quantity that may be the PO is said to be doubtful');
  globalThis.fetch = async () => new Response('no', { status: 529 });
  eq((await go(env, 'pallet-scan', { body: { image_b64: PNG } })).status, 502, 'a failed read is a 502 the page can explain');
  eq((await go(env, 'pallet-scan', { body: { image_b64: 'x'.repeat(8_000_001) } })).j.code, 'TOO_LARGE', 'a huge photo is refused');
  eq(db.prepare('SELECT COUNT(*) AS n FROM pallet_jobs').get().n, 0, 'reading saves nothing');
  globalThis.fetch = realFetch;
}

console.log('\n── 12. Before migration-123 ──');
{
  const { env } = makeEnv(repo);
  const r = await go(env, 'pallet-board', { user: 'u-admin' });
  eq([r.status, r.j.code], [503, 'NOT_MIGRATED'], 'it says it is not set up, not a crash');
}

console.log(`\n${assertions - failures} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
