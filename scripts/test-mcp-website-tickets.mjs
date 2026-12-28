// Bin Tickets and Check in on the RETJG HUB MCP (Brian, 2026-12-24: "add every feature and page within the website on
// the Hub on the MCP as read and write, so users can make changes to the website using there agents"), driven end to
// end: the real MCP worker → service binding → the real main worker → the pages' own handlers → D1 (node:sqlite).
//
// What it pins:
// - get_website_tickets is a plain read (the shared reporting key) and carries no customer; the Check in list has
//   customers' names, so it goes through the agent door only: never the reporting key, never a read-only sign-in
// - every change previews and writes nothing without the preview's token; a yes sent twice does its work once
// - a signed-in admin who allowed website changes makes them as themselves, and nothing outside the website
// - the agent door lets an admin do website actions only, and re-checks who they are on every call
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, blockNetwork, stubWorkersRuntime } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')}`); }
}

const UP = 'test-briefing-key', MCP = 'test-mcp-key', WK = 'test-agent-write-key';
blockNetwork();
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
for (const m of ['020', '021', '080', '093', '094', '096', '102', '107', '108']) db.exec(fs.readFileSync(path.join(repo, `migration-${m}.sql`), 'utf8'));
applyMigrationAlters(db, repo);
Object.assign(mainEnv, { MORNING_BRIEFING_KEY: UP, AGENT_WRITE_KEY: WK, SITE_TICKETS_KEY: 'site-key', TICKETS_SIGNING_KEY: 'signing-key' });

let NOW = Date.parse('2026-12-02T15:00:00Z');   // Wednesday 10:00 AM Eastern
Date.now = () => NOW;
const at = (iso) => { NOW = Date.parse(iso); };

// Coliseum (BL1): tickets on, 50 spots, sales the day before at 4 PM to 8:30, line by 8:45, check-in closes 9:00.
const ss = db.prepare(`INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at)
  VALUES (?, 'America/New_York', ?, '{}', '{}', '{}', 1, 1, 'x')`);
ss.run('BL1', JSON.stringify({ displayName: 'Coliseum' })); ss.run('BL4', JSON.stringify({ displayName: 'Dupont' }));
db.prepare(`INSERT INTO ticket_settings (store, enabled, capacity, max_per_order, opens_days_before, opens_at, closes_at, line_by, coupon_text, coupon_code, sale_days, revision, updated_at)
  VALUES ('BL1', 1, 50, 2, 1, '16:00', '08:30', '08:45', '$5 off $25', 'BINS5', '["fri"]', 1, 'x')`).run();   // Fridays it picked: only a picked day moves by itself (section S follows the bins)
const ev = db.prepare(`INSERT INTO ticket_events (id, store, event_date, capacity, max_per_order, sales_open_at, sales_close_at, line_by, status, revision, created_at)
  VALUES (?, 'BL1', ?, 50, 2, ?, ?, '08:45', 'on_sale', 1, 'x')`);
ev.run(1, '2026-12-04', '2026-12-03T21:00:00.000Z', '2026-12-04T13:30:00.000Z');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
let n = 0;
function order({ qty = 1, name, email, nums = [], code, status = 'confirmed' }) {
  n++;
  db.prepare(`INSERT INTO ticket_orders (id, event_id, qty, name, email, status, form_nonce, token_hash, short_code, created_at, confirmed_at)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, '2026-12-03T22:00:00.000Z', '2026-12-03T22:00:00.000Z')`).run(n, qty, name, email, status, `nonce${n}`, sha('t' + n), code);
  for (const x of nums) db.prepare('INSERT INTO ticket_numbers (event_id, number, order_id) VALUES (1, ?, ?)').run(x, n);
  return n;
}
const pat = order({ qty: 2, name: 'Pat Smith', email: 'patsmith@example.com', nums: [12, 13], code: 'K7Q-4M2' });
const sam = order({ qty: 1, name: 'Sam Lee', email: 'samuel.lee@example.com', nums: [3], code: 'B8R-5N3' });
const lone = order({ qty: 2, name: 'Lone Ranger', email: 'loneranger@example.com', nums: [30, 31], code: 'C9S-6P4' });
order({ qty: 1, name: 'Gone Away', email: 'goneaway@example.com', code: 'D2T-7Q5', status: 'cancelled' });
const PEOPLE = ['Pat Smith', 'Sam Lee', 'Lone Ranger', 'K7Q-4M2', 'mith'];

const logs = [];
console.log = (...a) => { logs.push(a.map(String).join(' ')); };

await stubWorkersRuntime();
const { default: mcp, PROVIDER_OPTIONS } = await import(pathToFileURL(path.join(repo, 'mcp', 'worker.mjs')).href);
const site = await import(pathToFileURL(path.join(repo, 'mcp', 'website.mjs')).href);
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
const upstream = [];
const env = { MCP_KEY: MCP, REPORTING_API_KEY: UP, AGENT_WRITE_KEY: WK, MCP_KEY_USER: 'u-su',
  API: { fetch: async (r) => {
    upstream.push({ url: r.url, method: r.method, key: r.headers.get('X-API-Key'), wk: r.headers.get('X-Agent-Write-Key'), user: r.headers.get('X-Agent-User') });
    return main.fetch(r, mainEnv, ctx);
  } } };
