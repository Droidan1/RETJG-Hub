// The website in the MCP (Brian, 2026-12-07: "view and edit anything that is built for the website
// right now and in the future within the Hub"), driven end to end: the real MCP worker → service
// binding → the real main worker → the Website pages' own handlers → D1 (node:sqlite).
//
// WHAT THIS PROTECTS.
// - Reads (get_website_*) go through the reporting key's read-through and reach the handlers with
//   no user; a read-through can never write, and the key opens no other website action.
// - Writes are offered to Claude's static key only, through the agent door as the superuser; a call
//   without confirm writes NOTHING, a confirm needs the preview's token, and a confirm after someone
//   else changed the thing writes nothing.
// - Agent text bound for the public site cannot carry markup.
// - THE FUTURE: every action worker.js routes to a handleSite*Action or handleTicket*Action handler is exposed in the
//   MCP (mcp/website.mjs WEBSITE_EXPOSED) or listed as not exposed, and every page of the Hub's Website menu names its
//   tools (WEBSITE_PAGES). A new website action or page fails here. (Bin Tickets and Check in: test-mcp-website-tickets.mjs.)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, blockNetwork, stubWorkersRuntime } from './lib/worker-harness.mjs';
import { GOOD_MAPS_LINKS, BAD_MAPS_LINKS } from './lib/maps-links.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console);  // console.log is captured below
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')}`); }
}

const UP = 'test-briefing-key', MCP = 'test-mcp-key', WK = 'test-agent-write-key';
blockNetwork();
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
for (const f of ['migration-020.sql', 'migration-021.sql', 'migration-080.sql', 'migration-093.sql', 'migration-094.sql', 'migration-096.sql', 'migration-102.sql', 'migration-124.sql']) {
  db.exec(fs.readFileSync(path.join(repo, f), 'utf8'));
}
applyMigrationAlters(db, repo);
mainEnv.MORNING_BRIEFING_KEY = UP;
mainEnv.AGENT_WRITE_KEY = WK;

// ── The clock: Wednesday 2026-12-02, 10:00 Eastern ─────────────────────────
let NOW = Date.parse('2026-12-02T15:00:00Z');
Date.now = () => NOW;

// ── Seed: BL1's page (public), its photos, and one BL4 photo ───────────────
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
db.prepare(`INSERT INTO store_settings (store, tz, profile_json, hours_json, bin_prices_json, preview_defaults_json, public, revision, updated_at)
  VALUES ('BL1', 'America/New_York', ?, ?, ?, ?, 1, 1, '2026-12-01')`).run(
  JSON.stringify({ displayName: 'Coliseum', address: null, phone: '260-555-0000', mapsUrl: null, retailLine: null }),
  JSON.stringify(Object.fromEntries(DAYS.map(d => [d, { open: '09:00', close: '21:00' }]))),
  JSON.stringify({ fri: [{ from: '00:00', price: 10 }], sat: [{ from: '00:00', price: 8 }] }),
  JSON.stringify({ startDaysBefore: 1, startTime: '12:00' }));
let n = 0;
const photo = (store, type) => Number(db.prepare(`INSERT INTO marketing_photos (store, photo_type, r2_key, content_type, bytes, uploader, status, created_at)
  VALUES (?, ?, ?, 'image/jpeg', 7, 'alyson@bargainlane.com', 'new', ?)`).run(store, type, `marketing/${store}/${type}/2026-12/p${++n}.jpeg`,
  `2026-12-01T1${n % 10}:00:00.000Z`).lastInsertRowid);
const BIN1 = photo('BL1', 'bins'), BIN2 = photo('BL1', 'bins'), BIN3 = photo('BL1', 'bins');
const RET1 = photo('BL1', 'retail'), RET2 = photo('BL1', 'retail');
const EVT = photo('BL1', 'event');
const BL4BIN = photo('BL4', 'bins');

const logs = [];
console.log = (...a) => { logs.push(a.map(String).join(' ')); };

// ── The MCP worker, bound to the real main worker ──────────────────────────
await stubWorkersRuntime();
const { default: mcp, PROVIDER_OPTIONS } = await import(pathToFileURL(path.join(repo, 'mcp', 'worker.mjs')).href);
const site = await import(pathToFileURL(path.join(repo, 'mcp', 'website.mjs')).href);
const { QUERIES } = await import(pathToFileURL(path.join(repo, 'cli', 'reporting.mjs')).href);
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
const upstream = [];
const env = { MCP_KEY: MCP, REPORTING_API_KEY: UP, AGENT_WRITE_KEY: WK, MCP_KEY_USER: 'u-su',
  API: { fetch: async (r) => {
    upstream.push({ url: r.url, method: r.method, key: r.headers.get('X-API-Key'), wk: r.headers.get('X-Agent-Write-Key'), user: r.headers.get('X-Agent-User') });
    return main.fetch(r, mainEnv, ctx);
  } } };
let id = 1;
async function rpc(method, params = {}, e = env) {
  const r = await mcp.fetch(new Request('https://mcp.retjghub.com/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MCP },
    body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
  }), e, ctx);
  return r.json();
}
async function tool(name, args) {
  const res = (await rpc('tools/call', { name, arguments: args })).result;
  if (!res) return { noResult: true };
  return res.isError ? { isError: true, text: res.content[0].text } : JSON.parse(res.content[0].text);
}
async function confirmed(name, args) {
  const pv = await tool(name, args);
  if (!pv.confirmToken) return { isError: true, text: 'no confirmToken: ' + JSON.stringify(pv).slice(0, 400) };
  return tool(name, { ...args, confirm: true, confirmToken: pv.confirmToken });
}
const doorCalls = () => upstream.filter(u => u.wk).length;
const count = (t) => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
const preview = (pid) => db.prepare('SELECT * FROM bin_previews WHERE id = ?').get(pid);
const settings = (s) => db.prepare('SELECT * FROM store_settings WHERE store = ?').get(s);
const slide = (sid) => db.prepare('SELECT * FROM site_slides WHERE id = ?').get(sid);
const READS = ['get_website_store', 'get_website_previews', 'get_website_slides', 'get_website_photos', 'get_website_analytics', 'get_website_songs'];
const WRITES = ['save_website_preview', 'change_website_preview', 'update_website_store', 'set_website_store_day',
  'save_website_slide', 'change_website_slide', 'order_website_slides', 'change_website_jukebox'];

// ── 1. Who is offered what ─────────────────────────────────────────────────
await section('offered', async () => {
  const list = (await rpc('tools/list')).result.tools;
  const names = list.map(t => t.name);
  ok(READS.every(r => names.includes(r)) && WRITES.every(w => names.includes(w)), 'the static key is offered the website reads and writes');
  const w = list.filter(t => WRITES.includes(t.name));
  ok(w.every(t => t.inputSchema.additionalProperties === false && t.inputSchema.properties.confirm?.type === 'boolean'
    && t.inputSchema.properties.confirmToken?.type === 'string'), 'each write: strict schema with confirm + confirmToken');
  ok(w.every(t => /without confirm first.*only after they say yes.*confirmToken/i.test(t.description)), 'each write tells the agent to preview, ask, then confirm');
  ok(w.every(t => t.annotations.readOnlyHint === false && t.annotations.openWorldHint === true), 'each write marked as a write that reaches outside (the public site)');
  ok(list.filter(t => READS.includes(t.name)).every(t => t.annotations.readOnlyHint === true), 'the reads are read-only');

  const oauth = (method, params = {}) => PROVIDER_OPTIONS.apiHandler.fetch(new Request('https://mcp.retjghub.com/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }),
  }), env, { props: { userId: 'u-su', role: 'superuser', email: 'bhoward@bargainlane.com' }, auth: { scope: ['mcp:read'], clientId: 'chatgpt' } }).then(x => x.json());
  const on = (await oauth('tools/list')).result.tools.map(t => t.name);
  ok(READS.every(r => on.includes(r)) && !WRITES.some(x => on.includes(x)), 'OAuth (ChatGPT) sees the website reads, not the writes');
  const before = upstream.length;
  eq((await oauth('tools/call', { name: 'update_website_store', arguments: { storeId: 'BL1', public: false, confirm: true } })).error?.code, -32602, 'OAuth calling a website write → unknown tool');
  eq(upstream.length, before, 'and nothing went upstream');
  const r = await oauth('tools/call', { name: 'get_website_store', arguments: { storeId: 'BL1' } });
  ok(JSON.parse(r.result.content[0].text).settings?.public === true, 'OAuth reads a store page');
});

