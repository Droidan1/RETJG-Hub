// Deals Emails on the RETJG HUB MCP (Brian, 2026-12-28: Website › Deals Emails "to the MCP as read and write access"),
// driven end to end: the real MCP worker → service binding → the real main worker → the page's own handler → D1
// (node:sqlite), with Resend and the outside web stood in for here.
//
// What it pins:
// - a superuser's only: an admin who allowed website changes is neither offered the tools nor let through the door, and the
//   shared reporting key reaches none of it
// - 🛑 nothing goes to a customer without its own yes: saving never sends, a test goes to the acting person's own address,
//   and send/schedule say how many people first and want a test of that exact version
// - every change previews and writes nothing without the preview's token; a yes sent twice does its work once
// - the rendered email, with the person's live unsubscribe link in it, is never handed to an agent
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, stubWorkersRuntime } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const say = console.log.bind(console);
const ok = (c, m) => { if (c) pass++; else { fail++; say('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
async function section(name, fn) {
  try { await fn(); } catch (e) { ok(false, `${name}: stopped — ${String((e && e.stack) || e).split('\n').slice(0, 3).join(' | ')}`); }
}

// ── The outside: Resend, and a web host with images ────────────────────────
function png(seed) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const n = Buffer.alloc(4), z = Buffer.alloc(4), td = Buffer.concat([Buffer.from(t), d]); n.writeUInt32BE(d.length); z.writeUInt32BE(crc(td)); return Buffer.concat([n, td, z]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(4, 0); head.writeUInt32BE(3, 4); head.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.concat(Array.from({ length: 3 }, () => Buffer.from([0, ...Array(12).fill(seed)])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const web = {
  '/sofa.png': () => new Response(png(120), { headers: { 'Content-Type': 'image/png' } }),
  '/page': () => new Response('<!doctype html><p>share page</p>', { headers: { 'Content-Type': 'text/html' } }),
  '/pic.webp': () => new Response(Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(12)]), { headers: { 'Content-Type': 'image/webp' } }),
  '/big.png': () => new Response(Buffer.concat([png(1), Buffer.alloc(1024 * 1024)]), { headers: { 'Content-Type': 'image/png' } }),
};
const mails = [];          // every email Resend took: { to, subject, key }
let resendStatus = 200;
globalThis.fetch = async (input, opts = {}) => {
  const u = new URL(input instanceof Request ? input.url : String(input));
  if (u.origin === 'https://api.resend.com' && /^\/emails(\/batch)?$/.test(u.pathname)) {
    if (resendStatus !== 200) return new Response(JSON.stringify({ name: 'application_error' }), { status: resendStatus });
    const body = JSON.parse(opts.body), list = Array.isArray(body) ? body : [body];
    const ids = list.map((e, i) => { mails.push({ to: [].concat(e.to), subject: e.subject, key: String(opts.headers.Authorization).slice(7) }); return { id: `re-${mails.length}-${i}` }; });
    return new Response(JSON.stringify(Array.isArray(body) ? { data: ids } : ids[0]), { status: 200 });
  }
  if (u.host === 'img.example.com' && web[u.pathname]) return web[u.pathname]();
  throw new Error('outbound fetch blocked: ' + u.href.slice(0, 80));
};

// ── The Hub ────────────────────────────────────────────────────────────────
const UP = 'test-briefing-key', MCP = 'test-mcp-key', WK = 'test-agent-write-key', MKT = 're_marketing', SIGNING = 'signing-key';
const SU = 'bhoward@bargainlane.com';   // the harness's superuser
const logs = [];
console.log = (...a) => { logs.push(a.map(String).join(' ')); };
const main = await loadWorker(repo);
const { db, env: mainEnv } = makeEnv(repo);
const read = (f) => fs.readFileSync(path.join(repo, f), 'utf8');
db.exec(read('migration-093.sql'));
applyMigrationAlters(db, repo);
for (const m of ['107', '108', '112', '113', '114']) db.exec(read(`migration-${m}.sql`));
db.exec(`CREATE TABLE IF NOT EXISTS notification_log (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, type TEXT NOT NULL,
  event_type TEXT NOT NULL, status TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), provider_message_id TEXT);`);
Object.assign(mainEnv, { MORNING_BRIEFING_KEY: UP, AGENT_WRITE_KEY: WK, RESEND_API_KEY: 're_hub', RESEND_MARKETING_API_KEY: MKT, RESEND_WEBHOOK_SECRET: 'whsec_dGVzdA==',
  SIGNUP_FROM: 'The Bargain Lane <deals@news.example.com>', TICKETS_SIGNING_KEY: SIGNING, SITE_TICKETS_KEY: 'site-key' });
const unsub = (email) => crypto.createHmac('sha256', SIGNING).update(`unsub|${email}`).digest('base64url');
const CONTACTS = ['ann@customers.test', 'bob@customers.test', 'cy@customers.test'];
for (const email of CONTACTS) {
  db.prepare(`INSERT INTO marketing_contacts (email, source, consent_text, consented_at, unsubscribe_token_hash, updated_at) VALUES (?, 'klaviyo', 'c', '2025-01-01T00:00:00.000Z', ?, '2025-01-01')`)
    .run(email, crypto.createHash('sha256').update(unsub(email)).digest('hex'));
}
let NOW = Date.parse('2026-12-28T15:00:00Z');   // 10:00 AM Eastern
Date.now = () => NOW;
const later = (min) => { NOW += min * 60e3; };

await stubWorkersRuntime();
const { default: mcp, PROVIDER_OPTIONS } = await import(pathToFileURL(path.join(repo, 'mcp', 'worker.mjs')).href);
const site = await import(pathToFileURL(path.join(repo, 'mcp', 'website.mjs')).href);
const waits = [];
const ctx = { waitUntil: (p) => { waits.push(Promise.resolve(p).catch(() => {})); }   /* the minute's other jobs lack their tables here */, passThroughOnException: () => {} };
const upstream = [];
const env = { MCP_KEY: MCP, REPORTING_API_KEY: UP, AGENT_WRITE_KEY: WK, MCP_KEY_USER: 'u-su',
  API: { fetch: async (r) => { upstream.push({ url: r.url, method: r.method, key: r.headers.get('X-API-Key'), wk: r.headers.get('X-Agent-Write-Key') }); return main.fetch(r, mainEnv, ctx); } } };
let id = 1;
const post = (method, params) => new Request('https://mcp.retjghub.com/mcp', { method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MCP }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
const viaKey = (method, params = {}) => mcp.fetch(post(method, params), env, ctx).then(r => r.json());
const signedIn = (userId, role, scope) => (method, params = {}) => PROVIDER_OPTIONS.apiHandler.fetch(post(method, params), env,
  { props: { userId, role, email: 'x@y.z' }, auth: { scope, clientId: 'chatgpt' } }).then(r => r.json());
const admin = signedIn('u-admin', 'admin', ['mcp:read', 'website:write']);
const owner = signedIn('u-su', 'superuser', ['mcp:read', 'website:write']);
const ownerReads = signedIn('u-su', 'superuser', ['mcp:read']);
const answers = [];
async function tool(name, args = {}, via = viaKey) {
  const r = await via('tools/call', { name, arguments: args });
  if (!r.result) return { noResult: true, code: r.error?.code };
  answers.push(r.result.content[0].text);
  return r.result.isError ? { isError: true, text: r.result.content[0].text } : JSON.parse(r.result.content[0].text);
}
const rows = () => db.prepare('SELECT * FROM marketing_campaigns ORDER BY id').all();
const row = (i) => db.prepare('SELECT * FROM marketing_campaigns WHERE id = ?').get(i);
const stored = () => [...mainEnv.MEDIA._store.keys()].filter(k => k.startsWith('email-img/')).length;
const dump = () => JSON.stringify([rows(), db.prepare('SELECT * FROM marketing_campaign_sends').all(), stored(), mails.length]);
async function yes(name, args, via = viaKey) {
  const was = dump(), pv = await tool(name, args, via);
  if (!pv.confirmToken) throw new Error(`no preview for ${name} ${JSON.stringify(args)}: ${JSON.stringify(pv).slice(0, 400)}`);
  const bare = await tool(name, { ...args, confirm: true }, via);
  ok(/^PREVIEW/.test(pv.preview) && bare.isError && /Nothing was written/.test(bare.text) && dump() === was, `${name} ${args.op || args.then || ''}: a preview, and a confirm without its token, save and send nothing`);
  const go = { ...args, confirm: true, confirmToken: pv.confirmToken };
  return { pv, go, out: await tool(name, go, via) };
}
const refused = async (name, args, re, m, via = viaKey) => {
  const was = dump(), r = await tool(name, args, via);
  ok(r.isError && re.test(r.text) && dump() === was, `${m} — got ${JSON.stringify(r).slice(0, 260)}`);
};
const tick = async () => { await main.scheduled({ cron: '* * * * *', scheduledTime: NOW }, mainEnv, ctx); await Promise.all(waits.splice(0)); };

const TOOLS = ['get_website_emails', 'save_website_email', 'change_website_email'];
const ACTIONS = ['marketing-campaigns', 'marketing-campaign-get', 'marketing-campaign-save', 'marketing-campaign-image', 'marketing-campaign-test', 'marketing-campaign-send',
  'marketing-campaign-pause', 'marketing-campaign-resume', 'marketing-campaign-cancel', 'marketing-campaign-delete'];
const BUDDY = 'https://bargainlane.com/brand/email-buddy-waving-v1.png';
const BLOCKS = [{ type: 'headline', text: 'New bins Friday' }, { type: 'text', text: 'Doors open at nine.\n\nPrices drop  every day.' },
  { type: 'button', label: 'Find your store', url: 'https://bargainlane.com/stores' }, { type: 'small', text: 'While supplies last.' }];
const NEW = { name: 'Friday bins', subject: 'New bins Friday', preheader: 'Doors open at nine', blocks: BLOCKS };

// ── A. Who is offered what ─────────────────────────────────────────────────
await section('A offered', async () => {
  const list = async (via) => (await via('tools/list')).result.tools;
  const all = await list(viaKey), own = (await list(owner)).map(t => t.name), adm = (await list(admin)).map(t => t.name), rd = (await list(ownerReads)).map(t => t.name);
  ok(TOOLS.every(x => all.some(t => t.name === x) && own.includes(x)), 'A the static key and a signed-in owner who allowed website changes get the three tools');
  ok(adm.includes('change_website_slide') && !TOOLS.some(x => adm.includes(x)), 'A 🛑 an admin who allowed website changes gets the website tools, not the deals emails');
  ok(!TOOLS.some(x => rd.includes(x)), 'A 🛑 a read-only connection gets none, the read included');
  const n = upstream.length;
  for (const via of [admin, ownerReads]) for (const x of TOOLS) eq((await tool(x, { emailId: 1, op: 'send' }, via)).code, -32602, `A 🛑 nor by name: ${x}`);
  eq(upstream.length, n, 'A   and nothing went upstream');
  const by = Object.fromEntries(all.map(t => [t.name, t]));
  eq(TOOLS.map(x => [by[x].annotations.readOnlyHint, by[x].annotations.destructiveHint]), [[true, false], [false, false], [false, true]], 'A the read is a read; sending is marked destructive');
  ok(TOOLS.slice(1).every(x => by[x].inputSchema.additionalProperties === false && by[x].inputSchema.properties.confirmToken && /without confirm first.*only after they say yes.*confirmToken/i.test(by[x].description)), 'A both changes say to preview and ask first');
  ok(/email customers.*can't be taken back.*plainly asked/i.test(by.change_website_email.description), 'A 🛑 and the one that sends says what that means');
});

// ── B. The door ────────────────────────────────────────────────────────────
await section('B door', async () => {
  const door = (qs, { user = 'u-su', key = WK, method = 'POST', header = 'X-Agent-Write-Key' } = {}) => main.fetch(new Request('https://api.retjghub.com/' + qs, { method,
    headers: { 'Content-Type': 'application/json', [header]: key, 'X-Agent-User': user }, ...(method !== 'GET' && { body: '{}' }) }), mainEnv, ctx).then(r => r.status);
  const src = read('worker.js');
  const webOnly = /const AGENT_WEBSITE_ACTIONS = new Set\(\[([\s\S]*?)\]\);/.exec(src)[1];
  eq([...site.WEBSITE_SUPERUSER_ACTIONS].sort(), [...ACTIONS].sort(), 'B the actions the tools use');
  for (const a of ACTIONS) {
    const method = ['marketing-campaigns', 'marketing-campaign-get'].includes(a) ? 'GET' : 'POST', other = method === 'GET' ? 'POST' : 'GET';
    eq([await door(`?action=${a}`, { method, user: 'u-admin' }), await door(`?action=${a}`, { method, user: 'u-mgr1' }), await door(`?action=${a}`, { method, key: 'wrong' }), await door(`?action=${a}`, { method: other })],
      [403, 403, 401, 405], `B 🛑 ${a}: no admin, no manager, no wrong key, one method`);
    ok([401, 403].includes(await door(`?action=${a}`, { method, key: UP, header: 'X-API-Key' })), `B 🛑 ${a}: not on the shared reporting key`);
    ok(!webOnly.includes(`"${a}"`), `B 🛑 ${a} is not among the actions an admin's agent may do`);
  }
  eq([await door('?action=marketing-campaigns', { method: 'GET' }), await door('?action=marketing-campaigns&id=1', { method: 'GET' })], [200, 400], 'B the list is let through, with no parameter');
  eq(await door('?action=marketing-engagement-backfill'), 401, 'B 🛑 the contact list\'s own backfill is not on the door');
  eq([rows().length, mails.length], [0, 0], 'B   and those calls wrote and sent nothing');
});

// ── C. Writing a draft ─────────────────────────────────────────────────────
let mail;
await section('C save', async () => {
  const empty = await tool('get_website_emails');
  eq(empty, { warmedUp: false, canSend: true, bouncesRecorded: true, emails: [] }, 'C the empty list');
  const { pv, go, out } = await yes('save_website_email', NEW);
  eq([pv.email.audience, pv.email.warmUp, /No customer gets it/.test(pv.effect)], ['everyone on the deals list who can be mailed', true, true], 'C the preview: who, the warm-up set by itself, and that nobody gets it');
  mail = out.emailId;
  const r = row(mail);
  eq([out.status, out.tested, r.status, r.name, r.subject, r.preheader, r.audience, r.ramp, JSON.parse(r.blocks_json)[1].text], ['draft', false, 'draft', 'Friday bins', 'New bins Friday', 'Doors open at nine', 'all', 1, 'Doors open at nine.\n\nPrices drop every day.'],
    'C saved as a draft, its paragraphs kept');
  const again = await tool('save_website_email', go);
  ok(again.isError && rows().length === 1, 'C 🛑 the same yes sent twice makes one email');
  eq(mails.length, 0, 'C 🛑 and no email went anywhere');

  later(1);
  const e = await yes('save_website_email', { emailId: mail, subject: 'New bins this Friday' });
  eq([e.pv.changes, row(mail).subject, row(mail).name, JSON.parse(row(mail).blocks_json).length], [['subject'], 'New bins this Friday', 'Friday bins', 4], 'C an edit changes what was given and keeps the rest');
  await refused('save_website_email', { emailId: mail, subject: 'New bins this Friday' }, /Nothing would change/, 'C an edit that changes nothing');
  await refused('save_website_email', { subject: 'x', blocks: BLOCKS }, /name is required/, 'C a new email needs a name');
  await refused('save_website_email', { ...NEW, warmUp: false }, /has to use the warm-up/, 'C 🛑 an email to everyone without the warm-up, before one has finished');
  await refused('save_website_email', { ...NEW, subject: 'a <b>' }, /may not contain/, 'C no markup');
  await refused('save_website_email', { ...NEW, blocks: [{ type: 'button', label: 'Go', url: 'http://x.test' }] }, /blocks\[0\]\.url must be an https/, 'C a button needs an https address');
  await refused('save_website_email', { ...NEW, blocks: [{ type: 'text', text: 'x', url: 'https://x.test' }] }, /does not take url/, 'C a field a block does not take');
  await refused('save_website_email', { ...NEW, blocks: [] }, /1 to 40/, 'C an empty email');
  await refused('save_website_email', { ...NEW, sendAt: '2026-12-30T09:00' }, /sendAt/, 'C 🛑 saving takes no send time');
  await refused('save_website_email', { ...NEW, then: 'send' }, /then is draft or test/, 'C 🛑 nor "then: send"');
  await refused('save_website_email', { emailId: 99, subject: 'x' }, /404/, 'C an email that is not there');
});

// ── D. Images ──────────────────────────────────────────────────────────────
await section('D images', async () => {
  const blocks = [BLOCKS[0], { type: 'image', src: 'https://img.example.com/sofa.png', alt: 'A grey sofa' }, { type: 'image', src: BUDDY, alt: 'Buddy waving' }, { type: 'image', src: 'https://img.example.com/sofa.png', alt: 'The same sofa' }];
  const { pv, out } = await yes('save_website_email', { ...NEW, name: 'With pictures', blocks });
  eq(pv.newImages.map(x => [x.from, x.type]), [['img.example.com', 'image/png']], 'D the preview names the one new image');
  const b = JSON.parse(row(out.emailId).blocks_json);
  ok(/^https:\/\/api\.retjghub\.com\/public\/v1\/email-img\/[0-9a-f-]{36}\.png$/.test(b[1].src) && b[3].src === b[1].src && stored() === 1, 'D 🔑 the link was kept as the Hub\'s own copy, once for both places');
  eq([b[1].width, b[1].height, b[2].src, b[2].width, b[2].height], [4, 3, BUDDY, 160, 235], 'D with its size, and Buddy at the page\'s size');
  later(1);
  const n = stored();
  const look = (await tool('get_website_emails', { emailId: out.emailId })).email.blocks;
  await yes('save_website_email', { emailId: out.emailId, blocks: [...look, { type: 'text', text: 'See you there.' }] });
  eq([JSON.parse(row(out.emailId).blocks_json).length, stored()], [5, n], 'D the blocks as read go back as they are; nothing is stored again');
  for (const [p, re, m] of [['/page', /not a JPEG|not an image|isn't|share page/i, 'a share page'], ['/pic.webp', /WebP.*JPEG or PNG/, 'a WebP, which Outlook can\'t show'], ['/big.png', /over 1 MB/, 'an image over 1 MB']]) {
    await refused('save_website_email', { ...NEW, blocks: [BLOCKS[0], { type: 'image', src: 'https://img.example.com' + p, alt: 'x' }] }, re, `D ${m}`);
  }
  await refused('save_website_email', { ...NEW, blocks: [{ type: 'image', src: BUDDY }] }, /alt/, 'D an image without alt text');
  const only = await tool('save_website_email', { ...NEW, blocks: [{ type: 'image', src: BUDDY, alt: 'Buddy' }] });
  ok(/only images/.test(only.warning), 'D an email of images alone: a warning, as the page gives');
  // An image that changed between the preview and the yes is a different image.
  const real = web['/sofa.png'], args = { ...NEW, name: 'Swap', blocks };
  const p1 = await tool('save_website_email', args);
  web['/sofa.png'] = () => new Response(png(7), { headers: { 'Content-Type': 'image/png' } });
  await refused('save_website_email', { ...args, confirm: true, confirmToken: p1.confirmToken }, /Nothing was written/, 'D 🛑 an image swapped after the preview');
  web['/sofa.png'] = real;
});

// ── E. A test, then to customers ───────────────────────────────────────────
await section('E test and send', async () => {
  await refused('change_website_email', { emailId: mail, op: 'send' }, /No test of this exact version/, 'E 🛑 untested: no send');
  await refused('change_website_email', { emailId: mail, op: 'schedule', sendAt: '2026-12-30T10:00' }, /No test of this exact version/, 'E 🛑 nor a schedule');
  later(1);
  const t = await yes('change_website_email', { emailId: mail, op: 'test' }, owner);
  eq([t.out.tested, mails.map(m => [m.to, m.subject, m.key])], [true, [[[SU], '[TEST] New bins this Friday', MKT]]], 'E 🛑 the test goes to the acting person\'s own Hub address and nobody else');
  ok((await tool('change_website_email', t.go, owner)).isError && mails.length === 1, 'E the same yes sent twice sends one test');
  eq((await tool('get_website_emails', { emailId: mail })).email.tested, true, 'E and the email reads as tested');

  // An edit unsettles it, and saving with a test settles it again in one yes.
  later(1);
  const s = await yes('save_website_email', { emailId: mail, preheader: 'Doors at nine', then: 'test' });
  eq([s.out.tested, mails.length, mails[1].to, /to nobody else/.test(s.pv.effect), row(mail).status], [true, 2, [SU], true, 'draft'], 'E save then test: one yes, to that address only, still a draft');
  later(1);
  await yes('save_website_email', { emailId: mail, preheader: '' });
  await refused('change_website_email', { emailId: mail, op: 'send' }, /No test of this exact version/, 'E 🛑 an edit after the test needs a new test');
  resendStatus = 500;
  later(1);
  const bad = await yes('save_website_email', { emailId: mail, preheader: 'Doors at nine sharp', then: 'test' });
  ok(bad.out.isError && /saved as a draft/.test(bad.out.text) && /op test/.test(bad.out.text) && row(mail).preheader === 'Doors at nine sharp', 'E a test that Resend refuses: says the draft was saved, and how to try again');
  resendStatus = 200;
  later(1);
  await yes('change_website_email', { emailId: mail, op: 'test' });

  for (const [x, re] of [['2026-12-28T09:00', /has passed/], ['2027-04-01T09:00', /60 days/], ['tomorrow', /YYYY-MM-DDTHH:MM/], ['2026-12-32T09:00', /YYYY|real Eastern time/]]) await refused('change_website_email', { emailId: mail, op: 'schedule', sendAt: x }, re, `E schedule for ${x}`);
  await refused('change_website_email', { emailId: mail, op: 'send', sendAt: '2026-12-30T10:00' }, /sendAt/, 'E 🛑 op send takes no time: it means now');

  later(1);
  const sch = await yes('change_website_email', { emailId: mail, op: 'schedule', sendAt: '2026-12-30T10:00' });
  eq([sch.pv.goesTo.people, sch.pv.starts, sch.out.status, sch.out.startsAt, row(mail).scheduled_for], [3, '2026-12-30T10:00 Eastern', 'scheduled', '2026-12-30T10:00 Eastern', '2026-12-30T15:00:00.000Z'], 'E scheduled: 3 people, 10 AM Eastern = 15:00 UTC');
  ok(/emails customers: 3 people/.test(sch.pv.effect) && /can't be taken back/.test(sch.pv.effect) && /read the test/.test(sch.pv.askFirst), 'E 🛑 the preview says it mails customers, how many, and that it can\'t be undone');
  await refused('save_website_email', { emailId: mail, subject: 'Changed' }, /scheduled; only a draft/, 'E a scheduled email is not edited');
  await refused('change_website_email', { emailId: mail, op: 'delete' }, /needs it draft/, 'E nor deleted');
  later(1);
  await yes('change_website_email', { emailId: mail, op: 'cancel' });
  eq([row(mail).status, row(mail).scheduled_for], ['draft', null], 'E cancel: a draft again');

  later(1);
  const before = mails.length;
  const now = await yes('change_website_email', { emailId: mail, op: 'send' });
  eq([now.pv.starts, now.pv.goesTo, now.out.status, mails.length], ['within a minute', { people: 3, who: 'everyone on the deals list who can be mailed', onTheFirstDay: 3 }, 'scheduled', before], 'E send: who, how many, when');
  ok((await tool('change_website_email', now.go)).isError, 'E 🛑 the same yes sent twice is refused');
  await tick();
  eq(mails.slice(before).filter(m => m.key === MKT).flatMap(m => m.to).sort(), CONTACTS, 'E the sender then mails exactly the people the preview counted');
});

// ── F. While it sends ──────────────────────────────────────────────────────
await section('F pause, resume, stop, delete', async () => {
  const mk = (status, over = {}) => Number(db.prepare(`INSERT INTO marketing_campaigns (uid, name, subject, blocks_json, content_hash, audience, ramp, status, paused_reason, started_at, created_at, updated_at)
    VALUES (?, 'Running', 'Running', '[{"type":"headline","text":"x"}]', 'h', 'all', 1, ?, ?, '2026-12-28T14:00:00.000Z', 'x', '2026-12-28T14:00:00.000Z')`).run('u' + Math.random(), status, over.reason || null).lastInsertRowid);
  const run = mk('sending');
  await refused('change_website_email', { emailId: run, op: 'resume' }, /needs it paused/, 'F resume what is not paused');
  await yes('change_website_email', { emailId: run, op: 'pause' });
  eq([row(run).status, row(run).paused_reason], ['paused', 'MANUAL'], 'F paused');
  later(1);
  const back = await yes('change_website_email', { emailId: run, op: 'resume' });
  ok(row(run).status === 'sending' && /goes on emailing customers/.test(back.pv.effect) && /Someone paused/.test(back.pv.pausedReason), 'F resumed, after saying why it was paused and that it mails people');
  later(1);
  const end = await yes('change_website_email', { emailId: run, op: 'cancel' });
  ok(row(run).status === 'cancelled' && /can't be undone/.test(end.pv.effect), 'F stopped for good');
  const bounced = mk('paused', { reason: 'AUTO_BOUNCES' });
  const list = await tool('get_website_emails');
  ok(/too many hard bounces/.test(list.emails.find(x => x.id === bounced).pausedReason), 'F the list says why one paused itself');
  const draft = rows().find(r => r.status === 'draft').id;
  const del = await yes('change_website_email', { emailId: draft, op: 'delete' });
  ok(del.out.deleted === true && !row(draft), 'F a draft is deleted');
  await refused('change_website_email', { emailId: mail, op: 'delete' }, /needs it draft/, 'F 🛑 one that went out is not');
  await refused('change_website_email', { emailId: mail, op: 'blast' }, /op is one of/, 'F an op there is not');
});

// ── G. Nothing private, and no way round ───────────────────────────────────
await section('G private', async () => {
  const one = await tool('get_website_emails', { emailId: mail });
  ok(one.email.blocks.length === 4 && !('preview' in one) && !('html' in one), 'G one email: its blocks, not the rendered email');
  ok(!answers.some(a => /unsubscribe\//.test(a) || a.includes(unsub(SU))), 'G 🛑 no answer holds an unsubscribe link');
  ok(![...answers, ...logs].some(a => CONTACTS.some(c => a.includes(c)) || a.includes(SU)), 'G 🛑 no address in any answer or log line');
  ok(upstream.length > 40 && upstream.filter(u => /action=marketing-/.test(u.url)).every(u => u.wk === WK && !u.key), 'G 🛑 every call went through the agent door, never on the reporting key');
  delete mainEnv.RESEND_MARKETING_API_KEY;
  const { emails, ...setup } = await tool('get_website_emails');
  eq(setup, { warmedUp: true, canSend: false, bouncesRecorded: true, missingOnTheServer: ['RESEND_MARKETING_API_KEY'] }, 'G what the server still lacks is said (and that the warm-up in E has finished)');
  await refused('save_website_email', { ...NEW, name: 'No key', then: 'test' }, /isn't set up/, 'G no marketing key: no test');
  mainEnv.RESEND_MARKETING_API_KEY = MKT;
});

console.log = say;
say(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