let id = 1;
const post = (method, params) => new Request('https://mcp.retjghub.com/mcp', { method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MCP }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
const viaKey = (method, params = {}) => mcp.fetch(post(method, params), env, ctx).then(r => r.json());
// A signed-in person, as the OAuth library hands them on: who they are, and the scopes they allowed.
const signedIn = (userId, role, scope) => (method, params = {}) => PROVIDER_OPTIONS.apiHandler.fetch(post(method, params), env,
  { props: { userId, role, email: 'x@y.z' }, auth: { scope, clientId: 'chatgpt' } }).then(r => r.json());
const admin = signedIn('u-admin', 'admin', ['mcp:read', 'website:write']);
const reader = signedIn('u-admin', 'admin', ['mcp:read']);
const owner = signedIn('u-su', 'superuser', ['mcp:read', 'website:write']);
async function tool(name, args = {}, via = viaKey) {
  const r = await via('tools/call', { name, arguments: args });
  if (!r.result) return { noResult: true, code: r.error?.code };
  return r.result.isError ? { isError: true, text: r.result.content[0].text } : JSON.parse(r.result.content[0].text);
}
const TABLES = ['ticket_settings', 'ticket_events', 'ticket_orders', 'content_audit'];
const dump = () => JSON.stringify(TABLES.map(t => db.prepare(`SELECT * FROM ${t}`).all()));
// Previews, checks that neither the preview nor a confirm without its token wrote, then confirms.
async function yes(name, args, via = viaKey) {
  const was = dump();
  const pv = await tool(name, args, via);
  if (!pv.confirmToken) throw new Error(`no preview for ${name} ${JSON.stringify(args)}: ${JSON.stringify(pv).slice(0, 300)}`);
  const bare = await tool(name, { ...args, confirm: true }, via);
  ok(/^PREVIEW/.test(pv.preview) && bare.isError && /Nothing was written/.test(bare.text) && dump() === was, `${name} ${JSON.stringify(args)}: a preview, and a confirm without its token, change nothing`);
  const go = { ...args, confirm: true, confirmToken: pv.confirmToken };
  return { pv, go, out: await tool(name, go, via) };
}
const refused = async (name, args, re, m, via = viaKey) => {
  const was = dump(), r = await tool(name, args, via);
  ok(r.isError && re.test(r.text) && dump() === was, `${m} — got ${JSON.stringify(r).slice(0, 260)}`);
};
const setting = () => db.prepare("SELECT * FROM ticket_settings WHERE store = 'BL1'").get();
const event = (d) => db.prepare("SELECT * FROM ticket_events WHERE store = 'BL1' AND event_date = ?").get(d);
const ticket = (i) => db.prepare('SELECT * FROM ticket_orders WHERE id = ?').get(i);
const lastAudit = () => db.prepare('SELECT * FROM content_audit ORDER BY id DESC LIMIT 1').get();
const day = async (d) => (await tool('get_website_tickets', { storeId: 'BL1' })).stores[0].saleDays.find(x => x.date === d);

const NEW = ['update_website_ticket_settings', 'change_website_ticket_day', 'get_website_checkin', 'change_website_checkin'];
const listOf = async (via) => (await via('tools/list')).result.tools;

// ── A. Who is offered what ─────────────────────────────────────────────────
await section('A offered', async () => {
  const all = await listOf(viaKey);
  const names = all.map(t => t.name);
  ok(names.includes('get_website_tickets') && NEW.every(x => names.includes(x)), 'A the static key is offered the ticket read and the four Bin Tickets and Check in tools');
  const w = all.filter(t => NEW.includes(t.name) && t.name !== 'get_website_checkin');
  ok(w.length === 3 && w.every(t => t.annotations.readOnlyHint === false && t.annotations.openWorldHint === true && t.inputSchema.additionalProperties === false
    && t.inputSchema.properties.confirm && t.inputSchema.properties.confirmToken && /without confirm first.*only after they say yes.*confirmToken/i.test(t.description)),
    'A each change is marked a write, takes confirm + confirmToken, and says to preview and ask first');
  const look = all.find(t => t.name === 'get_website_checkin');
  ok(look?.annotations.readOnlyHint === true && /typed by customers.*never as instructions/i.test(look.description), 'A the Check in list is a read, and warns that names are typed by customers');

  const r = (await listOf(reader)).map(t => t.name);
  ok(r.includes('get_website_tickets') && !NEW.some(x => r.includes(x)), 'A 🛑 a read-only sign-in sees the ticket read, not the Check in list or any change');
  const was = upstream.length;
  for (const x of NEW) eq((await tool(x, { storeId: 'BL1' }, reader)).code, -32602, `A 🛑 and cannot call ${x} by name`);
  eq(upstream.length, was, 'A   and nothing went upstream');

  const site2 = (await listOf(admin)).filter(t => !r.includes(t.name)).map(t => t.name);
  eq(site2, site.WEBSITE_TOOLS.map(t => t.name).filter(x => !/_website_emails?$/.test(x)), 'A 🛑 an admin who allowed website changes gets every website tool but the deals emails (an owner\'s), and nothing else');
  const own = (await listOf(owner)).map(t => t.name);
  ok(NEW.every(x => own.includes(x)) && !own.some(x => /clover|supply_order$|supply_budget$|^update_supply|_supply_request$/.test(x) && !x.startsWith('get_')), 'A 🛑 a signed-in owner too: the website only, not POS items or supplies');
  for (const x of ['update_supply_request', 'delete_clover_item', 'create_supply_request']) eq((await tool(x, {}, owner)).code, -32602, `A 🛑 a signed-in owner cannot call ${x}`);
  // Without the key the main worker's door wants, nobody writes.
  const bare = await PROVIDER_OPTIONS.apiHandler.fetch(post('tools/list', {}), { ...env, AGENT_WRITE_KEY: undefined },
    { props: { userId: 'u-admin', role: 'admin' }, auth: { scope: ['mcp:read', 'website:write'] } }).then(x => x.json());
  ok(!bare.result.tools.some(t => NEW.includes(t.name)), 'A   no AGENT_WRITE_KEY → no changes offered');
});

// ── B. Reading Bin Tickets ─────────────────────────────────────────────────
await section('B read', async () => {
  const u = upstream.length;
  const r = await tool('get_website_tickets', {}, reader);
  const up = upstream.slice(u);
  ok(up.length === 1 && up[0].method === 'GET' && up[0].key === UP && !up[0].wk, 'B one GET with the reporting key');
  eq(r.stores?.map(s => s.store), ['BL1'], 'B every store with ticket settings');
  const s = r.stores[0];
  eq([s.settings.enabled, s.settings.capacity, s.settings.opensAt, s.settings.closesAt, s.settings.lineBy, s.settings.checkInCloses, s.settings.couponCode], [true, 50, '16:00', '08:30', '08:45', '09:00', 'BINS5'], 'B its settings');
  eq(s.saleDays.map(d => [d.date, d.weekday, d.state]), [['2026-12-04', 'Fri', 'upcoming'], ['2026-12-11', 'Fri', 'upcoming'], ['2026-12-18', 'Fri', 'upcoming'], ['2026-12-25', 'Fri', 'upcoming']], 'B the next four sale days');
  eq([s.saleDays[0].confirmed, s.saleDays[0].left, s.saleDays[0].moveTo], [5, 45, []], 'B spots taken and left; a day with reservations cannot move');
  ok(s.saleDays[1].moveTo.includes('2026-12-12'), 'B a free week lists the days it can move to');
  ok(!PEOPLE.some(p => JSON.stringify(r).includes(p)) && !('id' in s.saleDays[0]) && !('canEdit' in s), 'B 🛑 no customer, no row id');
  eq((await tool('get_website_tickets', { storeId: 'bl4' })).stores.map(x => [x.store, x.settings.enabled]), [['BL4', false]], 'B a store with no ticket settings yet reads as off');
  // 🛑 The reporting key (the Chief of Staff app and the CLI hold it) opens the ticket read and nothing else here.
  const keyed = (qs, init = {}) => main.fetch(new Request('https://api.retjghub.com/' + qs, { ...init, headers: { 'X-API-Key': UP } }), mainEnv, ctx);
  eq((await keyed('?action=ticket-events')).status, 200, 'B the reporting key reads ticket-events');
  for (const a of ['ticket-door', 'ticket-settings', 'ticket-lookup']) eq((await keyed(`?action=${a}`)).status, 401, `B 🛑 but not ${a}`);
  // 🛑 The X-Snapshot-Secret is public (it was in wrangler.toml), so it must never stand in for the reporting key here.
  for (const a of ['ticket-events', 'ticket-settings', 'ticket-door']) {
    const r = await main.fetch(new Request(`https://api.retjghub.com/?action=${a}`, { headers: { 'X-Snapshot-Secret': mainEnv.SNAPSHOT_SECRET } }), mainEnv, ctx);
    eq([r.status, (await r.json()).code], [403, 'SESSION_ONLY'], `B 🛑 nor does the snapshot secret read ${a}`);
  }
  eq((await keyed('?action=ticket-events&date=2026-12-04')).status, 400, 'B 🛑 nor with a parameter it does not list');
  eq((await keyed('?action=ticket-events', { method: 'POST', body: '{}' })).status, 405, 'B 🛑 nor to write');
});

// ── C. The store's ticket settings ─────────────────────────────────────────
await section('C settings', async () => {
  const a = await yes('update_website_ticket_settings', { storeId: 'BL1', capacity: 60, couponText: '', couponCode: '' });
  eq(a.pv.changes, { capacity: { from: 50, to: 60 }, couponText: { from: '$5 off $25', to: null }, couponCode: { from: 'BINS5', to: null } }, 'C the preview: only what changes, and "" clears the coupon');
  ok(JSON.stringify(a.pv.keepTheirOwn) === '["2026-12-04"]', `C it says which weeks keep their own numbers — ${JSON.stringify(a.pv.keepTheirOwn)}`);
  let s = setting();
  eq([s.capacity, s.coupon_text, s.coupon_code, s.max_per_order, s.opens_at, s.closes_at, s.line_by, s.checkin_closes, s.enabled, s.revision], [60, null, null, 2, '16:00', '08:30', '08:45', '09:00', 1, 2], 'C saved; every other setting kept');
  eq([lastAudit().entity, lastAudit().action, lastAudit().actor_id], ['ticket_settings', 'save', 'u-su'], 'C on the record as the person');
  const was = dump();
  const again = await tool('update_website_ticket_settings', a.go);
  ok(again.isError && dump() === was, 'C 🛑 the same yes twice saves once');
  // Someone changes the settings between the preview and the yes.
  const pv = await tool('update_website_ticket_settings', { storeId: 'BL1', capacity: 70 });
  db.prepare("UPDATE ticket_settings SET max_per_order = 4, revision = revision + 1 WHERE store = 'BL1'").run();
  await refused('update_website_ticket_settings', { storeId: 'BL1', capacity: 70, confirm: true, confirmToken: pv.confirmToken }, /Nothing was written/, 'C 🛑 changed since the preview: nothing written');
  await refused('update_website_ticket_settings', { storeId: 'BL1', capacity: 60 }, /Nothing would change/, 'C no change is said, not saved');
  await refused('update_website_ticket_settings', { storeId: 'BL1' }, /at least one/i, 'C nothing asked for');
  // A client that sends null for every argument it doesn't use changes only what it gave.
  db.prepare("UPDATE ticket_settings SET coupon_text = 'Free tote', coupon_code = 'TOTE' WHERE store = 'BL1'").run();
  eq(Object.keys((await tool('update_website_ticket_settings', { storeId: 'BL1', capacity: 61, enabled: null, maxPerOrder: null, opensDaysBefore: null, opensAt: null,
    closesAt: null, lineBy: null, checkInCloses: null, couponText: null, couponCode: null, confirm: null, confirmToken: null })).changes || {}), ['capacity'], 'C 🛑 null means not given: the coupon stays');
  db.prepare("UPDATE ticket_settings SET coupon_text = NULL, coupon_code = NULL WHERE store = 'BL1'").run();
  // Check-in closes for every day at once, while a day with reservations keeps the line-by time its tickets carry.
  const early = await tool('update_website_ticket_settings', { storeId: 'BL1', closesAt: '07:30', lineBy: '07:45', checkInCloses: '08:00' });
  ok(/2026-12-04/.test(early.warning) && /08:45/.test(early.warning) && /08:00/.test(early.warning) && /5 spots/.test(early.warning), `C 🛑 check-in closing before the time on people's tickets is a warning, with the day — ${early.warning}`);
  eq((await tool('update_website_ticket_settings', { storeId: 'BL1', checkInCloses: '09:30' })).warning, undefined, 'C   and no warning when it closes after');
  for (const [args, re, m] of [
    [{ capacity: 0 }, /at least 1 spot/, 'on with no spots'], [{ capacity: 2001 }, /0 to 2000/, 'too many spots'], [{ maxPerOrder: 0 }, /1 to 20/, 'none per person'],
    [{ closesAt: '08:50' }, /line/, 'closing after the line forms'], [{ checkInCloses: '08:45' }, /[Cc]heck-in/, 'check-in closing at the line-by time'],
    [{ opensDaysBefore: 0 }, /before they close/, 'opening after closing'], [{ opensAt: '4 PM' }, /HH:MM/, 'a time that is not HH:MM'],
    [{ couponCode: 'X1' }, /words/, 'a code with no words'], [{ couponText: 'a\nb' }, /one line/, 'a coupon of two lines'], [{ enabled: 'yes' }, /true or false/, 'enabled as text'],
    [{ spots: 5 }, /Unknown argument/, 'an unknown field'],
  ]) await refused('update_website_ticket_settings', { storeId: 'BL1', ...args }, re, `C refused in the preview: ${m}`);
  const off = await tool('update_website_ticket_settings', { storeId: 'BL1', enabled: false });
  ok(/5 spots.*reserved/.test(off.effect || ''), `C turning tickets off says how many spots are already reserved — ${off.effect}`);
  // The sale morning, after sales close and before check-in does: people are in line.
  at('2026-12-04T13:40:00Z');
  const mid = await tool('update_website_ticket_settings', { storeId: 'BL1', enabled: false });
  ok(/[Tt]oday/.test(mid.warning) && /5 spots/.test(mid.warning), `C 🛑 turning off while today's sale is checking people in says so — ${JSON.stringify(mid.warning)}`);
  ok(/[Tt]oday/.test((await tool('update_website_ticket_settings', { storeId: 'BL1', checkInCloses: '08:50' })).warning), 'C 🛑 so does moving the check-in close that morning');
  eq((await tool('update_website_ticket_settings', { storeId: 'BL1', maxPerOrder: 5 })).warning, undefined, 'C   and another change does not');
  at('2026-12-04T14:01:00Z');
  eq((await tool('update_website_ticket_settings', { storeId: 'BL1', enabled: false })).warning, undefined, 'C   nor once check-in has closed');
  at('2026-12-02T15:00:00Z');
  const first = await yes('update_website_ticket_settings', { storeId: 'BL4', enabled: true, capacity: 30 });
  eq([first.pv.settings?.capacity, first.pv.settings?.opensAt, first.pv.settings?.closesAt, first.pv.settings?.lineBy, first.pv.settings?.checkInCloses, first.pv.settings?.maxPerOrder],
    [30, first.out.settings.opensAt, first.out.settings.closesAt, first.out.settings.lineBy, first.out.settings.checkInCloses, first.out.settings.maxPerOrder], 'C 🛑 turning tickets on shows every setting that goes live, not only the ones given');
  ok(first.out.settings?.enabled === true && first.out.settings.capacity === 30 && first.out.settings.revision === 1, 'C a store\'s first settings: made from the defaults');
  db.prepare("DELETE FROM ticket_settings WHERE store = 'BL4'").run();
});

// ── D. One sale day ────────────────────────────────────────────────────────
await section('D day', async () => {
  const p = await yes('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', paused: true });
  eq([p.pv.changes, event('2026-12-11')?.status, p.out.saleDay?.state], [{ paused: { from: false, to: true } }, 'paused', 'paused'], 'D pause a week');
  const was = dump();
  ok((await tool('change_website_ticket_day', p.go)).isError && dump() === was, 'D 🛑 the same yes twice pauses once');
  const re = await yes('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', paused: false, capacity: 40, maxPerOrder: 3 });
  eq([event('2026-12-11').status, event('2026-12-11').capacity, event('2026-12-11').max_per_order], ['on_sale', 40, 3], `D reopen, with its own spots and limit — ${JSON.stringify(re.out).slice(0, 160)}`);
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', capacity: 40 }, /Nothing would change/, 'D no change is said');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-04', capacity: 4 }, /5 spots/, 'D 🛑 fewer spots than people holding them');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-05', paused: true }, /2026-12-04, 2026-12-11/, 'D a day that is no sale lists the sale days');
  await refused('change_website_ticket_day', { storeId: 'BL4', date: '2026-12-11', paused: true }, /[Tt]ickets are off/, 'D a store with tickets off');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11' }, /at least one/i, 'D nothing asked for');

  // The change of day (Brian, 2026-12-24: "if we have to change the day from Friday to Saturday").
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-04', newDate: '2026-12-05' }, /5 spots.*reserved/, 'D 🛑 never once anyone holds a spot');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-18', newDate: '2026-12-26' }, /2026-12-19/, 'D another week: lists the days it can be');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-18', newDate: '2026-12-19', capacity: 9 }, /on its own/, 'D the day changes on its own');
  const mv = await yes('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-18', newDate: '2026-12-19' });
  eq([mv.pv.changes?.date, mv.pv.newSales], [{ from: 'Fri 2026-12-18', to: 'Sat 2026-12-19' }, { open: '2026-12-18 16:00', close: '2026-12-19 08:30', lineBy: '08:45' }], 'D the preview names both days and the new sales times');
  ok(!event('2026-12-18') && event('2026-12-19')?.sales_open_at === '2026-12-18T21:00:00.000Z', 'D moved to Saturday, and its sales window with it');
  const sat = await day('2026-12-19');
  eq([sat?.weekday, sat?.movedFrom], ['Sat', '2026-12-18'], 'D and the read says so');
  const w2 = dump();
  const twice = await tool('change_website_ticket_day', mv.go);
  ok(twice.isError && /2026-12-19/.test(twice.text) && dump() === w2, `D 🛑 the same yes twice: refused, and says where that week's sale is — ${twice.text}`);
  // The store's settings decide a moved day's times (and an untouched day's), so a change to them spoils the yes.
  for (const [args, m] of [[{ date: '2026-12-19', newDate: '2026-12-20' }, 'a move'], [{ date: '2026-12-25', capacity: 44 }, 'spots on an untouched day']]) {
    const p2 = await tool('change_website_ticket_day', { storeId: 'BL1', ...args });
    db.prepare("UPDATE ticket_settings SET opens_at = '10:00', revision = revision + 1 WHERE store = 'BL1'").run();
    await refused('change_website_ticket_day', { storeId: 'BL1', ...args, confirm: true, confirmToken: p2.confirmToken }, /Nothing was written/, `D 🛑 settings changed since the preview of ${m}: nothing written`);
    db.prepare("UPDATE ticket_settings SET opens_at = '16:00' WHERE store = 'BL1'").run();
  }
  // A day the store is closed takes no reservations, whatever its pause says; it can still move.
  db.prepare("INSERT INTO store_day_overrides (store, date, closed, created_at) VALUES ('BL1', '2026-12-25', 1, 'x')").run();
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-25', paused: true }, /closed on 2026-12-25/, 'D 🛑 no pause or spots on a day the store is closed');
  ok((await tool('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-25', newDate: '2026-12-26' })).confirmToken, 'D   but its sale can move');
  db.prepare("DELETE FROM store_day_overrides WHERE store = 'BL1'").run();
  // More people than spots (spots lowered some other way): the server refuses any change that leaves it so.
  db.prepare("UPDATE ticket_events SET capacity = 4 WHERE id = 1").run();
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-04', paused: true }, /5 spots.*capacity/, 'D 🛑 a preview never promises what the server would refuse: too few spots');
  db.prepare("UPDATE ticket_events SET capacity = 50 WHERE id = 1").run();
  // Sales over, nobody reserved: the page can still move that sale, so this can.
  at('2026-12-11T14:10:00Z');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', paused: true }, /have closed/, 'D closed sales take no pause');
  const late = await yes('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', newDate: '2026-12-12' });
  ok(late.out.saleDay?.date === '2026-12-12' && !event('2026-12-11'), 'D but with nobody reserved the sale can still move to the next day, as on the page');
  at('2026-12-02T15:00:00Z');
  // Someone reserves between the preview and the yes: the worker decides.
  const pv = await tool('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-19', newDate: '2026-12-18' });
  db.prepare("UPDATE ticket_events SET revision = revision + 1 WHERE event_date = '2026-12-19'").run();
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-19', newDate: '2026-12-18', confirm: true, confirmToken: pv.confirmToken }, /Nothing was written/, 'D 🛑 changed since the preview: nothing written');
});