// ── 2. Reads ───────────────────────────────────────────────────────────────
await section('reads', async () => {
  const u0 = upstream.length;
  const st = await tool('get_website_store', { storeId: 'bl1' });
  eq([st.store, st.settings?.public, st.settings?.hours?.mon, st.settings?.revision], ['BL1', true, { open: '09:00', close: '21:00' }, 1], 'get_website_store: BL1\'s page');
  const up = upstream.slice(u0);
  ok(up.length === 1 && up[0].key === UP && !up[0].wk && up[0].method === 'GET', 'one GET upstream with the reporting key, no agent key');
  ok(logs.some(l => l.includes('"reporting_read_through":"store-settings"')), 'logged as a read-through');
  const none = await tool('get_website_store', { storeId: 'BL2' });
  ok(none.settings === null && /no website settings/i.test(none.note), 'a store with no settings says so');
  const ph = await tool('get_website_photos', { storeId: 'BL1', photoType: 'bins' });
  eq(ph.photos.map(p => p.id).sort(), [BIN1, BIN2, BIN3].sort(), 'get_website_photos: BL1\'s bin photos');
  eq((await tool('get_website_photos', { storeId: 'BL1', photoType: 'event' })).photos.map(p => p.id), [EVT], 'and its event photo');
  eq((await tool('get_website_previews', {})).matched, 0, 'get_website_previews: none yet');
  const sl = await tool('get_website_slides', {});
  ok(Array.isArray(sl.slides) && sl.slides.length === 0 && sl.stores?.BL1?.public === true && sl.maxOnSite === 5, 'get_website_slides: empty list with each store\'s page state');
  ok((await tool('get_website_photos', { storeId: 'BL1' })).isError, 'photoType is required');
  // Analytics reads Cloudflare live (its numbers are pinned in test-site-analytics.mjs); with no token here the Hub
  // says so, and the tool passes that on.
  const an = await tool('get_website_analytics', { analyticsRange: '30d' });
  ok(an.isError && /503: NOT_CONFIGURED \(Website analytics is not set up yet\.\)/.test(an.text), 'get_website_analytics reaches the Hub and passes on why it could not answer');
  ok(upstream.at(-1).url.includes('action=site-analytics') && upstream.at(-1).url.includes('range=30d') && upstream.at(-1).key === UP, 'as a read-through with the range');
});

// ── 3. The main worker's doors, called directly ────────────────────────────
await section('doors', async () => {
  const hit = (action, { method = 'POST', headers = {}, qs = '', body = { store: 'BL1', public: false, expectedRevision: 1 } } = {}) =>
    main.fetch(new Request(`https://api.retjghub.com/?action=${action}${qs}`, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body),
    }), mainEnv, ctx).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const rev = settings('BL1').revision;
  eq((await hit('store-settings-save')).body?.code, 'NO_SESSION', 'a website write with no key → the session gate');
  const rk = await hit('store-settings-save', { headers: { 'X-API-Key': UP } });
  ok(rk.status === 401 && rk.body?.code === 'NO_SESSION', 'the reporting key on a website write → still the session gate (not a read-through)');
  eq((await hit('store-settings', { method: 'POST', headers: { 'X-API-Key': UP }, qs: '&store=BL1' })).status, 405, 'the reporting key on a website read, POSTed → 405');
  eq((await hit('bin-preview-photos', { method: 'GET', headers: { 'X-API-Key': UP }, qs: '&store=BL1' })).body?.code, 'NO_SESSION', 'a website read not in the read-through set → session gate');
  eq((await hit('store-settings', { method: 'GET', headers: { 'X-API-Key': UP }, qs: '&store=BL1&note=x' })).status, 400, 'a read-through with a parameter it does not take → 400');
  eq((await hit('store-settings-save', { headers: { 'X-Agent-Write-Key': 'wrong', 'X-Agent-User': 'u-su' } })).status, 401, 'agent door, wrong key → 401');
  eq((await hit('store-settings-save', { headers: { 'X-Agent-Write-Key': WK, 'X-Agent-User': 'u-mgr1' } })).status, 403, 'agent door, a manager → 403 (admins: test-mcp-website-tickets.mjs)');
  eq((await hit('store-settings-save', { method: 'GET', headers: { 'X-Agent-Write-Key': WK, 'X-Agent-User': 'u-su' } })).status, 405, 'agent door, GET on a write → 405');
  eq((await hit('store-settings-save', { headers: { 'X-Agent-Write-Key': WK, 'X-Agent-User': 'u-su' }, qs: '&store=BL1' })).status, 400, 'agent door, a parameter beside action → 400');
  eq(settings('BL1').revision, rev, 'none of that changed BL1\'s page');
  const good = await hit('store-override-save', { headers: { 'X-Agent-Write-Key': WK, 'X-Agent-User': 'u-su' }, body: { store: 'BL1', date: '2026-12-31', note: 'Early close' } });
  eq(good.status, 200, 'agent door, right key + superuser → the handler runs');
  eq(db.prepare("SELECT actor_email FROM content_audit WHERE entity = 'store_override' ORDER BY rowid DESC LIMIT 1").get()?.actor_email, 'bhoward@bargainlane.com', 'audited as the superuser');
  db.prepare("DELETE FROM store_day_overrides WHERE store = 'BL1' AND date = '2026-12-31'").run();
});

