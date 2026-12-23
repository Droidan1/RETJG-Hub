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
import { loadWorker, makeEnv, stubWorkersRuntime } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console); console.log = () => {};
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const UP = 'test-briefing-key', MCP = 'test-mcp-key', WK = 'test-agent-write-key';
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
Object.assign(mainEnv, { MORNING_BRIEFING_KEY: UP, AGENT_WRITE_KEY: WK, RESEND_API_KEY: 're_test' });
db.exec('DROP TABLE IF EXISTS supply_requests');
for (const n of ['011', '119']) db.exec(fs.readFileSync(path.join(repo, `migration-${n}.sql`), 'utf8'));
const emails = [];
globalThis.fetch = async (u, o = {}) => {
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
const TABLES = ['supply_requests', 'supply_request_items', 'supply_request_history', 'supply_orders', 'supply_order_requests', 'supply_budgets'];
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

say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