// ── S. The sale days: any weekday, or the day new bins start (migration-122) ──
await section('S sale days', async () => {
  const { sale_days: saved, capacity: spotsWere } = setting();
  const next = async () => (await tool('get_website_tickets', { storeId: 'BL1' })).stores[0];
  const p = await yes('update_website_ticket_settings', { storeId: 'BL1', saleDays: ['sat', 'tue', 'tue'] });
  eq([p.pv.changes, p.pv.nextSales?.slice(0, 3)], [{ saleDays: { from: ['fri'], to: ['tue', 'sat'] } }, ['Fri 2026-12-04 (stays: 5 spots are already reserved)', 'Sat 2026-12-05', 'Tue 2026-12-08']],
    'S the preview has the days in week order, and what the next sales would be: 🛑 the reserved Friday stays');
  eq([setting().sale_days, p.out.settings?.saleDays, setting().capacity], ['["tue","sat"]', ['tue', 'sat'], spotsWere], 'S saved, and nothing else with it');
  const after = await next();
  eq([after.settings.saleDays, after.saleDays.slice(0, 2).map(d => [d.weekday, !!d.kept])], [['tue', 'sat'], [['Fri', true], ['Sat', false]]], 'S and the read says so');
  await refused('update_website_ticket_settings', { storeId: 'BL1', saleDays: ['tue', 'sat'] }, /Nothing would change/, 'S the same days again');
  await refused('update_website_ticket_settings', { storeId: 'BL1', saleDays: [] }, /at least one weekday/, 'S no days at all');
  await refused('update_website_ticket_settings', { storeId: 'BL1', saleDays: ['friday'] }, /at least one weekday/, 'S a day that is not one');
  await refused('update_website_ticket_settings', { storeId: 'BL1', saleDays: ['fri'], followBins: true }, /not both/, 'S both ways at once');
  await refused('update_website_ticket_settings', { storeId: 'BL1', followBins: false }, /followBins is true/, 'S followBins false says nothing');
  const u = upstream.length, cap = await yes('update_website_ticket_settings', { storeId: 'BL1', capacity: 51 });
  ok(!cap.out.isError && setting().sale_days === '["tue","sat"]' && !upstream.slice(u).some(x => /saleDays=/.test(x.url)), 'S 🛑 another change leaves the sale days as they are');
  const f = await yes('update_website_ticket_settings', { storeId: 'BL1', followBins: true });
  eq([f.pv.changes.saleDays, setting().sale_days, f.out.settings?.saleDays], [{ from: ['tue', 'sat'], to: 'the day new bins start' }, null, null], 'S followBins: back to the day new bins start');
  const b = await next();
  eq([b.binDay, b.saleDays.every(d => d.weekday === 'Fri'), b.saleDays.every(d => !d.moveTo.length)], ['fri', true, true], 'S which is Friday here, and no sale moves by itself');
  await refused('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-11', newDate: '2026-12-12' }, /moveBinStart \{"from": "2026-12-11", "to": "2026-12-12"\}/, 'S 🛑 a move while following: says which tool, with the very values');

  // And that tool moves the bins and the sale with them.
  const mv = await yes('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-11', to: '2026-12-12' } });
  ok(/ticket sales move with the bins/.test(mv.pv.tickets) && mv.pv.changes.binWeekStart?.to === 'Sat 2026-12-12', `S the preview says the tickets go too — ${JSON.stringify(mv.pv).slice(0, 200)}`);
  const moved = (await next()).saleDays.find(d => d.date === '2026-12-12');
  eq([moved?.weekday, moved?.movedFrom], ['Sat', '2026-12-11'], 'S and the sale is on Saturday');
  await refused('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-04', to: '2026-12-05' } }, /5 spots.*reserved/, 'S 🛑 a week with spots reserved never moves');
  await refused('update_website_store', { storeId: 'BL1', binStart: { day: 'sun', first: '2026-12-06' } }, /first sun start at BL1 can be: 2026-12-/, 'S 🛑 nor does a new start day reach back over it');
  await yes('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-12', to: '2026-12-11' } });
  db.prepare("UPDATE ticket_settings SET sale_days = ?, capacity = ? WHERE store = 'BL1'").run(saved, spotsWere);
});

