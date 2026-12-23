// The Supply Request page's other agent writes (mcp/supply.mjs), driven end to end: the real MCP
// worker → service binding → the real main worker over the harness's sqlite D1.
//
// WHAT THIS PROTECTS. Brian (2026-12-23) asked for full read and write. These tools move money between
// budgets, tell stores their order is placed, and delete. So: a call without confirm changes nothing at
// all; a confirm needs the token of the preview Brian said yes to; and if anything changed in between
// (another order, a status), nothing is written.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, req, stubWorkersRuntime } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console); console.log = () => {};
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const UP = 'test-briefing-key', MCP = 'test-mcp-key', WK = 'test-agent-write-key';
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
Object.assign(mainEnv, { MORNING_BRIEFING_KEY: UP, AGENT_WRITE_KEY: WK, RESEND_API_KEY: 're_test', ANTHROPIC_API_KEY: 'k' });
db.exec('DROP TABLE IF EXISTS supply_requests');
for (const n of ['011', '119', '120', '121']) db.exec(fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8'));
const emails = [];
// Claude's part of the matching: a product fits the item that starts with the same word.
const byWord = (o) => { const [want, got] = JSON.parse(o.body).messages[0].content.split('WHAT WAS BOUGHT').map(t => [...t.matchAll(/^(\d+)\. (\w+)/gm)]);
  return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ matches: want.map(([, n, w]) => ({ item: Number(n), products: got.filter(g => g[2] === w).map(g => Number(g[1])) })) }) }] })); };
let claude = byWord;
globalThis.fetch = async (u, o = {}) => {
  if (String(u) === 'https://api.anthropic.com/v1/messages') return claude(o);
  if (String(u) !== 'https://api.resend.com/emails') throw new Error('outbound fetch blocked: ' + u);
  emails.push(JSON.parse(o.body)); return new Response('{"id":"e"}');
};
const pending = [], ctx = { waitUntil: (p) => pending.push(Promise.resolve(p).catch(() => {})), passThroughOnException() {} };
const settle = async () => { while (pending.length) await pending.shift(); };

const id = (c) => c.repeat(32), old = new Date(Date.now() - 200 * 864e5).toISOString(), now = new Date().toISOString();
const add = (i, store, status, at = now) => { db.prepare(`INSERT INTO supply_requests (id,user_id,user_email,store,status,submitted_at,updated_at) VALUES (?,'u-mgr1','howardbrian260@gmail.com',?,?,?,?)`).run(i, store, status, at, at);
  db.prepare(`INSERT INTO supply_request_items (id,request_id,item_name,quantity) VALUES (?,?,'Mop head',6)`).run('i' + i, i); };
add(id('a'), 'BL1', 'pending'); add(id('b'), 'BL1', 'pending'); add(id('d'), 'BL4', 'ordered', old); add(id('e'), 'BL4', 'pending', old);

await stubWorkersRuntime();
const { default: mcp, PROVIDER_OPTIONS } = await import(pathToFileURL(path.join(repo, 'mcp', 'worker.mjs')).href);
const { SUPPLY_TOOLS, SUPPLY_METHODS, BUDGET_LINES } = await import(pathToFileURL(path.join(repo, 'mcp', 'supply.mjs')).href);
const writes = [];
const env = { MCP_KEY: MCP, REPORTING_API_KEY: UP, AGENT_WRITE_KEY: WK, MCP_KEY_USER: 'u-su', API: { fetch: (r) => {
  if (r.method !== 'GET') writes.push(new URL(r.url).searchParams.get('action'));
  return main.fetch(r, mainEnv, ctx); } } };