// ── 4. save_website_preview ────────────────────────────────────────────────
let BINS_ID;
await section('save_website_preview', async () => {
  const args = { storeId: 'BL1', saleDate: '2026-12-05', photoIds: [BIN1, BIN2], caption: 'Fresh bins Saturday', then: 'approve' };
  const d0 = doorCalls(), c0 = count('bin_previews');
  const pv = await tool('save_website_preview', args);
  ok(/^PREVIEW: nothing was changed/.test(pv.preview) && typeof pv.confirmToken === 'string', 'a call without confirm is a preview with a token');
  eq(pv.steps, ['save as draft', 'submit for review', 'approve'], 'one preview covers save → submit → approve');
  eq([count('bin_previews'), doorCalls()], [c0, d0], 'and wrote nothing');
  ok(/confirmToken/.test((await tool('save_website_preview', { ...args, confirm: true })).text), 'confirm without the token → refused');
  ok((await tool('save_website_preview', { ...args, confirm: true, confirmToken: 'abcd' })).isError, 'confirm with a wrong token → refused');
  ok((await tool('save_website_preview', { ...args, confirmToken: pv.confirmToken })).isError, 'a token without confirm → refused');
  eq([count('bin_previews'), doorCalls()], [c0, d0], 'still nothing written');
  eq(pv.window, { startsAt: '2026-12-04T12:00', endsAt: '2026-12-05T21:00', zone: 'America/New_York', from: 'the store\'s default (previewDefaults)' },
    'the preview shows the default window it will get, in store time');
  const r = await tool('save_website_preview', { ...args, confirm: true, confirmToken: pv.confirmToken });
  eq(r.done, ['saved', 'submitted', 'approved'], 'confirm: saved, submitted and approved');
  BINS_ID = r.previewId;
  const row = preview(BINS_ID);
  eq([row.status, row.store, row.kind, row.caption, row.starts_at, row.ends_at], ['approved', 'BL1', 'bins', 'Fresh bins Saturday', '2026-12-04T17:00:00.000Z', '2026-12-06T02:00:00.000Z'],
    'D1: approved with exactly the window the preview showed (noon the day before → 21:00 on the sale day)');
  // A client that repeats the confirm (a retry after a timeout) must not make a second preview.
  const c2 = count('bin_previews'), d2 = doorCalls();
  const replay = await tool('save_website_preview', { ...args, confirm: true, confirmToken: pv.confirmToken });
  ok(replay.isError && /already approved|no longer what the preview showed/.test(replay.text), 'the same confirm again → refused');
  eq([count('bin_previews'), doorCalls()], [c2, d2], 'and nothing written: no duplicate preview');
  eq(db.prepare("SELECT action, actor_email FROM content_audit WHERE entity = 'bin_preview' AND entity_id = ? ORDER BY rowid").all(String(BINS_ID)).map(x => [x.action, x.actor_email]),
    [['save', 'bhoward@bargainlane.com'], ['submit', 'bhoward@bargainlane.com'], ['approve', 'bhoward@bargainlane.com']], 'each step audited as the superuser');
  ok(logs.some(l => l.includes('"event":"mcp_website_write"') && l.includes('"step":"approve"')), 'the MCP logs each write');

  // A second approved preview for the same day is refused at the preview.
  const c3 = count('bin_previews');
  const dup = await tool('save_website_preview', { ...args, photoIds: [BIN3] });
  ok(dup.isError && new RegExp(`#${BINS_ID} is already approved`).test(dup.text) && count('bin_previews') === c3, 'a second approval for the same store-day is refused before anything is written');
  // A window the Hub would refuse is refused at the preview, not after the save and submit.
  const long = await tool('save_website_preview', { ...args, saleDate: '2026-12-19', startsAt: '2026-12-01T09:00', endsAt: '2026-12-20T21:00' });
  ok(long.isError && /at most 14 days/.test(long.text) && count('bin_previews') === c3, 'a 19-day window → refused before anything is written');
  const gap = await tool('save_website_preview', { ...args, saleDate: '2027-03-14', startsAt: '2027-03-14T02:30', endsAt: '2027-03-14T21:00' });
  ok(gap.isError && /does not exist/.test(gap.text), 'a time the clocks skip (spring forward) → refused');

  // Markup bound for the public site is refused before anything is sent.
  const u0 = upstream.length;
  const bad = await tool('save_website_preview', { ...args, caption: 'Big <script>sale</script>' });
  ok(bad.isError && /< >/.test(bad.text) && upstream.length === u0, 'a caption with markup → refused, nothing sent');

  // Another store's photo: the preview warns; the Hub refuses it on confirm.
  const other = { storeId: 'BL1', saleDate: '2026-12-12', photoIds: [BL4BIN] };
  const opv = await tool('save_website_preview', other);
  ok((opv.warnings || []).some(w => w.includes(String(BL4BIN))), 'a photo not in the store\'s library is warned about');
  const c1 = count('bin_previews');
  const oc = await tool('save_website_preview', { ...other, confirm: true, confirmToken: opv.confirmToken });
  ok(oc.isError && /bin photos|BAD_PHOTOS|refused/i.test(oc.text) && count('bin_previews') === c1, 'and the Hub refuses it: nothing saved');
});

// ── 5. Editing, and a confirm after someone else changed it ────────────────
let RET_ID;
await section('edit + stale', async () => {
  const newArgs = { storeId: 'BL1', kind: 'retail', saleDate: '2026-12-07', photoIds: [RET1], caption: 'New on the shelves' };
  const npv = await tool('save_website_preview', newArgs);
  const r = await tool('save_website_preview', { ...newArgs, confirm: true, confirmToken: npv.confirmToken });
  RET_ID = r.previewId;
  const c0 = count('bin_previews');
  const replay = await tool('save_website_preview', { ...newArgs, confirm: true, confirmToken: npv.confirmToken });
  ok(replay.isError && /no longer what the preview showed/.test(replay.text) && count('bin_previews') === c0, 'a repeated confirm of a new draft → refused by the token, no second draft');
  eq([preview(RET_ID).status, preview(RET_ID).kind], ['draft', 'retail'], 'a retail draft');
  const pv = await tool('save_website_preview', { previewId: RET_ID, caption: 'Fresh finds' });
  eq(pv.changes, { caption: { from: 'New on the shelves', to: 'Fresh finds' } }, 'an edit shows only what changes');
  // Someone edits it in the Hub between the preview and the yes.
  const sess = await main.fetch(new Request('https://api.retjghub.com/?action=bin-preview-save', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'session=sess-u-admin' },
    body: JSON.stringify({ id: RET_ID, saleDate: '2026-12-07', photoIds: [RET1, RET2], caption: 'Someone else', expectedRevision: preview(RET_ID).revision }),
  }), mainEnv, ctx);
  eq(sess.status, 200, '(someone else saves it in the Hub)');
  const stale = await tool('save_website_preview', { previewId: RET_ID, caption: 'Fresh finds', confirm: true, confirmToken: pv.confirmToken });
  ok(stale.isError && /no longer what the preview showed/.test(stale.text), 'the old token → nothing written');
  eq(preview(RET_ID).caption, 'Someone else', 'their edit stands');
  const again = await confirmed('save_website_preview', { previewId: RET_ID, caption: 'Fresh finds' });
  eq([again.done, preview(RET_ID).caption, JSON.parse(preview(RET_ID).photo_ids)], [['saved'], 'Fresh finds', [RET1, RET2]], 'previewed again: only the caption changes');
  ok(/Nothing would change/.test((await tool('save_website_preview', { previewId: RET_ID, caption: 'Fresh finds' })).text), 'an edit that changes nothing is refused');
  ok((await tool('save_website_preview', { previewId: RET_ID, kind: 'bins' })).isError, 'kind never changes');
});

// ── 6. change_website_preview ──────────────────────────────────────────────
await section('change_website_preview', async () => {
  ok(/note/.test((await tool('change_website_preview', { previewId: RET_ID, op: 'reject' })).text), 'reject needs a note');
  ok(/reason/.test((await tool('change_website_preview', { previewId: BINS_ID, op: 'pull' })).text), 'pull needs a reason');
  ok(/does not take: reason/.test((await tool('change_website_preview', { previewId: RET_ID, op: 'submit', reason: 'x' })).text), 'an argument the op does not use is refused');
  ok(/only a submitted/.test((await tool('change_website_preview', { previewId: RET_ID, op: 'approve' })).text), 'approving a draft is refused with why');
  eq((await confirmed('change_website_preview', { previewId: RET_ID, op: 'submit' })).preview?.status, 'submitted', 'submit');
  const rj = await confirmed('change_website_preview', { previewId: RET_ID, op: 'reject', note: 'Blurry photo' });
  eq([rj.preview?.status, preview(RET_ID).review_note], ['rejected', 'Blurry photo'], 'reject, with the note');
  const rs = await confirmed('change_website_preview', { previewId: BINS_ID, op: 'reschedule', startsAt: '2026-12-03T08:00', endsAt: '2026-12-05T21:00' });
  eq(preview(BINS_ID).starts_at, '2026-12-03T13:00:00.000Z', 'reschedule (store time → UTC)');
  ok(rs.preview?.phase === 'scheduled', 'still scheduled');
  ok(/no facebook Buffer draft/.test((await tool('change_website_preview', { previewId: BINS_ID, op: 'check_buffer', channel: 'facebook' })).text), 'check_buffer with no draft says so');
  const pl = await confirmed('change_website_preview', { previewId: BINS_ID, op: 'pull', reason: 'Wrong photos' });
  eq([pl.preview?.status, preview(BINS_ID).pull_reason], ['pulled', 'Wrong photos'], 'pull');
  // A rejected preview, unchanged, is saved (back to draft), submitted and approved in one yes, with a
  // retail default window shown before and stored after.
  const ra = await tool('save_website_preview', { previewId: RET_ID, then: 'approve' });
  eq([ra.steps, ra.window?.startsAt, ra.window?.endsAt], [['save as draft', 'submit for review', 'approve'], '2026-12-07T09:00', '2026-12-13T21:00'], 'a rejected preview: all three steps, the retail week shown');
  await tool('save_website_preview', { previewId: RET_ID, then: 'approve', confirm: true, confirmToken: ra.confirmToken });
  eq([preview(RET_ID).status, preview(RET_ID).starts_at, preview(RET_ID).ends_at], ['approved', '2026-12-07T14:00:00.000Z', '2026-12-14T02:00:00.000Z'], 'D1: the retail window the preview showed');
  ok(/pulled and cannot be edited|is pulled/.test((await tool('save_website_preview', { previewId: BINS_ID, caption: 'x' })).text), 'a pulled preview cannot be edited');
});