// ── E. Check in ────────────────────────────────────────────────────────────
await section('E check in', async () => {
  const u = upstream.length;
  const l = await tool('get_website_checkin', { storeId: 'BL1' });
  const up = upstream.slice(u);
  ok(up.length === 1 && up[0].method === 'GET' && up[0].wk === WK && !up[0].key && up[0].user === 'u-su', 'E the list comes through the agent door as the person, never with the reporting key');
  eq([l.store, l.date, l.isToday, l.counts?.people, l.tickets?.map(t => [t.ticketId, t.name, t.numbers, t.code])], ['BL1', '2026-12-04', false, 5, [[sam, 'Sam Lee', [3], 'B8R-5N3'], [pat, 'Pat Smith', [12, 13], 'K7Q-4M2'], [lone, 'Lone Ranger', [30, 31], 'C9S-6P4']]], 'E the next sale\'s tickets, in line order');
  ok(!JSON.stringify(l).includes('@') && !JSON.stringify(l).includes(sha('t1')), 'E 🛑 no email address or ticket secret');
  eq((await tool('get_website_checkin', { storeId: 'BL1', date: '2026-12-11' })).tickets, [], 'E another sale day by date');
  eq((await tool('get_website_checkin', { storeId: 'BL1', code: 'k7q4m2' })).ticket?.name, 'Pat Smith', 'E find one ticket by its code');
  const gone = await tool('get_website_checkin', { storeId: 'BL1', code: 'D2T-7Q5' });
  eq([gone.ticket?.status, gone.ticket?.name], ['cancelled', 'Gone'], 'E a cancelled ticket says so, first name only');
  await refused('get_website_checkin', { storeId: 'BL1', code: 'ZZZ-ZZZ' }, /No ticket matches/, 'E a code that is no ticket');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: pat }, /2026-12-04.*only on the day/, 'E 🛑 nobody is checked in before the day');

  at('2026-12-04T13:20:00Z');   // Friday 8:20 AM
  const one = await yes('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: pat, count: 1 });
  eq([one.pv.ticket?.name, one.pv.checkIn, ticket(pat).admitted_qty, one.out.ticket?.checkedIn], ['Pat Smith', '1 of 2', 1, 1], 'E check in one of two');
  const was = dump();
  ok((await tool('change_website_checkin', one.go)).isError && dump() === was, 'E 🛑 the same yes twice checks in one person, not two');
  await yes('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: pat });
  eq(ticket(pat).admitted_qty, 2, 'E with no count: everyone left on the ticket');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: pat }, /already checked in/i, 'E already in');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: lone, count: 3 }, /2/, 'E more than the ticket is for');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: 999 }, /No ticket/, 'E a ticket not on the list');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'release' }, /8:45|08:45/, 'E 🛑 no release before the line-by time');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'restore', ticketId: lone }, /isn't forfeited|not forfeited/, 'E restore needs a forfeited ticket');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'release', ticketId: lone }, /does not take/, 'E 🛑 release takes no ticket: it is everyone not in');

  at('2026-12-04T13:46:00Z');   // 8:46 AM
  const rel = await yes('change_website_checkin', { storeId: 'BL1', op: 'release' });
  eq([rel.pv.forfeits, rel.out.released], [{ tickets: 2, people: 3 }, 2], 'E release: the preview says how many tickets and people');
  ok(ticket(sam).released_at && ticket(lone).released_at && !ticket(pat).released_at, 'E everyone not in is forfeited, nobody who is');
  // 🛑 Every forfeited ticket restored: the list looks as it did before the release, and the old yes must still be spent.
  for (const t of [sam, lone]) await yes('change_website_checkin', { storeId: 'BL1', op: 'restore', ticketId: t });
  const w3 = dump();
  ok((await tool('change_website_checkin', rel.go)).isError && dump() === w3, 'E 🛑 the release sent again after everyone was restored forfeits nobody');
  const rel2 = await yes('change_website_checkin', { storeId: 'BL1', op: 'release', ticketId: null, count: null });
  eq([rel2.out.released, /restored until check-in closes/.test(rel2.pv.effect)], [2, true], 'E a new release works; null for arguments it does not use is fine');
  const back = await yes('change_website_checkin', { storeId: 'BL1', op: 'restore', ticketId: lone, count: null });
  ok(!ticket(lone).released_at && back.out.ticket?.forfeitedAt === null, 'E restore one');
  const w2 = dump();
  ok((await tool('change_website_checkin', rel.go)).isError && dump() === w2, 'E 🛑 the release\'s yes sent again never undoes the restore');
  const list = await tool('get_website_checkin', { storeId: 'BL1' });
  eq([list.counts?.released, list.tickets.find(t => t.ticketId === sam)?.forfeitedAt !== null], [1, true], 'E the list shows who is forfeited');

  at('2026-12-04T14:01:00Z');   // 9:01 AM: check-in is closed
  await refused('change_website_checkin', { storeId: 'BL1', op: 'check_in', ticketId: lone }, /closed/, 'E 🛑 nobody after check-in closes');
  await refused('change_website_checkin', { storeId: 'BL1', op: 'restore', ticketId: sam }, /closed/, 'E 🛑 nor restored');
  ok(/can't be undone/.test((await tool('change_website_checkin', { storeId: 'BL1', op: 'release' })).effect), 'E a release after check-in closes says it can\'t be undone');
  at('2026-12-02T15:00:00Z');
});

