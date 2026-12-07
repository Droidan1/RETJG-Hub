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
// - THE FUTURE: every action worker.js routes to a handleSite*Action handler is exposed in the MCP
//   (mcp/website.mjs WEBSITE_EXPOSED) or listed as not exposed. A new website action fails here.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, blockNetwork, stubWorkersRuntime } from './lib/worker-harness.mjs';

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
for (const f of ['migration-020.sql', 'migration-021.sql', 'migration-080.sql', 'migration-093.sql', 'migration-094.sql', 'migration-096.sql']) {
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
const READS = ['get_website_store', 'get_website_previews', 'get_website_slides', 'get_website_photos', 'get_website_analytics'];
const WRITES = ['save_website_preview', 'change_website_preview', 'update_website_store', 'set_website_store_day',
  'save_website_slide', 'change_website_slide', 'order_website_slides'];

// ── 1. Who is offered what ─────────────────────────────────────────────────
await section('offered', async () => {
  const list = (await rpc('tools/list')).result.tools;
  const names = list.map(t => t.name);
  ok(READS.every(r => names.includes(r)) && WRITES.every(w => names.includes(w)), 'the static key is offered the 4 website reads and the 7 writes');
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
  eq((await hit('store-settings-save', { headers: { 'X-Agent-Write-Key': WK, 'X-Agent-User': 'u-admin' } })).status, 403, 'agent door, an admin (not a superuser) → 403');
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
  ok(/unknown day/.test((await tool('update_website_store', { storeId: 'BL1', hours: { saturday: null } })).text), 'an unknown weekday is refused');
  // Stale: the page changes between the preview and the yes.
  const spv = await tool('update_website_store', { storeId: 'BL1', public: false });
  db.prepare("UPDATE store_settings SET revision = revision + 1 WHERE store = 'BL1'").run();
  const sr = await tool('update_website_store', { storeId: 'BL1', public: false, confirm: true, confirmToken: spv.confirmToken });
  ok(sr.isError && settings('BL1').public === 1, 'a confirm after the page changed → nothing written, still public');
  const created = await confirmed('update_website_store', { storeId: 'BL2', profile: { displayName: 'South Bend' } });
  eq([settings('BL2')?.public, JSON.parse(settings('BL2')?.profile_json || '{}').displayName, created.changed], [0, 'South Bend', ['profile']], 'a store with no settings gets them, page still off');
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

// ── 10. The future: every website action is in the MCP ─────────────────────
// The actions worker.js routes to a handleSite*Action handler, from its source.
function routedSiteActions(src) {
  const out = new Set();
  for (const m of src.matchAll(/if \(([^{}]*?)\)\s*\{\s*return (handleSite\w*Action)\(/g)) {
    for (const a of m[1].matchAll(/=== "([a-z0-9-]+)"/g)) out.add(a[1]);
  }
  return [...out];
}
const uncovered = (actions) => actions.filter(a => !(a in site.WEBSITE_EXPOSED) && !(a in site.WEBSITE_NOT_EXPOSED));
await section('completeness', async () => {
  const src = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
  const routed = routedSiteActions(src);
  ok(routed.length >= 16 && routed.includes('site-slide-order') && routed.includes('bin-preview-save'), `the scan finds the website actions (${routed.length})`);
  eq(uncovered(routed), [], 'every website action is exposed in the MCP or listed as not exposed (mcp/website.mjs)');
  eq(Object.keys(site.WEBSITE_EXPOSED).filter(a => !routed.includes(a)), [], 'no exposed action is missing from worker.js');
  eq(Object.keys(site.WEBSITE_EXPOSED).filter(a => a in site.WEBSITE_NOT_EXPOSED), [], 'none is both');
  const tools = new Set([...QUERIES.map(q => q.name), ...site.WEBSITE_TOOLS.map(t => t.name)]);
  eq(Object.values(site.WEBSITE_EXPOSED).flatMap(v => v.split(', ')).filter(t => !tools.has(t)), [], 'every tool named there exists');
  const readThrough = /const REPORTING_READ_THROUGH = new Set\(\[([\s\S]*?)\]\);/.exec(src)[1];
  const door = /const AGENT_WRITE_ACTIONS = new Map\(\[([\s\S]*?)\]\);/.exec(src)[1];
  for (const a of Object.keys(site.WEBSITE_EXPOSED)) {
    const isRead = readThrough.includes(`"${a}"`), isWrite = door.includes(`["${a}", "POST"]`);
    const want = site.WEBSITE_WRITE_ACTIONS.includes(a) ? [false, true] : [true, false];
    eq([isRead, isWrite], want, `${a}: ${want[1] ? 'a write: the agent door only, never the read-through' : 'a read: the read-through only'}`);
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