// ── 7. update_website_store ────────────────────────────────────────────────
await section('update_website_store', async () => {
  const pv = await tool('update_website_store', { storeId: 'BL1', hours: { sat: { open: '10:00', close: '18:00' }, sun: null } });
  eq(Object.keys(pv.changes), ['hours'], 'the preview names what changes');
  ok(pv.changes.hours.to.sat.open === '10:00' && !('sun' in pv.changes.hours.to) && pv.changes.hours.to.mon.open === '09:00', 'hours are merged by day (sun closed, mon kept)');
  const r = await tool('update_website_store', { storeId: 'BL1', hours: { sat: { open: '10:00', close: '18:00' }, sun: null }, confirm: true, confirmToken: pv.confirmToken });
  const h = JSON.parse(settings('BL1').hours_json);
  eq([h.sat, h.sun, h.mon, r.changed], [{ open: '10:00', close: '18:00' }, undefined, { open: '09:00', close: '21:00' }, ['hours']], 'D1 has the new hours, the rest kept');
  const pr = await confirmed('update_website_store', { storeId: 'BL1', profile: { phone: '260-555-0100' } });
  const p = JSON.parse(settings('BL1').profile_json);
  eq([p.phone, p.displayName, pr.changed], ['260-555-0100', 'Coliseum', ['profile']], 'profile fields are merged');
  const off = await tool('update_website_store', { storeId: 'BL1', public: false });
  ok(/OFF the website/.test(off.effect), 'turning the page off says what happens');
  ok(/Nothing would change/.test((await tool('update_website_store', { storeId: 'BL1', public: true })).text), 'a change to what is already there is refused');
  ok(/< >/.test((await tool('update_website_store', { storeId: 'BL1', profile: { displayName: '<b>Coliseum</b>' } })).text), 'markup in the profile is refused');
  ok(/at most 80/.test((await tool('update_website_store', { storeId: 'BL1', profile: { displayName: 'x'.repeat(100) } })).text), 'the Hub\'s own limits are checked at the preview (displayName 80)');
  ok(/digits/.test((await tool('update_website_store', { storeId: 'BL1', profile: { phone: 'call us' } })).text), 'and its phone characters');
  for (const mapsUrl of BAD_MAPS_LINKS) {
    const t = await tool('update_website_store', { storeId: 'BL1', profile: { mapsUrl } });
    ok(!t.confirmToken && /Google Maps or Apple Maps|control char/i.test(t.text || ''), `🛑 a Directions link the site would drop is refused at the preview: ${JSON.stringify(mapsUrl)} (${(t.text || JSON.stringify(t)).slice(0, 120)})`);
  }
  for (const mapsUrl of GOOD_MAPS_LINKS) {
    await confirmed('update_website_store', { storeId: 'BL1', profile: { mapsUrl } });
    eq(JSON.parse(settings('BL1').profile_json).mapsUrl, mapsUrl, `and one it uses is saved: ${mapsUrl}`);
  }
  ok(/unknown day/.test((await tool('update_website_store', { storeId: 'BL1', hours: { saturday: null } })).text), 'an unknown weekday is refused');
  // Stale: the page changes between the preview and the yes.
  const spv = await tool('update_website_store', { storeId: 'BL1', public: false });
  db.prepare("UPDATE store_settings SET revision = revision + 1 WHERE store = 'BL1'").run();
  const sr = await tool('update_website_store', { storeId: 'BL1', public: false, confirm: true, confirmToken: spv.confirmToken });
  ok(sr.isError && settings('BL1').public === 1, 'a confirm after the page changed → nothing written, still public');
  const created = await confirmed('update_website_store', { storeId: 'BL2', profile: { displayName: 'South Bend' } });
  eq([settings('BL2')?.public, JSON.parse(settings('BL2')?.profile_json || '{}').displayName, created.changed], [0, 'South Bend', ['profile']], 'a store with no settings gets them, page still off');
});

// ── 7b. The day new bins start (migration-122, 2026-12-24) ─────────────────
await section('bin start', async () => {
  const keep = db.prepare("SELECT hours_json AS h, bin_prices_json AS p, bin_schedule_json AS s FROM store_settings WHERE store = 'BL1'").get();
  const sched = () => JSON.parse(settings('BL1').bin_schedule_json || '{}'), b0 = settings('BL1');
  const bins = (await tool('get_website_store', { storeId: 'BL1' })).bins;
  eq([bins.day, bins.weeks[0].date, bins.weeks[0].moveTo], ['fri', '2026-12-04', ['2026-12-03', '2026-12-05', '2026-12-07']], 'the read has the start day, the weeks and where each can go (never a Sunday: section 7 closed them)');
  const pv = await tool('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-04', to: '2026-12-05' } });
  eq([pv.changes, settings('BL1').revision], [{ binWeekStart: { from: 'Fri 2026-12-04', to: 'Sat 2026-12-05' } }, b0.revision], 'one week moved: the preview names both days, and writes nothing');
  const mv = await confirmed('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-04', to: '2026-12-05' } });
  eq([sched().moves, mv.changed, mv.bins?.weeks.find(w => w.usual === '2026-12-04')?.date], [{ '2026-12-04': '2026-12-05' }, ['binWeekStart'], '2026-12-05'], 'then it is');
  const dayPv = await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-05', open: '10:00', close: '15:00' });
  eq(dayPv.regular?.binPrices, [{ from: '00:00', price: 10 }], '🛑 the Saturday it starts on has day 1\'s price as its usual one');
  eq((await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-04', open: '10:00', close: '15:00' })).regular?.binPrices, [], '🛑 and the Friday before it, an eighth day, has none');
  ok(/can't start on 2026-12-09. It can: /.test((await tool('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-05', to: '2026-12-09' } })).text), 'a day it can\'t go to lists the ones it can');
  ok(/No bin week starts on 2026-12-04/.test((await tool('update_website_store', { storeId: 'BL1', moveBinStart: { from: '2026-12-04', to: '2026-12-06' } })).text), 'a date no week starts on now lists the weeks');
  ok(/on its own/.test((await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'sun' }, public: false })).text), 'it goes on its own');
  ok(/binStart.day is one of/.test((await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'sunday' } })).text), 'an unknown weekday');
  ok(/already start on fri/.test((await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'fri' } })).text), 'the day it already is');
  const first = bins.startDays.sun.first, sp = await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'sun' } });
  eq([sp.changes.binStart?.from, sp.changes.binStart?.to, sp.changes.binPrices?.to?.sun, sp.changes.binPrices?.to?.mon], ['fri', 'sun', [{ from: '00:00', price: 10 }], [{ from: '00:00', price: 8 }]], 'a new start day: the preview shows the prices going with it');
  ok(sp.nextStarts?.some(x => /^Sun /.test(x)) && !settings('BL1').bin_schedule_json.includes('sun'), `with the next starts, nothing written (${JSON.stringify(sp.nextStarts)})`);
  const st = await confirmed('update_website_store', { storeId: 'BL1', binStart: { day: 'sun' } });
  eq([sched().day, JSON.parse(settings('BL1').bin_prices_json).sun, st.bins?.day], ['sun', [{ from: '00:00', price: 10 }], 'sun'], `saved, from the first Sunday the Hub offers (${first})`);
  const stale = await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'mon' } });
  db.prepare("UPDATE store_settings SET revision = revision + 1 WHERE store = 'BL1'").run();
  const sr = await tool('update_website_store', { storeId: 'BL1', binStart: { day: 'mon' }, confirm: true, confirmToken: stale.confirmToken });
  ok(sr.isError && sched().day === 'sun', '🛑 the page changed since the preview: nothing written');
  db.prepare("UPDATE store_settings SET hours_json = ?, bin_prices_json = ?, bin_schedule_json = ? WHERE store = 'BL1'").run(keep.h, keep.p, keep.s);
});