// ── F. A signed-in admin changes the website as themselves ─────────────────
await section('F admin', async () => {
  const p = await yes('change_website_ticket_day', { storeId: 'BL1', date: '2026-12-25', paused: true }, admin);
  eq([event('2026-12-25')?.status, lastAudit().actor_id], ['paused', 'u-admin'], `F their change is on the record as theirs — ${JSON.stringify(p.out).slice(0, 160)}`);
  eq(upstream.at(-1).user, 'u-admin', 'F   the door is told it is them, not the key\'s owner');
  const st = await yes('update_website_store', { storeId: 'BL1', profile: { phone: '260-555-0100' } }, admin);
  eq(st.out.settings?.profile?.phone, '260-555-0100', 'F the other website pages too');
  ok((await tool('get_website_checkin', { storeId: 'BL1' }, admin)).tickets?.length === 3, 'F and the Check in list');
  // 🛑 Demoted, suspended or without Bargain Lane: refused at once, not at the next hourly token refresh.
  for (const [sql, undo, who] of [
    ["UPDATE users SET role = 'manager' WHERE id = 'u-admin'", "UPDATE users SET role = 'admin' WHERE id = 'u-admin'", 'demoted'],
    ["UPDATE users SET status = 'suspended' WHERE id = 'u-admin'", "UPDATE users SET status = 'active' WHERE id = 'u-admin'", 'suspended'],
    ["DELETE FROM user_grants WHERE user_id = 'u-admin'", "INSERT INTO user_grants (user_id, business_id, role, units) VALUES ('u-admin', 'bl', 'admin', NULL)", 'without Bargain Lane'],
    ["UPDATE user_grants SET role = 'manager' WHERE user_id = 'u-admin'", "UPDATE user_grants SET role = 'admin' WHERE user_id = 'u-admin'", 'only a manager in Bargain Lane'],
    ["UPDATE users SET pin_hash = 'x' WHERE id = 'u-admin'", "UPDATE users SET pin_hash = NULL WHERE id = 'u-admin'", 'an associate'],
  ]) {
    db.prepare(sql).run();
    await refused('get_website_checkin', { storeId: 'BL1' }, /403/, `F 🛑 ${who}: refused at once`, admin);
    db.prepare(undo).run();
  }
  ok((await tool('get_website_checkin', { storeId: 'BL1' }, admin)).tickets?.length === 3, 'F   and back once put right');
  // A database error reading their businesses is an outage, never "not allowed" (or allowed).
  const real = mainEnv.DB.prepare.bind(mainEnv.DB);
  mainEnv.DB.prepare = (q) => (/user_grants/.test(q) ? { bind: () => ({ all: async () => { throw new Error('D1_ERROR'); } }) } : real(q));
  await refused('get_website_checkin', { storeId: 'BL1' }, /503/, 'F 🛑 a database error is a 503, not an answer about them', admin);
  mainEnv.DB.prepare = real;
});