const post = (body, e = env) => mcp.fetch(new Request('https://mcp.retjghub.com/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MCP }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) }), e, ctx).then(r => r.json());
async function tool(name, args = {}) {
  const { result: r } = await post({ method: 'tools/call', params: { name, arguments: args } }); await settle();
  return !r ? { unknown: true } : r.isError ? { isError: true, text: r.content[0].text } : JSON.parse(r.content[0].text);
}
const TABLES = ['supply_requests', 'supply_request_items', 'supply_request_history', 'supply_orders', 'supply_order_requests', 'supply_budgets', 'supply_match_skips'];
const dump = () => JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t}`).all()));
// Preview → check nothing moved → a confirm without the token is refused → confirm with it.
async function yes(name, args) {
  const was = dump(), n = writes.length, p = await tool(name, args);
  if (p.isError) return p;
  const bare = await tool(name, { ...args, confirm: true });
  ok(/^PREVIEW/.test(p.preview) && p.confirmToken && bare.isError && /Nothing was written/.test(bare.text) && dump() === was && writes.length === n, `${name}: a preview, and a confirm without its token, change nothing`);
  return { preview: p, ...await tool(name, { ...args, confirm: true, confirmToken: p.confirmToken }) };
}
const spent = (line, args = {}) => tool('get_supply_budgets', args).then(b => b.budgets.find(x => x.store === line).spent);

// ── Who, and what the worker lets through ──────────────────────────────────
{
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  eq(BUDGET_LINES, ['BL1', 'BL2', 'BL4', 'BL14', 'BL16', 'WHATNOT'], 'the budget lines');
  eq((await tool('get_supply_budgets')).budgets.map(b => b.store), BUDGET_LINES, "are the worker's own (SUPPLY_LINES)");
  const doors = /const AGENT_WRITE_ACTIONS = [\s\S]*?\n(?:\}|\]\))/.exec(src)?.[0] || '';
  for (const a of Object.keys(SUPPLY_METHODS)) ok(doors.includes(a), `${a} is on the agent door`);
  ok(SUPPLY_TOOLS.every(t => t.annotations.readOnlyHint === false && t.inputSchema.properties.confirm && t.inputSchema.properties.confirmToken), 'every tool is marked a write and takes confirm');
  const names = (r) => r.result.tools.map(t => t.name);
  ok(SUPPLY_TOOLS.every(t => !('plan' in t)) && !names(await post({ method: 'tools/list' }, { ...env, MCP_KEY_USER: '' })).some(n => SUPPLY_TOOLS.find(t => t.name === n)), 'with no user to act for, none is offered');
  const oauth = await PROVIDER_OPTIONS.apiHandler.fetch(new Request('https://mcp.retjghub.com/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delete_supply_request', arguments: { requestId: id('a') } } }) }),
    env, { props: { userId: 'u-su', role: 'superuser', email: 'bhoward@bargainlane.com' }, auth: { scope: ['mcp:read'], clientId: 'chatgpt' } }).then(r => r.json());
  eq(oauth.error?.code, -32602, 'an OAuth connection (its consent says read-only) has none of them');
}

// ── Orders ─────────────────────────────────────────────────────────────────
let order;
{
  const r = await yes('add_supply_order', { vendor: 'sams club', storeId: 'BL1', total: 40.5, what: 'Paper towels', requestIds: [id('a')], messageToStore: 'Arrives Friday' });
  order = r.order;
  eq([r.preview.storesTold, order?.vendor, order?.budget, order?.countsAs, order?.fills], [['BL1 (howardbrian260@gmail.com)'], "Sam's Club", 'BL1', 40.5, [id('a')]], 'an order is added, and the preview said who would be told');
  eq([await spent('BL1'), db.prepare('SELECT status s FROM supply_requests WHERE id=?').get(id('a')).s, emails.length, /Arrives Friday/.test(emails[0]?.html)], [40.5, 'ordered', 1, true], 'it counts in the budget, the request is ordered, and the store is told once');
  // One yes is one order, however often the client sends it.
  const twice = { vendor: 'Uline', storeId: 'BL4', total: 75 }, pv = await tool('add_supply_order', twice), go = { ...twice, confirm: true, confirmToken: pv.confirmToken };
  const once = await tool('add_supply_order', go), again = await tool('add_supply_order', go);
  eq([!!once.order, again.isError, await spent('BL4')], [true, true, 75], 'the same yes sent twice adds one order');
  eq((await tool('add_supply_order', twice)).alreadyOnFile?.map(o => o.orderId), [once.order.orderId], 'and the next preview shows the one already there');
  db.prepare('DELETE FROM supply_orders WHERE id = ?').run(once.order.orderId);
  const az = await tool('add_supply_order', { vendor: 'Amazon', storeId: 'BL1', total: 5 });
  const conf = await tool('add_supply_order', { vendor: 'Amazon', storeId: 'BL1', total: 5, confirm: true, confirmToken: az.confirmToken });
  ok(conf.isError && /order number/.test(conf.text) && await spent('BL1') === 40.5, 'an Amazon order with no order number is refused: its email would count it again');
}
{
  const r = await yes('change_supply_order', { orderId: order.orderId, storeId: 'WHATNOT', refunded: 10.5 });
  eq([r.preview.order.budget, r.after?.budget, r.after?.countsAs, await spent('BL1'), await spent('WHATNOT')], ['BL1', 'WHATNOT', 30, 0, 30], 'moved to Whatnot, less a refund');
  // Somebody changes it between the preview and the yes.
  const p = await tool('change_supply_order', { orderId: order.orderId, total: 99 });
  db.prepare("UPDATE supply_orders SET total = 41, updated_at = 'later' WHERE id = ?").run(order.orderId);
  const late = await tool('change_supply_order', { orderId: order.orderId, total: 99, confirm: true, confirmToken: p.confirmToken });
  ok(late.isError && /something changed since/.test(late.text) && db.prepare('SELECT total t FROM supply_orders').get().t === 41, 'an order changed since the preview is not overwritten');
  const swap = await tool('change_supply_order', { orderId: order.orderId, total: 1000, confirm: true, confirmToken: p.confirmToken });
  ok(swap.isError, "one preview's token does not confirm another change");
}
{
  const r = await yes('remove_supply_order', { orderId: order.orderId });
  eq([r.saved, await spent('WHATNOT')], [true, 0], 'removed');
  ok((await tool('remove_supply_order', { orderId: order.orderId })).isError && (await tool('change_supply_order', { orderId: order.orderId, total: 5 })).isError, 'and a removed order says so');
  await yes('remove_supply_order', { orderId: order.orderId, restore: true });
  eq(await spent('WHATNOT'), 30.5, 'and put back');
}

// ── Budgets ────────────────────────────────────────────────────────────────
{
  const r = await yes('set_supply_budget', { storeId: 'WHATNOT', year: 2026, month: 3, budget: 250 });
  eq([r.preview.before?.budget, r.after], [0, { budget: 250, setIn: '2026-03', spent: 0 }], 'a Whatnot budget is set');
  eq((await tool('get_supply_budgets', { year: 2026, month: 5 })).budgets.find(b => b.store === 'WHATNOT').budget, 250, 'and holds for later months');
  for (const bad of [{ storeId: 'BL8' }, { budget: -1 }, { month: 13 }]) ok((await tool('set_supply_budget', { storeId: 'BL1', year: 2026, month: 3, budget: 5, ...bad })).isError, `refused: ${JSON.stringify(bad)}`);
}

// ── Requests ───────────────────────────────────────────────────────────────
{
  const r = await yes('create_supply_request', { storeId: 'BL2', items: [{ name: 'Trash bags', quantity: 3, unit: 'boxes', category: 'Cleaning' }], urgent: true });
  const got = await tool('get_supply_request', { requestId: r.requestId });
  eq([got.store, got.priority, got.status, got.items.map(i => [i.item_name, i.quantity, i.unit])], ['BL2', 'urgent', 'pending', [['Trash bags', 3, 'boxes']]], 'a request is created');
  await yes('comment_on_supply_request', { requestId: r.requestId, comment: 'Which size?' });
  eq((await tool('get_supply_request', { requestId: r.requestId })).history.filter(h => h.type === 'comment').map(h => [h.note, h.changed_by_email]), [['Which size?', 'bhoward@bargainlane.com']], 'and commented on, once, as Brian');
  for (const [name, args] of [['create_supply_request', { storeId: 'WHATNOT', items: [{ name: 'x', quantity: 1 }] }], ['create_supply_request', { storeId: 'BL1', items: [{ name: '<img src=x>', quantity: 1 }] }],
    ['create_supply_request', { storeId: 'BL1', items: [{ name: 'x', quantity: 0 }] }], ['comment_on_supply_request', { requestId: 'f'.repeat(32), comment: 'x' }], ['add_supply_order', { vendor: 'X', storeId: 'BL1', total: 'ten' }], ['remove_supply_order', { orderId: 'nothere123' }]]) {
    ok((await tool(name, args)).isError, `${name} refuses ${JSON.stringify(args).slice(0, 70)}`);
  }
  eq((await yes('delete_supply_request', { requestId: r.requestId })).saved, true, 'and deleted');
  ok((await tool('get_supply_request', { requestId: r.requestId })).isError, 'for good');
  const linked = await yes('delete_supply_request', { requestId: id('a') });
  eq([linked.preview.deleteForGood.cost, await spent('WHATNOT')], [30.5, 30.5], 'deleting a request keeps what was spent on it');
}
{
  ok((await tool('clear_supply_requests', { olderThanDays: 7, statuses: ['ordered'] })).isError, 'nothing newer than 30 days is ever cleared');
  const p = await tool('clear_supply_requests', { olderThanDays: 90, statuses: ['ordered'] });
  eq([p.deleteForGood, p.requests.map(r => r.requestId)], [1, [id('d')]], 'the preview lists exactly what would go');
  add(id('c'), 'BL2', 'ordered', old);
  ok((await tool('clear_supply_requests', { olderThanDays: 90, statuses: ['ordered'], confirm: true, confirmToken: p.confirmToken })).isError, 'one more old request since the preview: nothing is deleted');
  const r = await yes('clear_supply_requests', { olderThanDays: 90, statuses: ['ordered'] });
  eq([r.deleted, db.prepare('SELECT id FROM supply_requests ORDER BY id').all().map(x => x.id[0]).join('')], [2, 'be'], 'the ordered ones are cleared; the pending old one stays');
}

// ── Which request an Amazon order fills ────────────────────────────────────
{
  db.exec('DELETE FROM supply_requests; DELETE FROM supply_request_items; DELETE FROM supply_request_history; DELETE FROM supply_orders; DELETE FROM supply_order_requests;');
  const ago = (h) => new Date(Date.now() - h * 36e5).toISOString(), day = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(at));
  const ask = (c, store, names) => { db.prepare(`INSERT INTO supply_requests (id,user_id,user_email,store,status,submitted_at,updated_at) VALUES (?,'u-mgr1','howardbrian260@gmail.com',?,'pending',?,?)`).run(id(c), store, ago(72), ago(72));
    names.forEach((n, i) => db.prepare('INSERT INTO supply_request_items (id,request_id,item_name,quantity,unit) VALUES (?,?,?,3,?)').run(`${c}${i}`, id(c), n, 'boxes')); };
  const buy = (n, email, hours, line, name, total) => { const at = ago(hours); db.prepare("INSERT OR IGNORE INTO supply_order_emails (message_id,kind,received_at,read_at) VALUES (?,'order',?,?)").run(email, at, at);
    db.prepare(`INSERT INTO supply_orders (id,vendor,order_number,line,ordered_on,total,items_json,email_id,created_by,created_at,updated_by,updated_at) VALUES (?,'Amazon',?,?,?,?,?,?,'email',?,'email',?)`).run(`amz0000${n}`, `111-0000000-000000${n}`, line, day(at), total, JSON.stringify([{ name, qty: 2 }]), email, at, at); };
  const status = (c) => db.prepare('SELECT status s FROM supply_requests WHERE id = ?').get(id(c)).s, links = () => db.prepare('SELECT order_id o, request_id r FROM supply_order_requests ORDER BY 1, 2').all().map(x => [x.o.slice(-1), x.r[0]]);
  const matches = () => tool('get_supply_matches'), brief = (r) => r.matches?.map(m => [m.requestId[0], m.orders.map(o => o.orderId.slice(-1)).join('')]);

  eq(await matches(), { checked: true, matches: [] }, 'nothing asked for: nothing suggested');
  ask('1', 'BL1', ['Gloves', 'Labels']); ask('2', 'BL2', ['Tape', 'Mops']); ask('3', 'BL4', ['Brooms']);
  buy(1, 'e1', 48, 'BL1', 'Gloves Blue', 9); buy(2, 'e1', 48, 'BL1', 'Labels 1x1', 6); buy(3, 'e2', 24, 'BL1', 'Gloves Black', 11); buy(4, 'e3', 24, 'BL2', 'Tape Clear', 7); buy(5, 'e4', 24, 'BL4', 'Brooms Big', 8);
  const got = await matches();
  eq(brief(got), [['1', '12'], ['3', '5'], ['2', '4']], 'each suggestion the page shows, in its order');
  eq(got.matches[2], { requestId: id('2'), store: 'BL2', priority: 'normal', askedBy: 'howardbrian260@gmail.com', sentIn: db.prepare('SELECT submitted_at s FROM supply_requests WHERE id = ?').get(id('2')).s,
    items: [{ asked: 'Tape (3 boxes)', bought: ['Tape Clear ×2'] }, { asked: 'Mops (3 boxes)', bought: [] }], complete: false,
    orders: [{ orderId: 'amz00004', orderNumber: '111-0000000-0000004', orderedOn: day(ago(24)), counted: 7, alreadyFills: 0 }] }, 'with what a person needs to judge it, and the ids the two writes take');
  const raw = (h, q = 'supply-matches', method = 'GET') => main.fetch(new Request(`https://api.retjghub.com/?action=${q}`, { method, headers: h, ...(method === 'POST' && { body: '{}' }) }), mainEnv, ctx);
  const [keyed, page] = await Promise.all([raw({ 'X-API-Key': UP }).then(r => r.json()), main.fetch(req('/?action=supply-matches', { user: 'u-su' }), mainEnv, ctx).then(r => r.json())]);
  eq([keyed, keyed.matches?.length], [page, 3], "the key's answer is the page's own"); const before = dump();
  eq([(await raw({ 'X-API-Key': UP }, 'supply-match', 'POST')).status, (await raw({ 'X-API-Key': 'wrong' })).status, (await raw({ 'X-API-Key': UP }, 'supply-matches', 'POST')).status, dump() === before], [401, 401, 405, true], '🛑 the reporting key only reads');

  // Not this order.
  const mailed = emails.length;
  const no = await yes('reject_supply_match', { requestId: id('1'), orderId: 'amz00001' });
  eq([no.saved, no.preview.notThisOrder?.orderNumber, status('1'), links(), emails.length - mailed, db.prepare('SELECT order_id o, request_id r, skipped_by b FROM supply_match_skips').all()],
    [true, '111-0000000-0000001', 'pending', [], 0, [{ o: 'amz00001', r: id('1'), b: 'bhoward@bargainlane.com' }]], 'a no is kept as Brian\'s: nothing is linked, the request stays open, nobody is told');
  eq(brief(await matches()).find(m => m[0] === '1'), ['1', '23'], 'and the next like order is suggested instead');
  const gone = await tool('reject_supply_match', { requestId: id('1'), orderId: 'amz00001' }); ok(gone.isError && /not suggested/.test(gone.text), `an order that is not suggested is refused (${gone.text})`);

  // Confirm, whole and in part.
  const all = await yes('confirm_supply_match', { requestId: id('1'), messageToStore: 'Arrives Friday' });
  eq([all.preview.storeTold, all.preview.messageToStore, all.preview.notInAnOrder, all.after?.status, status('1'), links(), emails.length - mailed, /Arrives Friday/.test(emails.at(-1).html)],
    ['BL1 (howardbrian260@gmail.com)', 'Arrives Friday', undefined, 'ordered', 'ordered', [['2', '1'], ['3', '1']], 1, true], 'Confirm links both orders, marks the request ordered and tells the store once');
  const part = await yes('confirm_supply_match', { requestId: id('2') }), told = 'Ordered from Amazon: Tape. Not in this order: Mops';
  eq([part.preview.notInAnOrder, part.preview.messageToStore, status('2'), db.prepare('SELECT note n, changed_by_email b FROM supply_request_history WHERE request_id = ?').all(id('2'))], [['Mops'], told, 'ordered', [{ n: told, b: 'bhoward@bargainlane.com' }]], 'one only partly filled says so before the yes, and to the store');
  ok(/whole request/.test(part.preview.check), 'and the preview asks about it');
  const twice = await tool('confirm_supply_match', { requestId: id('2') }); ok(twice.isError && /already marked ordered/.test(twice.text), `once ordered, there is nothing to confirm (${twice.text})`);

  // The suggestion changed after the preview.
  const p = await tool('confirm_supply_match', { requestId: id('3') }); db.exec("UPDATE supply_orders SET refunded = 3 WHERE id = 'amz00005'");
  const late = await tool('confirm_supply_match', { requestId: id('3'), confirm: true, confirmToken: p.confirmToken }); ok(late.isError && /something changed since/.test(late.text) && status('3') === 'pending', 'an order refunded since the preview is not confirmed on the old yes');
  db.exec("UPDATE supply_orders SET removed_at = 'x' WHERE id = 'amz00005'"); const none = await tool('confirm_supply_match', { requestId: id('3') }); ok(none.isError && /No Amazon order seems to fill/.test(none.text), `with no order left, it says none fits (${none.text})`);
  // Claude can't be asked: that is not the same as nothing found.
  db.exec("UPDATE supply_orders SET removed_at = NULL WHERE id = 'amz00005'; UPDATE supply_request_items SET notes = 'new' WHERE request_id LIKE '3%'"); claude = () => new Response('{}', { status: 529 });
  const down = await matches(), cant = await tool('confirm_supply_match', { requestId: id('3') });
  ok(down.checked === false && !down.matches.length && /not the same as/.test(down.note) && cant.isError && /could not be checked/.test(cant.text), `not checked is said, by the read and by the write (${cant.text})`); claude = byWord;
  for (const [name, args] of [['confirm_supply_match', {}], ['confirm_supply_match', { requestId: 'x' }], ['confirm_supply_match', { requestId: 'f'.repeat(32) }], ['confirm_supply_match', { requestId: id('3'), orderId: 'amz00005' }], ['reject_supply_match', { requestId: id('3') }], ['reject_supply_match', { requestId: id('3'), orderId: '<b>' }]]) ok((await tool(name, args)).isError, `${name} refuses ${JSON.stringify(args).slice(0, 60)}`);
  eq([status('3'), links().length], ['pending', 3], 'and none of it changed anything');
  db.prepare('UPDATE supply_request_items SET item_name = ? WHERE request_id = ?').run('Brooms ' + 'wide '.repeat(120).trim(), id('3')); db.prepare("INSERT INTO supply_request_items (id,request_id,item_name,quantity,unit) VALUES ('31',?,'Buckets',1,'units')").run(id('3'));
  const long = await yes('confirm_supply_match', { requestId: id('3') });
  eq([long.preview.messageToStore.length, db.prepare('SELECT note n FROM supply_request_history WHERE request_id = ?').get(id('3')).n === long.preview.messageToStore], [500, true], 'a long note is previewed as the store gets it');
}

say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