// ── 8. set_website_store_day ───────────────────────────────────────────────
await section('set_website_store_day', async () => {
  const pv = await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-25', closed: true, note: 'Closed for Christmas' });
  eq([pv.before, pv.regular?.weekday], [null, 'fri'], 'the preview shows no exception yet and the regular day');
  await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-25', closed: true, note: 'Closed for Christmas', confirm: true, confirmToken: pv.confirmToken });
  const o = db.prepare("SELECT * FROM store_day_overrides WHERE store = 'BL1' AND date = '2026-12-25'").get();
  eq([o?.closed, o?.note], [1, 'Closed for Christmas'], 'D1: closed on Christmas');
  const again = await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-25', open: '10:00', close: '15:00' });
  eq([again.before?.closed, again.after?.open], [true, '10:00'], 'replacing it shows before → after');
  ok(/no hours or prices/.test((await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-26', closed: true, open: '10:00', close: '12:00' })).text), 'closed with hours is refused');
  await confirmed('set_website_store_day', { storeId: 'BL1', date: '2026-12-25', remove: true });
  ok(!db.prepare("SELECT 1 FROM store_day_overrides WHERE store = 'BL1' AND date = '2026-12-25'").get(), 'remove: back to the regular day');
  ok(/nothing to remove/.test((await tool('set_website_store_day', { storeId: 'BL1', date: '2026-12-25', remove: true })).text), 'removing what is not there is refused');
});

// ── 9. Slides ──────────────────────────────────────────────────────────────
await section('slides', async () => {
  const base = { headline: 'Ready to host', line: 'Tables and serveware', photoId: EVT, startsAt: '2026-12-03T09:00', endsAt: '2026-12-20T21:00' };
  const apv = await tool('save_website_slide', { ...base, then: 'approve' });
  const a = await tool('save_website_slide', { ...base, then: 'approve', confirm: true, confirmToken: apv.confirmToken });
  eq(a.done, ['saved', 'approved'], 'a new slide, saved and approved in one yes');
  const S1 = a.slideId;
  const sc = count('site_slides');
  const again = await tool('save_website_slide', { ...base, then: 'approve', confirm: true, confirmToken: apv.confirmToken });
  ok(again.isError && count('site_slides') === sc, 'the same confirm again → refused, no second slide on the home page');
  eq([slide(S1).status, slide(S1).store, slide(S1).starts_at], ['approved', null, '2026-12-03T14:00:00.000Z'], 'D1: approved, all stores, Eastern time');
  const pv = await tool('save_website_slide', { slideId: S1, headline: 'Host the holidays' });
  ok(/OFF the site/.test(pv.effect) && Object.keys(pv.changes).join() === 'headline', 'editing an approved slide warns it leaves the site, and shows only the headline change');
  await tool('save_website_slide', { slideId: S1, headline: 'Host the holidays', confirm: true, confirmToken: pv.confirmToken });
  eq([slide(S1).status, slide(S1).headline, slide(S1).starts_at], ['draft', 'Host the holidays', '2026-12-03T14:00:00.000Z'], 'back to draft, the window kept');
  eq((await confirmed('change_website_slide', { slideId: S1, op: 'approve' })).slide?.status, 'approved', 'change_website_slide approve');
  const bad = await confirmed('save_website_slide', { ...base, buttonLabel: 'Shop', buttonUrl: 'https://evil.example.com/' });
  ok(bad.isError && /button/i.test(bad.text), 'a button link off the allowed sites is refused by the Hub');
  ok(/both buttonLabel and buttonUrl/.test((await tool('save_website_slide', { ...base, buttonLabel: 'Shop' })).text), 'a button needs both halves');
  const S2 = (await confirmed('save_website_slide', { ...base, headline: 'Bins every day', storeId: 'BL1', then: 'approve' })).slideId;
  eq(slide(S2).store, 'BL1', 'a one-store slide');
  const op = await tool('order_website_slides', { slideIds: [S2, S1] });
  eq([op.before.map(s => s.id), op.after.map(s => s.id)], [[S1, S2], [S2, S1]], 'the reorder preview shows before and after');
  await tool('order_website_slides', { slideIds: [S2, S1], confirm: true, confirmToken: op.confirmToken });
  eq([slide(S2).sort, slide(S1).sort], [1, 2], 'D1: reordered');
  const pl = await confirmed('change_website_slide', { slideId: S1, op: 'pull', reason: 'Season over' });
  eq([pl.slide?.status, slide(S1).pull_reason], ['pulled', 'Season over'], 'pull');
  ok(/pulled and cannot be edited/.test((await tool('save_website_slide', { slideId: S1, headline: 'x' })).text), 'a pulled slide cannot be edited');
  NOW = Date.parse('2026-12-21T15:00:00Z');
  const before = count('site_slides');
  const ended = await tool('save_website_slide', { ...base, then: 'approve' });
  ok(ended.isError && /already ended/.test(ended.text) && count('site_slides') === before, 'approving a window that has ended is refused before anything is saved');
  NOW = Date.parse('2026-12-02T15:00:00Z');
});

// ── 10. Photos from a link (upload_website_photo) ──────────────────────────
// A stub web host. Only these addresses answer; anything else is still blocked.
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, ...Array(200).fill(7)]);
let changing = 0;
const blocked = globalThis.fetch;
globalThis.fetch = async (u, init) => {
  const s = String(u && u.url || u);
  const hit = { 'https://photos.example.com/bins.jpg': () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }),
    'https://photos.example.com/page.jpg': () => new Response('<html>a share page</html>', { headers: { 'Content-Type': 'image/jpeg' } }),
    'https://photos.example.com/big.jpg': () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg', 'Content-Length': String(16 * 1024 * 1024) } }),
    'https://photos.example.com/changing.jpg': () => new Response(new Uint8Array([...JPEG, ++changing]), { headers: { 'Content-Type': 'image/jpeg' } }),
    'https://photos.example.com/anim.gif': () => new Response(new Uint8Array([...'GIF89a'].map(c => c.charCodeAt(0)).concat(Array(50).fill(1))), { headers: { 'Content-Type': 'image/gif' } }),
    // No Content-Length, 16 MB streamed in 1 MB pieces: the size cap must hold while reading.
    'https://photos.example.com/endless.jpg': () => { let n = 0; return new Response(new ReadableStream({ pull(c) { if (n++ < 16) c.enqueue(new Uint8Array(1024 * 1024).fill(0xff)); else c.close(); } }), { headers: { 'Content-Type': 'image/jpeg' } }); },
    // A redirect that ends on plain http (the stub stands in for fetch following it).
    'https://photos.example.com/to-http.jpg': () => { const r = new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } }); Object.defineProperty(r, 'url', { value: 'http://cdn.example.com/x.jpg' }); return r; },
  }[s];
  return hit ? hit() : blocked(u, init);
};
const photoRow = (pid) => db.prepare('SELECT * FROM marketing_photos WHERE id = ?').get(pid);
await section('upload_website_photo', async () => {
  const args = { storeId: 'BL1', photoType: 'bins', url: 'https://photos.example.com/bins.jpg', note: 'From the supplier' };
  const n0 = count('marketing_photos'), d0 = doorCalls();
  const pv = await tool('upload_website_photo', args);
  eq([pv.from, pv.type, typeof pv.confirmToken], ['photos.example.com', 'image/jpeg', 'string'], 'the preview downloads it and says what it is');
  ok(/auto-drafted social post/.test(pv.effect), 'and that a bins photo joins the week\'s auto-drafted post');
  eq([count('marketing_photos'), doorCalls()], [n0, d0], 'the preview stores nothing');
  const r = await tool('upload_website_photo', { ...args, confirm: true, confirmToken: pv.confirmToken });
  const row = photoRow(r.photoId);
  eq([row?.store, row?.photo_type, row?.uploader, row?.note, row?.bytes, row?.content_type], ['BL1', 'bins', 'bhoward@bargainlane.com', 'From the supplier', JPEG.length, 'image/jpeg'],
    'confirm: in BL1\'s bin photos, filed as the superuser, the bytes it downloaded');
  ok(!!(await mainEnv.MEDIA.get(row.r2_key)), 'and the file is in R2');
  const used = await tool('save_website_preview', { storeId: 'BL1', saleDate: '2026-12-26', photoIds: [r.photoId] });
  ok(used.confirmToken && !used.warnings, 'a preview can use it at once');
  ok(/https link/.test((await tool('upload_website_photo', { ...args, url: 'http://photos.example.com/bins.jpg' })).text), 'http → refused');
  ok(/not a JPEG, PNG or WebP photo/.test((await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/page.jpg' })).text), 'an HTML page labelled image/jpeg → refused by its bytes');
  ok(/not a JPEG, PNG or WebP photo/.test((await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/anim.gif' })).text), 'a GIF → refused (the site shows JPEG, PNG and WebP)');
  ok(/over 15 MB/.test((await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/big.jpg' })).text), 'over 15 MB by its Content-Length → refused');
  ok(/over 15 MB/.test((await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/endless.jpg' })).text), 'over 15 MB with no Content-Length → refused while reading');
  ok(/redirected to http:/.test((await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/to-http.jpg' })).text), 'a redirect to http → refused');
  ok(/https link/.test((await tool('upload_website_photo', { ...args, url: 'https://user:pw@photos.example.com/bins.jpg' })).text), 'a user name in the link → refused');
  ok(/photoType/.test((await tool('upload_website_photo', { ...args, photoType: 'team' })).text), 'a team photo → refused (the site never shows those)');
  ok(/< >/.test((await tool('upload_website_photo', { ...args, note: '<b>x</b>' })).text), 'markup in the note → refused');
  const n1 = count('marketing_photos');
  const cpv = await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/changing.jpg' });
  const cc = await tool('upload_website_photo', { ...args, url: 'https://photos.example.com/changing.jpg', confirm: true, confirmToken: cpv.confirmToken });
  ok(cc.isError && /no longer what the preview showed/.test(cc.text) && count('marketing_photos') === n1, 'a file that changed since the preview → nothing stored');
});

// ── 11. A one-time upload link ─────────────────────────────────────────────
// As a browser sends the form: multipart, with its Content-Length (lengthless: true leaves it off).
const page = async (link, { method = 'GET', file, lengthless = false } = {}) => {
  let body, headers = {};
  if (file) {
    const form = new FormData(); form.append('photo', file, 'phone.jpg');
    const enc = new Response(form);
    body = new Uint8Array(await enc.arrayBuffer());
    headers = { 'Content-Type': enc.headers.get('content-type'), ...(!lengthless && { 'Content-Length': String(body.byteLength) }) };
  }
  const r = await main.fetch(new Request(link, { method, body, headers }), mainEnv, ctx);
  return { status: r.status, text: await r.text(), headers: r.headers };
};
const sha = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map(b => b.toString(16).padStart(2, '0')).join('');
await section('upload link', async () => {
  const d0 = doorCalls();
  const mk = await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'bins', note: 'Saturday bins' });
  ok(/^https:\/\/api\.retjghub\.com\/u\/[A-Za-z0-9_-]{43}$/.test(mk.link || ''), 'a link with a 43-character token');
  eq(doorCalls() - d0, 1, 'made through the agent door, no confirm needed');
  const token = mk.link.split('/u/')[1];
  const row = db.prepare('SELECT * FROM photo_upload_links WHERE id = ?').get(mk.linkId);
  eq([row?.token_hash === token, row?.token_hash, row?.created_by, row?.expires_at], [false, await sha(token), 'bhoward@bargainlane.com', '2026-12-02T15:15:00.000Z'],
    'D1 keeps only the token\'s SHA-256; 15 minutes; made by the superuser');
  eq((await tool('check_website_photo_upload', { linkId: mk.linkId })).status, 'waiting', 'check: waiting');
  const g = await page(mk.link);
  ok(g.status === 200 && g.text.includes('Add a bin photo for Coliseum') && g.text.includes('type="file"') && !/<script/i.test(g.text), 'the page: a plain form for a Coliseum bin photo, no script');
  ok(/default-src 'none'/.test(g.headers.get('content-security-policy') || '') && g.headers.get('cache-control') === 'no-store' && g.headers.get('referrer-policy') === 'no-referrer',
    'locked down: CSP, no-store, no referrer');
  const n0 = count('marketing_photos');
  const bad = await page(mk.link, { method: 'POST', file: new Blob(['not a photo'], { type: 'text/plain' }) });
  ok(bad.status === 400 && count('marketing_photos') === n0, 'a file that is not a photo → refused, nothing stored');
  const lie = await page(mk.link, { method: 'POST', file: new Blob(['<html>hi</html>'], { type: 'image/jpeg' }) });
  ok(lie.status === 400 && count('marketing_photos') === n0, 'an HTML file labelled image/jpeg → refused by its bytes');
  const gif = await page(mk.link, { method: 'POST', file: new Blob([new Uint8Array([...'GIF89a'].map(c => c.charCodeAt(0)))], { type: 'image/gif' }) });
  ok(gif.status === 400 && count('marketing_photos') === n0, 'a GIF → refused (JPEG, PNG or WebP only)');
  const nolen = await page(mk.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }), lengthless: true });
  ok(nolen.status === 411 && count('marketing_photos') === n0, 'no Content-Length → refused before the body is read');
  // Over the Hub's 15 MB but under the page's 16 MB: refused after the claim, and the link is given back.
  const huge = new Uint8Array(15 * 1024 * 1024 + 100); huge.set(JPEG);
  const hb = await page(mk.link, { method: 'POST', file: new Blob([huge], { type: 'image/jpeg' }) });
  ok(hb.status === 400 && count('marketing_photos') === n0, 'a photo over 15 MB → refused, nothing stored');
  eq((await tool('check_website_photo_upload', { linkId: mk.linkId })).status, 'waiting', 'and every refusal leaves the link unused (the claim is given back)');
  const up = await page(mk.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }) });
  ok(up.status === 200 && up.text.includes('Photo added'), 'a photo → added');
  const st = await tool('check_website_photo_upload', { linkId: mk.linkId });
  const pr = photoRow(st.photoId);
  eq([st.status, pr?.store, pr?.photo_type, pr?.uploader, pr?.note], ['uploaded', 'BL1', 'bins', 'bhoward@bargainlane.com', 'Saturday bins'], 'check: uploaded, with the photo\'s id; filed in BL1\'s bin photos');
  const again = await page(mk.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }) });
  ok(again.status === 410 && count('marketing_photos') === n0 + 1, 'a second photo with the same link → refused: one link, one photo');
  eq((await page(mk.link)).status, 410, 'and the page says it is used');
  const ex = await tool('create_website_photo_upload_link', { storeId: 'BL4', photoType: 'event' });
  NOW += 16 * 60 * 1000;
  eq([(await page(ex.link)).status, (await page(ex.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }) })).status], [410, 410], 'after 15 minutes the link is dead');
  eq((await tool('check_website_photo_upload', { linkId: ex.linkId })).status, 'expired', 'check: expired');
  NOW = Date.parse('2026-12-02T15:00:00Z');
  eq((await page('https://api.retjghub.com/u/' + 'A'.repeat(43))).status, 404, 'an unknown token → 404');
  eq((await page('https://api.retjghub.com/u/short')).status, 404, 'a malformed one → 404');
  ok(!logs.some(l => l.includes(token)), 'the token never reaches the logs');
  ok(/photoType/.test((await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'other' })).text), 'a link for a type the site never shows → refused');
  const sec = await main.fetch(new Request('https://api.retjghub.com/?action=photo-upload-link-create', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Snapshot-Secret': mainEnv.SNAPSHOT_SECRET || 'x' }, body: JSON.stringify({ store: 'BL1', photoType: 'bins' }) }), mainEnv, ctx);
  ok(sec.status === 403 || sec.status === 401, 'the public X-Snapshot-Secret cannot make a link');
  eq(count('photo_upload_links'), 2, 'only the two links made through the door exist');
  // A link that started storing and never recorded its photo (a failed last write) says so instead of "uploading" forever.
  db.prepare("INSERT INTO photo_upload_links (token_hash, store, photo_type, created_by, created_at, expires_at, used_at) VALUES ('x', 'BL1', 'bins', 'b', '2026-12-02T14:50:00.000Z', '2026-12-02T15:05:00.000Z', '2026-12-02T14:55:00.000Z')").run();
  const stuck = await tool('check_website_photo_upload', { linkId: Number(db.prepare("SELECT id FROM photo_upload_links WHERE token_hash = 'x'").get().id) });
  ok(stuck.status === 'unknown' && /get_website_photos/.test(stuck.next), 'a link stuck after its claim reads "unknown" and says where to look');
});

// ── 11b. iPhone photos (Brian, 2026-12-07: from his iPhone the link said "that isn't a photo the website can show") ──
// An iPhone sends its photo as HEIC unless it converts it, so the page converts HEIC to JPEG with the Images binding.
const ascii = (t) => [...t].map(c => c.charCodeAt(0));
const HEIC = new Uint8Array([0, 0, 0, 0x18, ...ascii('ftypheic'), 0, 0, 0, 0, ...ascii('mif1heic'), ...Array(400).fill(3)]);
const CONVERTED = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, ...Array(300).fill(9)]);
let imagesCalls = [], failImages = false;
const realImages = mainEnv.IMAGES;
mainEnv.IMAGES = { input(src) {
  imagesCalls.push(['input']);
  const h = { transform(o) { imagesCalls.push(['transform', o]); return h; },
    async output(o) { imagesCalls.push(['output', o]); if (failImages) throw new Error('IMAGES_TRANSFORM_ERROR'); return { response: () => new Response(CONVERTED, { headers: { 'Content-Type': o.format } }) }; } };
  return h;
} };
await section('iPhone HEIC through the upload link', async () => {
  const mk = await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'retail' });
  ok(/accept="image\/\*"/.test((await page(mk.link)).text), 'the page offers every photo on the phone (accept image/*)');
  const n0 = count('marketing_photos');
  const up = await page(mk.link, { method: 'POST', file: new Blob([HEIC], { type: 'image/heic' }) });
  ok(up.status === 200 && up.text.includes('Photo added'), 'an iPhone HEIC photo → added');
  const st = await tool('check_website_photo_upload', { linkId: mk.linkId });
  const pr = photoRow(st.photoId);
  eq([count('marketing_photos') - n0, pr?.content_type, pr?.bytes], [1, 'image/jpeg', CONVERTED.length], 'stored as the JPEG it was converted to');
  const obj = await mainEnv.MEDIA.get(pr.r2_key);
  eq(obj ? new Uint8Array(await new Response(obj.body).arrayBuffer())[3] : null, 0xdb, 'R2 holds the converted bytes');
  ok(/\.jpeg$/.test(pr.r2_key), 'under a .jpeg key');
  ok(imagesCalls.some(c => c[0] === 'output' && c[1].format === 'image/jpeg'), 'converted by the Images binding to JPEG');
  // Conversion fails (or there is no binding): nothing stored, the link stays usable, and the page says what to do instead.
  failImages = true;
  const mk2 = await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'retail' });
  const bad = await page(mk2.link, { method: 'POST', file: new Blob([HEIC], { type: 'image/heic' }) });
  ok(bad.status === 400 && /Most Compatible|Photo Library/.test(bad.text), 'a conversion that fails → the page says how to send a JPEG');
  eq([(await tool('check_website_photo_upload', { linkId: mk2.linkId })).status, count('marketing_photos') - n0], ['waiting', 1], 'nothing stored; the link is still usable');
  failImages = false;
  mainEnv.IMAGES = undefined;
  const nob = await page(mk2.link, { method: 'POST', file: new Blob([HEIC], { type: 'image/heic' }) });
  ok(nob.status === 400 && /Most Compatible|Photo Library/.test(nob.text), 'no Images binding → the same advice, not a crash');
  ok(logs.some(l => l.includes('"photo_link_refused"') && l.includes('ftypheic')), 'a refused file is logged by its first bytes, for diagnosis (never the token)');
  mainEnv.IMAGES = realImages;
});