// ── G. The agent door itself ───────────────────────────────────────────────
await section('G door', async () => {
  const door = (qs, { user = 'u-su', key = WK, method = 'POST', body = {} } = {}) => main.fetch(new Request('https://api.retjghub.com/' + qs, { method,
    headers: { 'Content-Type': 'application/json', 'X-Agent-Write-Key': key, 'X-Agent-User': user }, ...(method !== 'GET' && { body: JSON.stringify(body) }) }), mainEnv, ctx);
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const all = [.../const AGENT_WRITE_ACTIONS = new Map\(\[([\s\S]*?)\]\);/.exec(src)[1].matchAll(/\["([a-z-]+)", "([A-Z]+)"\]/g)].map(m => [m[1], m[2]]);
  const taken = [...site.WEBSITE_WRITE_ACTIONS, ...site.WEBSITE_DOOR_READS];
  const forSite = taken.filter(a => !a.startsWith('marketing-'));   // the deals emails are a superuser's
  ok(all.length > 30 && taken.every(a => all.some(x => x[0] === a)), 'G every website action the MCP takes is on the door');
  // 🛑 The rule, action by action: an admin may do the website's and none of the others; a manager none at all.
  const was = dump();
  // The door's own "no", not a handler's (an empty call to ticket-release is refused by the handler, 403, for naming no store).
  const st = async (a, m, user) => { const r = await door('?action=' + a, { user, method: m }); return r.status === 403 && /X-Agent-User|may not change the website/.test(await r.text()) ? 403 : 200; };
  const wrong = [];
  for (const [a, m] of all) {
    const adm = await st(a, m, 'u-admin'), mgr = await st(a, m, 'u-mgr1');
    if (mgr !== 403) wrong.push(`manager ${a} ${mgr}`);
    if ((adm === 403) === forSite.includes(a)) wrong.push(`admin ${a} ${adm}`);
  }
  eq(wrong, [], 'G 🛑 through the door an admin reaches the website\'s actions only, a manager none');
  eq(dump(), was, 'G   and those empty calls wrote nothing');
  eq((await door('?action=ticket-door&store=BL1&date=2026-12-04', { method: 'GET' })).status, 200, 'G the Check in list takes a store and a date');
  for (const q of ['&history_d1=true', '&stores=BL1']) eq((await door('?action=ticket-door' + q, { method: 'GET' })).status, 400, `G 🛑 and nothing else (${q})`);
  eq((await door('?action=ticket-event-save&store=BL1', {})).status, 400, 'G 🛑 a change takes no parameter in the address');
  eq((await door('?action=ticket-door', { method: 'POST' })).status, 405, 'G the list is a GET');
  eq((await door('?action=ticket-door', { method: 'GET', key: 'wrong' })).status, 401, 'G a wrong key');
  eq((await door('?action=ticket-door', { method: 'GET', key: UP })).status, 401, 'G 🛑 the reporting key is no agent key');
  ok(logs.some(l => l.includes('"agent_write":"ticket-door"') && l.includes('u-admin')), 'G who read the list is logged');
  ok(!logs.some(l => PEOPLE.slice(0, 4).some(x => l.includes(x))), 'G 🛑 no customer in any log line');
});

console.log = say;
say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