// ── 11c. Server-made thumbnails (Brian, 2026-12-07) ────────────────────────
// The Hub's page sends a 320 px JPEG thumbnail with every upload (index.html spDownscale); the two new paths have no
// browser to make one, so the worker makes it with the Images binding: same size, JPEG, quality 72.
const THUMB = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, ...Array(60).fill(5)]);
let thumbCalls = [], failThumb = false;
mainEnv.IMAGES = { input() {
  let t = {};
  const h = { transform(o) { t = o; return h; },
    async output(o) {
      thumbCalls.push({ transform: t, output: o });
      if (t.width === 320 && failThumb) throw new Error('IMAGES_TRANSFORM_ERROR 9422');
      return { response: () => new Response(t.width === 320 ? THUMB : CONVERTED, { headers: { 'Content-Type': o.format } }) };
    } };
  return h;
} };
const thumbOf = (key) => String(key).replace(/\.[a-z0-9]+$/i, '') + '.thumb.jpg';   // worker.js thumbKeyOf
const r2bytes = async (key) => { const o = await mainEnv.MEDIA.get(key); return o ? new Uint8Array(await new Response(o.body).arrayBuffer()) : null; };
await section('server thumbnails', async () => {
  // From a link (upload_website_photo → the agent door → photo-upload).
  thumbCalls = [];
  const viaUrl = await confirmed('upload_website_photo', { storeId: 'BL1', photoType: 'event', url: 'https://photos.example.com/bins.jpg' });
  const a = photoRow(viaUrl.photoId);
  eq((await r2bytes(thumbOf(a.r2_key)))?.length, THUMB.length, 'from a link: a thumbnail is stored beside the photo');
  const tc = thumbCalls.find(c => c.transform.width === 320);
  eq([tc?.transform, tc?.output], [{ width: 320, height: 320, fit: 'scale-down' }, { format: 'image/jpeg', quality: 72 }], 'the page\'s own size: 320 px long edge, JPEG, quality 72');
  // Through the upload link: a JPEG, and an iPhone HEIC (converted, then thumbnailed).
  const mk = await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'retail' });
  await page(mk.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }) });
  const b = photoRow((await tool('check_website_photo_upload', { linkId: mk.linkId })).photoId);
  eq((await r2bytes(thumbOf(b.r2_key)))?.length, THUMB.length, 'through the upload link: a thumbnail too');
  const mk2 = await tool('create_website_photo_upload_link', { storeId: 'BL1', photoType: 'retail' });
  await page(mk2.link, { method: 'POST', file: new Blob([HEIC], { type: 'image/heic' }) });
  const c = photoRow((await tool('check_website_photo_upload', { linkId: mk2.linkId })).photoId);
  eq([c?.content_type, (await r2bytes(thumbOf(c.r2_key)))?.length], ['image/jpeg', THUMB.length], 'an iPhone photo: converted, and thumbnailed');
  // Best-effort: a failed thumbnail never fails the upload (grids fall back to the original, as before).
  failThumb = true;
  const mk3 = await tool('create_website_photo_upload_link', { storeId: 'BL4', photoType: 'event' });
  const up = await page(mk3.link, { method: 'POST', file: new Blob([JPEG], { type: 'image/jpeg' }) });
  const d = photoRow((await tool('check_website_photo_upload', { linkId: mk3.linkId })).photoId);
  ok(up.status === 200 && d && !(await r2bytes(thumbOf(d.r2_key))), 'a failed thumbnail: the photo is still added, with no thumbnail');
  failThumb = false;
  // The Hub's own upload is unchanged: its page sends the thumbnail, and one sent without is not made here.
  const n = thumbCalls.length;
  const form = new FormData(); form.append('store', 'BL1'); form.append('photo_type', 'retail'); form.append('photo', new Blob([JPEG], { type: 'image/jpeg' }), 'p.jpg');
  const hub = await (await main.fetch(new Request('https://api.retjghub.com/?action=photo-upload', { method: 'POST', headers: { Cookie: 'session=sess-u-admin' }, body: form }), mainEnv, ctx)).json();
  ok(hub.ok && !(await r2bytes(thumbOf(hub.r2_key))) && thumbCalls.length === n, 'a Hub upload without a thumbnail: unchanged (none made, no Images call)');
  mainEnv.IMAGES = realImages;
});

// ── The Jukebox (2026-12-29) ───────────────────────────────────────────────
await section('jukebox', async () => {
  const song = (title, on) => Number(db.prepare("INSERT INTO site_songs (title, r2_key, bytes, seconds, on_site, sort, created_by, created_at, updated_at) VALUES (?, 'jukebox/secret.mp3', 1000, 61, ?, 9, 'someone@bargainlane.com', '2026-12-01', '2026-12-01')").run(title, on).lastInsertRowid);
  const J1 = song('Bargain Queen', 1), J2 = song('Got Stealz', 0);
  const row = (sid) => db.prepare('SELECT * FROM site_songs WHERE id = ?').get(sid), player = () => db.prepare('SELECT show, song_id FROM site_player').get();
  const list = await tool('get_website_songs', {});
  eq([list.songs.map(s => [s.id, s.title, s.onSite]), list.player], [[[J1, 'Bargain Queen', true], [J2, 'Got Stealz', false]], { show: true, songId: null }], 'get_website_songs: every song, and the player');
  ok(!/secret|someone@/.test(JSON.stringify(list)), 'with no file name and no email');
  const d0 = doorCalls(), pv = await tool('change_website_jukebox', { op: 'on', songId: J2 });
  ok(/^PREVIEW/.test(pv.preview) && pv.confirmToken && doorCalls() === d0 && row(J2).on_site === 0, 'op on previews first and writes nothing');
  await confirmed('change_website_jukebox', { op: 'on', songId: J2 });
  await confirmed('change_website_jukebox', { op: 'home_song', songId: J2 });
  await confirmed('change_website_jukebox', { op: 'rename', songId: J2, title: 'Got Stealz!' });
  await confirmed('change_website_jukebox', { op: 'order', songIds: [J2, J1] });
  await confirmed('change_website_jukebox', { op: 'player', show: false });
  eq([row(J2).on_site, row(J2).title, row(J2).sort, row(J1).sort, { ...player() }], [1, 'Got Stealz!', 1, 2, { show: 0, song_id: J2 }], 'and each op, confirmed, is saved');
  const off = await tool('change_website_jukebox', { op: 'off', songId: J2 });
  ok(/home page has no song/.test(off.effect), 'taking the home page\'s song off says so');
  await confirmed('change_website_jukebox', { op: 'off', songId: J2 });
  eq([row(J2).on_site, player().song_id], [0, null], 'and clears the pick');
  const stale = await tool('change_website_jukebox', { op: 'off', songId: J1, confirm: true, confirmToken: off.confirmToken });
  ok(stale.isError && row(J1).on_site === 1, 'another preview\'s token writes nothing');
  for (const args of [{ op: 'delete', songId: J1 }, { op: 'on', songId: J1 }, { op: 'home_song', songId: J2 }, { op: 'on', songId: 999 }, { op: 'order', songIds: [J1] }, { op: 'player', show: false }, { op: 'rename', songId: J1, title: '<b>x</b>' }, { op: 'on', songId: J2, show: true }]) {
    const n = doorCalls(), r = await tool('change_website_jukebox', args);
    ok(r.isError && doorCalls() === n, `refused: ${JSON.stringify(args)}`);
  }
});

// ── 12. The future: every website action is in the MCP ─────────────────────
// The actions worker.js routes to a handleSite*Action, handleTicket*Action or handleMarketingCampaignAction handler, from its source.
function routedSiteActions(src) {
  const out = new Set();
  for (const m of src.matchAll(/if \(([^{}]*?)\)\s*\{[^{}]*?return (handle(?:Site|Ticket|MarketingCampaign)\w*Action)\(/g)) {
    for (const a of m[1].matchAll(/=== "([a-z0-9-]+)"/g)) out.add(a[1]);
  }
  return [...out];
}
const uncovered = (actions) => actions.filter(a => !(a in site.WEBSITE_EXPOSED) && !(a in site.WEBSITE_NOT_EXPOSED));
await section('completeness', async () => {
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const routed = routedSiteActions(src);
  ok(routed.length >= 37 && ['site-slide-order', 'bin-preview-save', 'ticket-event-save', 'ticket-door', 'marketing-campaign-send'].every(a => routed.includes(a)), `the scan finds the website actions (${routed.length})`);
  eq(uncovered(routed), [], 'every website action is exposed in the MCP or listed as not exposed (mcp/website.mjs)');
  eq(Object.keys(site.WEBSITE_EXPOSED).filter(a => !routed.includes(a)), [], 'no exposed action is missing from worker.js');
  eq(Object.keys(site.WEBSITE_EXPOSED).filter(a => a in site.WEBSITE_NOT_EXPOSED), [], 'none is both');
  const tools = new Set([...QUERIES.map(q => q.name), ...site.WEBSITE_TOOLS.map(t => t.name)]);
  eq(Object.values(site.WEBSITE_EXPOSED).flatMap(v => v.split(', ')).filter(t => !tools.has(t)), [], 'every tool named there exists');
  const readThrough = /const REPORTING_READ_THROUGH = new Set\(\[([\s\S]*?)\]\);/.exec(src)[1];
  const door = /const AGENT_WRITE_ACTIONS = new Map\(\[([\s\S]*?)\]\);/.exec(src)[1];
  for (const a of Object.keys(site.WEBSITE_EXPOSED)) {
    const isRead = readThrough.includes(`"${a}"`), isWrite = door.includes(`["${a}", "POST"]`);
    const want = site.WEBSITE_WRITE_ACTIONS.includes(a) ? [false, true, false] : site.WEBSITE_DOOR_READS.includes(a) ? [false, false, true] : [true, false, false];
    eq([isRead, isWrite, door.includes(`["${a}", "GET"]`)], want, `${a}: ${want[1] ? 'a write: the agent door only, never the read-through' : want[2] ? "a private read: the agent door only" : 'a read: the read-through only'}`);
  }
  // 🔑 Every page of the Hub's Website menu, by name, can be read here, and changed unless it only reports.
  const menu = /<div id="nav-website-sub"[\s\S]*?\n {10}<\/div>/.exec(fs.readFileSync(path.join(repo, 'index.html'), 'utf8'))[0];
  const pages = [...menu.matchAll(/data-page="([a-z-]+)"/g)].map(m => m[1]);
  eq([pages.length >= 6, pages.filter(p => !(p in site.WEBSITE_PAGES)), Object.keys(site.WEBSITE_PAGES).filter(p => !pages.includes(p))], [true, [], []], 'every page in the Website menu names its MCP tools');
  for (const [p, { read, write }] of Object.entries(site.WEBSITE_PAGES)) {
    ok(read.length && [...read, ...write].every(t => tools.has(t)) && (write.length || p === 'site-analytics'), `${p}: has a read, a way to change it (Analytics has nothing to change), and they all exist`);
  }
  // The scan itself catches what it is for: a new action on a handler, and a new handler.
  const added = src.replace('url.searchParams.get("action") === "site-slide-order"',
    'url.searchParams.get("action") === "site-slide-order" || url.searchParams.get("action") === "site-new-thing"');
  eq(uncovered(routedSiteActions(added)), ['site-new-thing'], 'a new action routed to a website handler would fail this test');
  const handler = src + '\n    if (url.searchParams.get("action") === "site-events") {\n      return handleSiteEventsAction(request, env);\n    }\n';
  eq(uncovered(routedSiteActions(handler)), ['site-events'], 'and so would a new handleSite*Action handler');
});

console.log = say;
say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
