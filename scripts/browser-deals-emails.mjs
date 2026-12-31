// Website › Deals Emails (2026-12-16; Admin › Bargain Lane until 2026-12-28; docs/plans/klaviyo-phase-3-campaigns.md §6, C4, C12) — in a REAL
// BROWSER, against a fake worker that answers worker.js's campaign shapes (handleMarketingCampaignAction) and refuses
// what it refuses, on a desktop and a phone, in light, dark and pure black.
//
// 🛑 NOT PART OF `scripts/test.sh` (it needs playwright-core and a Chromium). Run it by hand after a change:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-deals-emails.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// DLE_INDEX=<path> serves that index.html instead of dist's (to prove the check fails on main's page). DLE_SHOTS=<dir>
// saves a screenshot per theme. Every name, subject and address here is made up (this repo is public).
//
// The worker's half (who may call it, the sender, the webhook) is scripts/test-marketing-campaigns.mjs. This checks the page:
//   1. Access: a superuser has the page, in the Website group and the phone's Menu, and Admin no longer has it; an admin
//      never, not even by hand
//   2. Compose: fields and blocks, add, reorder, remove; Save sends exactly the worker's shape; the page refuses what
//      the worker would (an empty block, an http:// link) with no call; a typed name or subject is painted as text
//   3. Images: upload as multipart field "image"; JPEG/PNG and 1 MB checked first; alt text needed; the server's refusal
//   4. The image-only warning: no headline or no text block (and its control)
//   5. Send stays off until the CURRENT content is tested: off untested, on after a test, off again after an edit and
//      after a save that changed the content, on after a save that didn't; and over the size limit
//   6. The confirm (uiConfirm, never confirm()): the audience count and today's warm-up share; Cancel sends nothing;
//      Send now and Schedule send exactly { id, contentHash[, scheduledFor] }, the time read as Eastern
//   7. Every refusal in plain words: NOT_CONFIGURED (from `configured`), NOT_MIGRATED, NOT_TESTED, STALE, WRONG_STATUS,
//      TEST_LIMIT, every paused reason, no answer; content that changed under the page is caught before the question
//   8. Pause, Resume, Cancel and Unschedule, each asking first where it should
//   9. Stats refresh while one sends (every 15 s, the clock faked), follow a change of status, and stop when the page is left
//  10. The preview: the server's html byte for byte in <iframe sandbox="">, no script runs and neither side reaches the
//      other; the dark view
//  11. Every theme: painted contrast ≥ 4.5:1, no console errors, nothing wider than a phone, no native dialogs
//  12. Warm-up first (409 WARMUP_FIRST): until a warm-up email has finished, an email to everyone can't be set to go
//      without the warm-up, the page says why beside the box, and the server's refusal is said in plain words
//  13. Add Buddy (2026-12-16): waving or thumbs up adds an image block with the website's Buddy PNG, its alt text and
//      size, nothing uploaded, even with no image storage; Save sends it; the preview frame loads it from bargainlane.com
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:\n  npm install --no-save playwright-core\n  bash scripts/build.sh < /dev/null\n  node scripts/browser-deals-emails.mjs\n');
  process.exit(2);
}
import http from 'node:http';
import { blockLiveApi } from './lib/no-live-api.mjs';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh < /dev/null first.'); process.exit(2); }
const INDEX = process.env.DLE_INDEX ? path.resolve(process.env.DLE_INDEX) : path.join(root, 'index.html');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const p = decodeURIComponent(q.url.split('?')[0]);
  const f = p === '/' || p === '/index.html' ? INDEX : path.join(root, p);
  if ((f !== INDEX && !f.startsWith(root)) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [], measured = [];
const check = (c, m) => { results.push([!!c, m]); };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);
const SHOTS = process.env.DLE_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); };

// ── colour (as browser-contact-import.mjs measures it) ─────────────────
const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
const over = (top, base) => [0, 1, 2].map(i => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// The text colour of EVERY element matching `sel` (with text, or a value typed in it) against everything painted under
// it, composited from the page's own ground up; the lowest ratio is the one reported.
async function contrast(page, sel, label, theme) {
  const all = await page.evaluate((s) => [...document.querySelectorAll(s)].filter(n => n.getClientRects().length && (n.textContent.trim() || (n.value || '').trim())).map(n => {
    const layers = [];
    for (let e = n; e; e = e.parentElement) layers.push(getComputedStyle(e).backgroundColor);
    layers.push(getComputedStyle(document.documentElement).backgroundColor);
    return { fg: getComputedStyle(n).color, layers };
  }), sel);
  if (!all.length) { check(false, `[${theme}] ${label}: nothing painted matches ${sel}`); return; }
  let worst = Infinity;
  for (const got of all) {
    let bg = [255, 255, 255, 1];
    for (const l of got.layers.slice().reverse()) { const c = rgba(l); if (c[3] > 0) bg = over(c, bg); }
    worst = Math.min(worst, ratio(over(rgba(got.fg), bg), bg));
  }
  measured.push(`${theme.padEnd(12)} ${label} ${worst.toFixed(2)}:1 (${all.length})`);
  check(worst >= 4.5, `[${theme}] ${label} is ≥ 4.5:1 (${worst.toFixed(2)}:1 over ${all.length})`);
}

// ── the fake worker, inside the page: worker.js's shapes and refusals ──
function pageMocks({ who, theme, seed }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
    localStorage.setItem('bioPromptDismissed', '1');
  } catch (e) {}
  const API = 'https://api.retjghub.com/';
  const IMG = /^https:\/\/api\.retjghub\.com\/public\/v1\/email-img\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png)$/;
  // worker.js CAMPAIGN_BRAND_IMG: the website's own email PNGs (the logo, Buddy), exactly this shape.
  const BRAND_IMG = /^https:\/\/bargainlane\.com\/brand\/email-[a-z0-9]+(?:-[a-z0-9]+)*-v[0-9]{1,6}\.png$/;
  const ZERO = () => ({ audience: 0, queued: 0, sending: 0, sent: 0, skipped: 0, failed: 0, cancelled: 0, delivered: 0, bounced: 0, complained: 0, suppressed: 0, unsubscribed7d: 0 });
  const M = window.__dle = {
    calls: [], refused: [], delay: 8, fail: null, messages: [],
    configured: { send: true, webhook: true, images: true, stagingGuard: false },
    audience: { all: 1234, reached: 400 }, tests: 0, nextId: 100, bytes: null, html: null,
    campaigns: [],
  };
  window.addEventListener('message', e => { M.messages.push(String(e.data)); });
  // worker.js campaignHash, simply: the content (subject, preheader, blocks), never the name, audience or ramp.
  const hash = c => { const s = JSON.stringify({ s: c.subject, p: c.preheader || '', b: c.blocks }); let h = 7; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return 'h' + h.toString(16); };
  const at = iso => iso;
  M.make = (o) => {
    const c = { id: o.id ?? M.nextId++, uid: 'u' + (o.id ?? M.nextId), name: 'Untitled', subject: 'Subject', preheader: '', audience: 'all', ramp: false,
      status: 'draft', pausedReason: null, scheduledFor: null, startedAt: null, finishedAt: null, stats: ZERO(), today: null,
      blocks: [{ type: 'headline', text: 'Big deals' }, { type: 'text', text: 'Come in this week.' }], createdAt: '2026-12-10T15:00:00.000Z', updatedAt: '2026-12-10T15:00:00.000Z', ...o };
    c.contentHash = hash(c);
    c.testHash = o.tested ? c.contentHash : null;
    delete c.tested;
    M.campaigns.push(c);
    return c;
  };
  (seed || []).forEach(M.make);
  const view = c => ({ id: c.id, name: c.name, subject: c.subject, preheader: c.preheader || '', blocks: JSON.parse(JSON.stringify(c.blocks)), audience: c.audience,
    ramp: !!c.ramp, status: c.status, pausedReason: c.pausedReason || null, contentHash: c.contentHash, tested: !!c.testHash && c.testHash === c.contentHash,
    scheduledFor: c.scheduledFor, startedAt: c.startedAt, finishedAt: c.finishedAt, createdAt: c.createdAt, updatedAt: c.updatedAt, stats: { ...c.stats } });
  const e = x => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // A stand-in for worker.js campaignEmail (the page shows whatever html the server sends; the real template, brandMail, is
  // pinned by test-marketing-campaigns.mjs): the blocks, then the reason line, unsubscribe and address.
  M.render = c => M.html || (`<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#14110a;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">`
    + (c.preheader ? `<div style="display:none">${e(c.preheader)}</div>` : '')
    + c.blocks.map(b => b.type === 'headline' ? `<p style="margin:0 0 16px;font-size:28px;font-weight:bold">${e(b.text)}</p>`
      : b.type === 'button' ? `<p style="margin:0 0 16px"><a href="${e(b.url)}" style="display:inline-block;padding:12px 20px;background:#166534;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:bold">${e(b.label)}</a></p>`
      : b.type === 'image' ? `<p style="margin:0 0 16px"><img src="${e(b.src)}" alt="${e(b.alt)}" style="display:block;max-width:100%;height:auto;border:0"></p>`
      : b.text.split(/\n+/).map(t => `<p style="margin:0 0 16px${b.type === 'small' ? ';font-size:13px;color:#4b4536' : ''}">${e(t)}</p>`).join('')).join('')
    + `<p style="margin:0 0 16px;font-size:13px;color:#4b4536">You're getting this because you joined Bargain Lane's deals emails in a store or on our website. <a href="https://bargainlane.com/unsubscribe/x" style="color:#4b4536">Unsubscribe</a></p></body></html>`);
  const bytesOf = c => M.bytes ?? new TextEncoder().encode(M.render(c)).length;
  // worker.js audienceNow: the count, the first day's share, the hours it keeps to (a ramp's own; M.window overrides) and
  // when its first emails go (from its scheduled time, or now; null once started; M.firstSendAt overrides).
  const audienceNow = c => { const count = M.audience[c.audience] || 0; return { count, firstDay: c.ramp ? Math.min(count, 150) : count,
    window: M.window !== undefined ? M.window : c.ramp ? { from: '09:00', to: '20:00' } : null,
    firstSendAt: c.startedAt ? null : M.firstSendAt || c.scheduledFor || new Date().toISOString() }; };
  // worker.js configured.missing: by name (the test may set it; else from the flags).
  const configured = () => ({ ...M.configured, missing: M.configured.missing || [...(M.configured.send ? [] : ['RESEND_MARKETING_API_KEY']),
    ...(M.configured.webhook ? [] : ['RESEND_WEBHOOK_SECRET']), ...(M.configured.images ? [] : ['MEDIA'])] });
  // worker.js campaignNeedsWarmup / CAMPAIGN_WARMUP_FIRST.
  const WARMUP = 'news.bargainlane.com is still new to inboxes: an email to everyone has to use the warm-up (daily caps) until a warm-up email has finished. Turn on the warm-up, or send only to people already reached.';
  // worker.js campaignWarmedUp: only a FINISHED warm-up to EVERYONE lifts it (M.warmedUp overrides: the server knows older ones).
  const warmedUp = () => (M.warmedUp !== undefined ? M.warmedUp : M.campaigns.some(c => c.status === 'sent' && c.ramp && c.audience === 'all'));
  const needsWarmup = (ramp, audience) => !ramp && audience === 'all' && !warmedUp();
  const only = (o, keys) => { const x = Object.keys(o).filter(k => !keys.includes(k)); return x.length ? `unknown field${x.length > 1 ? 's' : ''}: ${x.join(', ')}` : null; };
  const text = (v, max, multi) => {
    if (typeof v !== 'string') return null;
    const s = multi ? v.replace(/\r\n?/g, '\n').split('\n').map(x => x.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim() : v.replace(/\s+/g, ' ').trim();
    return s && s.length <= max ? s : null;
  };
  const url = v => { if (typeof v !== 'string' || v.length > 500 || /[\s"'<>\\]/.test(v)) return null; try { const u = new URL(v); return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password ? v : null; } catch (x) { return null; } };
  const BLOCK_KEYS = { headline: ['type', 'text'], text: ['type', 'text'], small: ['type', 'text'], button: ['type', 'label', 'url'], image: ['type', 'src', 'alt', 'width', 'height'] };
  // worker.js campaignBlocks: the same refusals, the same words.
  function blocksOf(v) {
    if (!Array.isArray(v) || !v.length || v.length > 40) return { error: 'blocks must be a list of 1 to 40 blocks' };
    const out = [];
    for (let i = 0; i < v.length; i++) {
      const x = v[i], a = `blocks[${i}]`;
      if (!x || typeof x !== 'object' || Array.isArray(x) || !BLOCK_KEYS[x.type]) return { error: `${a}: type must be headline, text, button, small or image` };
      const ex = only(x, BLOCK_KEYS[x.type]);
      if (ex) return { error: `${a}: ${ex}` };
      if (x.type === 'headline') { const t = text(x.text, 200); if (!t) return { error: `${a}: a headline is 1 to 200 characters of plain text` }; out.push({ type: 'headline', text: t }); }
      else if (x.type === 'text' || x.type === 'small') { const max = x.type === 'text' ? 4000 : 1000, t = text(x.text, max, true); if (!t) return { error: `${a}: ${x.type} is 1 to ${max} characters of plain text` }; out.push({ type: x.type, text: t }); }
      else if (x.type === 'button') { const l = text(x.label, 60), u = url(x.url); if (!l) return { error: `${a}: a button's label is 1 to 60 characters` }; if (!u) return { error: `${a}: a button's url must be an https:// address` }; out.push({ type: 'button', label: l, url: u }); }
      else {
        if (!IMG.test(x.src || '') && !(String(x.src).length <= 200 && BRAND_IMG.test(x.src || ''))) {
          return { error: `${a}: an image's src must be one uploaded here (https://api.retjghub.com/public/v1/email-img/…) or the website's email art (https://bargainlane.com/brand/email-…-v<n>.png)` };
        }
        const alt = text(x.alt, 200);
        if (!alt) return { error: `${a}: an image needs alt text, 1 to 200 characters (what it shows, for images-off readers)` };
        const dim = n => n === undefined || n === null || (Number.isInteger(n) && n >= 1 && n <= 10000);
        if (!dim(x.width) || !dim(x.height)) return { error: `${a}: width and height are whole numbers of pixels` };
        out.push({ type: 'image', src: x.src, alt, width: x.width ?? null, height: x.height ?? null });
      }
    }
    return { value: out };
  }
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const q = new URL(s), action = q.searchParams.get('action'), method = o.method || 'GET';
    let body = null;
    if (o.body instanceof FormData) {
      const f = o.body.get('image');
      body = { form: [...o.body.keys()], image: f && typeof f === 'object' ? { name: f.name, type: f.type, size: f.size } : f };
    } else { try { body = o.body ? JSON.parse(o.body) : null; } catch (x) {} }
    M.calls.push({ url: s, action, method, body, id: q.searchParams.get('id') });
    if (action === 'auth-me') return J(who);
    if (!/^marketing-campaign/.test(action)) return J({ ok: false, error: 'not in this harness' }, 404);
    await new Promise(r => setTimeout(r, M.delay));
    const f = M.fail && M.fail(action, body);
    if (f === 'network') throw new TypeError('Failed to fetch');
    if (f) return J(f.body, f.status);
    const refuse = (error, st = 400, extra = {}) => { M.refused.push(`${action}: ${error}`); return J({ error, ...extra }, st); };
    const reads = ['marketing-campaigns', 'marketing-campaign-get', 'marketing-campaign-stats'];
    if (method !== (reads.includes(action) ? 'GET' : 'POST')) return refuse('Method not allowed', 405);
    const now = new Date().toISOString();
    if (action === 'marketing-campaigns') {
      return J({ ok: true, configured: configured(), warmedUp: warmedUp(), campaigns: M.campaigns.slice().sort((a, b) => b.id - a.id).map(c => { const { blocks, preheader, ...r } = view(c); return r; }) });
    }
    if (reads.includes(action)) {
      const c = M.campaigns.find(x => x.id === Number(q.searchParams.get('id')));
      if (!c) return J({ error: 'No such campaign', code: 'NOT_FOUND' }, 404);
      const today = c.status === 'sending' || c.status === 'paused' ? c.today : null;
      if (action === 'marketing-campaign-stats') return J({ ok: true, id: c.id, status: c.status, pausedReason: c.pausedReason || null, startedAt: c.startedAt, finishedAt: c.finishedAt, stats: { ...c.stats }, today });
      const html = M.render(c);
      return J({ ok: true, configured: configured(), warmedUp: warmedUp(), campaign: view(c), today,
        preview: { subject: c.subject, html, text: 'plain', bytes: bytesOf(c), maxBytes: 90 * 1024 }, audienceNow: audienceNow(c) });
    }
    if (action === 'marketing-campaign-image') {
      if (!M.configured.images) return J({ error: "Image storage isn't configured", code: 'NOT_CONFIGURED' }, 503);
      const file = o.body instanceof FormData ? o.body.get('image') : null;
      if (!file || typeof file.arrayBuffer !== 'function') return refuse('No image: send it in the field "image"');
      const b = new Uint8Array(await file.arrayBuffer());
      if (b.length > 1024 * 1024) return J({ error: 'An image is at most 1 MB', code: 'TOO_LARGE' }, 413);
      const png = b.length > 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47, jpg = b.length > 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF;
      if (!png && !jpg) return J({ error: 'JPEG or PNG only (no WebP or HEIC: Outlook and older mail apps can\'t show them)', code: 'UNSUPPORTED_TYPE' }, 415);
      // worker.js, without the Images binding: a photo turned by its EXIF orientation (here: marked "ROT") is refused.
      if (jpg && new TextDecoder().decode(b).includes('ROT')) return J({ code: 'ROTATED', error: "This photo is turned by its camera data, which email can't use, so it would show sideways or upside down. Rotate it in a photo app and save it again, or upload it as a PNG." }, 415);
      // worker.js emailImageStrip: a JPEG whose structure doesn't parse (here: no frame header) is refused too.
      if (jpg && !b.some((x, i) => x === 0xFF && (b[i + 1] === 0xC0 || b[i + 1] === 0xC2))) return J({ error: "This JPEG can't be read. Save it again from a photo editor and upload that.", code: 'UNSUPPORTED_TYPE' }, 415);
      const w = png ? ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0 : null, h = png ? ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0 : null;
      const uuid = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0'.replace(/0$/, String(M.calls.length % 10));
      return J({ ok: true, url: `https://api.retjghub.com/public/v1/email-img/${uuid}.${png ? 'png' : 'jpg'}`, contentType: png ? 'image/png' : 'image/jpeg', bytes: b.length, width: w, height: h });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return refuse('Body must be a JSON object');
    if (action === 'marketing-campaign-save') {
      const ex = only(body, ['id', 'name', 'subject', 'preheader', 'blocks', 'audience', 'ramp']);
      if (ex) return refuse(ex);
      const name = text(body.name, 100), subject = text(body.subject, 150);
      if (!name) return refuse('name is 1 to 100 characters', 400, { field: 'name' });
      if (!subject) return refuse('subject is 1 to 150 characters', 400, { field: 'subject' });
      const pre = body.preheader === undefined || body.preheader === '' ? '' : text(body.preheader, 150);
      if (pre === null) return refuse('preheader is up to 150 characters', 400, { field: 'preheader' });
      if (body.audience !== 'all' && body.audience !== 'reached') return refuse('audience is "all" or "reached"', 400, { field: 'audience' });
      if (typeof body.ramp !== 'boolean') return refuse('ramp is true (the warm-up\'s daily caps) or false', 400, { field: 'ramp' });
      if (needsWarmup(body.ramp, body.audience)) return refuse(WARMUP, 409, { code: 'WARMUP_FIRST', field: 'ramp' });
      const bl = blocksOf(body.blocks);
      if (bl.error) return refuse(bl.error, 400, { field: 'blocks' });
      let c;
      if (body.id === undefined || body.id === null) c = M.make({ name, subject, preheader: pre, blocks: bl.value, audience: body.audience, ramp: body.ramp, createdAt: now, updatedAt: now });
      else {
        c = M.campaigns.find(x => x.id === body.id);
        if (!c) return J({ error: 'No such campaign', code: 'NOT_FOUND' }, 404);
        if (c.status !== 'draft') return J({ error: `Only a draft can be edited; this one is ${c.status}.`, code: 'NOT_DRAFT', status: c.status }, 409);
        Object.assign(c, { name, subject, preheader: pre, blocks: bl.value, audience: body.audience, ramp: body.ramp, updatedAt: now });
        c.contentHash = hash(c);   // test_sent_hash stays: a changed content_hash no longer matches it
      }
      return J({ ok: true, campaign: { ...view(c), stats: ZERO() }, bytes: bytesOf(c), maxBytes: 90 * 1024 });
    }
    const ex = only(body, action === 'marketing-campaign-send' ? ['id', 'contentHash', 'scheduledFor'] : ['id']);
    if (ex) return refuse(ex);
    const c = M.campaigns.find(x => x.id === body.id);
    if (!c) return J({ error: 'No such campaign', code: 'NOT_FOUND' }, 404);
    const conflict = want => J({ error: `This campaign is ${c.status}; that needs it ${want}.`, code: 'WRONG_STATUS', status: c.status }, 409);
    const notConfigured = () => J({ code: 'NOT_CONFIGURED', error: "Sending isn't set up yet: it needs RESEND_MARKETING_API_KEY (the marketing team's key), SIGNUP_FROM and TICKETS_SIGNING_KEY." }, 503);
    if (action === 'marketing-campaign-delete') { if (c.status !== 'draft') return conflict('a draft'); M.campaigns = M.campaigns.filter(x => x !== c); return J({ ok: true, deleted: c.id }); }
    if (action === 'marketing-campaign-test') {
      if (!M.configured.send) return notConfigured();
      if (c.status !== 'draft') return conflict('a draft');
      if (M.tests >= 5) return J({ error: 'At most 5 tests an hour. Try again later.', code: 'TEST_LIMIT' }, 429);
      M.tests++;
      c.testHash = c.contentHash;
      return J({ ok: true, tested: true, contentHash: c.contentHash });
    }
    if (action === 'marketing-campaign-send') {
      if (!M.configured.send) return notConfigured();
      if (c.status !== 'draft') return conflict('a draft');
      if (body.contentHash !== c.contentHash) return J({ error: 'This campaign changed since you opened it. Reload it.', code: 'STALE' }, 409);
      if (c.testHash !== c.contentHash) return J({ error: 'Send yourself a test of this exact content first.', code: 'NOT_TESTED' }, 409);
      if (needsWarmup(c.ramp, c.audience)) return refuse(WARMUP, 409, { code: 'WARMUP_FIRST' });
      let t = Date.now();
      if (body.scheduledFor !== undefined && body.scheduledFor !== null) {
        const v = typeof body.scheduledFor === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(body.scheduledFor) ? Date.parse(body.scheduledFor) : NaN;
        if (!Number.isFinite(v)) return refuse('scheduledFor is a UTC time, YYYY-MM-DDTHH:MM:SSZ', 400, { field: 'scheduledFor' });
        if (v > Date.now() + 60 * 864e5) return refuse('scheduledFor is at most 60 days ahead', 400, { field: 'scheduledFor' });
        t = Math.max(v, Date.now());
      }
      Object.assign(c, { status: 'scheduled', scheduledFor: new Date(t).toISOString(), updatedAt: now });
      return J({ ok: true, id: c.id, status: 'scheduled', scheduledFor: c.scheduledFor, audienceNow: audienceNow(c) });
    }
    if (action === 'marketing-campaign-pause') { if (c.status !== 'sending') return conflict('sending'); Object.assign(c, { status: 'paused', pausedReason: 'MANUAL' }); return J({ ok: true, id: c.id, status: 'paused' }); }
    if (action === 'marketing-campaign-resume') { if (c.status !== 'paused') return conflict('paused'); Object.assign(c, { status: 'sending', pausedReason: null }); return J({ ok: true, id: c.id, status: 'sending' }); }
    if (action === 'marketing-campaign-cancel') {
      if (c.status === 'scheduled') { Object.assign(c, { status: 'draft', scheduledFor: null }); return J({ ok: true, id: c.id, status: 'draft' }); }
      if (c.status !== 'sending' && c.status !== 'paused') return conflict('scheduled, sending or paused');
      c.stats.cancelled += c.stats.queued + c.stats.sending; c.stats.queued = 0; c.stats.sending = 0;
      Object.assign(c, { status: 'cancelled', finishedAt: now });
      return J({ ok: true, id: c.id, status: 'cancelled', stats: { ...c.stats } });
    }
    return J({ error: 'Unknown action' }, 404);
  };
}

// 🛑 The email preview is an <iframe sandbox=""> (srcdoc). Chrome runs a sandboxed frame in a process of its own, and
// Playwright's routes, page AND context, never see its requests: its images went to the live API (14 a run) while every
// check passed, the "nothing reached" one included. Kept in-process, the page's route stops them like any other.
const b = await chromium.launch({ executablePath: CHROME, args: ['--disable-features=IsolateSandboxedIframes'] });
const live = new Set();
// DLE_ONLY=<prefix> runs only the sections whose name starts with it (e.g. DLE_ONLY=7).
async function section(name, fn) {
  if (process.env.DLE_ONLY && !name.startsWith(process.env.DLE_ONLY)) return;
  try { await fn(); }
  catch (e) { if (process.env.DLE_DEBUG) console.log(e); check(false, `${name}: stopped — ${String((e && e.message) || e).split("\n")[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const BL = [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }];
const SU = { authenticated: true, email: 'owner@example.com', name: 'Sam Owner', role: 'superuser', stores: [], pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'admin@example.com', name: 'Ada Admin', role: 'admin', stores: [], pages: {}, businesses: BL };
const HOSTILE = `Deals <img src=x onerror="window.__xss=1"> "q" 'a'`;
const STATS = (o = {}) => ({ audience: 1234, queued: 900, sending: 0, sent: 334, skipped: 2, failed: 0, cancelled: 0, delivered: 300, bounced: 3, complained: 1, suppressed: 1, unsubscribed7d: 4, ...o });
// worker.js campaignToday for a warm-up: its own sends, every campaign's (sentAll, what counts against the cap), the window.
const TODAY = (o = {}) => ({ day: 2, cap: 500, sent: 200, sentAll: 260, window: { from: '09:00', to: '20:00' }, open: true, ...o });
const FULL = [{ type: 'headline', text: 'Fresh bins this week' }, { type: 'text', text: 'New pallets every Friday.\nEverything in the bins is one price.' },
  { type: 'button', label: 'Find your store', url: 'https://bargainlane.com/stores' }, { type: 'small', text: 'While supplies last.' }];
// One of every state, newest first in the list (ids descending).
const SEED = [
  { id: 1, name: 'Old test', subject: 'Testing', status: 'cancelled', startedAt: '2026-11-01T15:00:00.000Z', finishedAt: '2026-11-01T16:00:00.000Z', stats: STATS({ queued: 0, cancelled: 880, sent: 354 }) },
  { id: 2, name: 'Week 49', subject: 'This week at Bargain Lane', status: 'sent', startedAt: '2026-12-04T15:00:00.000Z', finishedAt: '2026-12-04T15:20:00.000Z', stats: STATS({ queued: 0, sent: 1232 }) },
  { id: 3, name: 'Bounced one', subject: 'Deals inside', status: 'paused', pausedReason: 'AUTO_BOUNCES', ramp: true, startedAt: '2026-12-12T15:00:00.000Z', stats: STATS(), today: TODAY({ sent: 120 }) },
  { id: 4, name: 'Holiday hours', subject: 'Our holiday hours', status: 'scheduled', scheduledFor: '2026-12-20T14:00:00.000Z' },
  { id: 5, name: 'Deals are back', subject: 'Bargain Lane deals are back', status: 'sending', ramp: true, startedAt: '2026-12-14T15:00:00.000Z', stats: STATS(), today: TODAY() },
  { id: 6, name: 'Week 51', subject: 'Week 51 deals', preheader: 'Bins, pallets and more', status: 'draft', ramp: true, blocks: FULL },
  { id: 7, name: HOSTILE, subject: HOSTILE, status: 'draft' },
];

const liveHitLists = [];   // one per context: what blockLiveApi stopped
async function open({ who = SU, theme = 'light', phone = false, seed = SEED, configured = null, clock = false, dsf = 2 } = {}) {
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: dsf, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  liveHitLists.push(await blockLiveApi(ctx));
  const page = await ctx.newPage();
  const errs = [], consoleErrs = [], dialogs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // An error for a resource this harness blocks (fonts, the CDN's scripts, the email's images: every host but the
  // page's own) is the harness, not the page; any other console error counts.
  page.on('console', m => {
    const from = (m.location() && m.location().url) || '';
    if (m.type() === 'error' && !(/^Failed to load resource/.test(m.text()) && (!from || !from.startsWith(ORIGIN)))) consoleErrs.push(`${m.text()} @ ${from}`);
  });
  page.on('dialog', d => { dialogs.push(d.type()); d.dismiss().catch(() => {}); });
  if (clock) await page.clock.install();
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(pageMocks, { who, theme, seed });
  if (configured) await page.addInitScript(c => { Object.assign(window.__dle.configured, c); }, configured);
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__dle.calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light') + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs, consoleErrs, dialogs };
}
// Website › Deals Emails, once its list has loaded.
async function openTool(page) {
  await page.evaluate(() => window.navigateToPage('deals-emails'));
  await page.waitForFunction(() => !document.getElementById('page-deals-emails').classList.contains('hidden'), null, { timeout: 5000 });
  await page.waitForFunction(() => window.__dle.calls.some(c => c.action === 'marketing-campaigns') && document.getElementById('dle-list')
    && !/Loading/.test(document.getElementById('dle-list-status').textContent), null, { timeout: 5000 });
}
const calls = (page, action) => page.evaluate(a => window.__dle.calls.filter(c => c.action === a), action);
const txt = async (page, sel) => ((await page.innerText(sel)) || '').trim().replace(/\s+/g, ' ');
const isDisabled = (page, sel) => page.$eval(sel, n => n.disabled || !!n.closest('fieldset:disabled'));
const UIC = 'body > div[role="dialog"][aria-modal="true"][style*="99999"]';
// Open one email from the list, and wait for its editor.
async function openId(page, id) {
  const n0 = (await calls(page, 'marketing-campaign-get')).length;
  await page.click(`#dle-list button[data-dle-act="open"][data-id="${id}"]`);
  await page.waitForFunction(([id, n0]) => window.__dle.calls.filter(c => c.action === 'marketing-campaign-get').length > n0
    && !document.getElementById('dle-work').hidden && document.querySelector(`#dle-list tr.dle-on[data-id="${id}"]`), [id, n0], { timeout: 5000 });
  await page.waitForTimeout(60);
}
const msg = page => txt(page, '#dle-msg');
const waitMsg = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.getElementById('dle-msg').textContent), re.source, { timeout: 5000 });
const type = async (page, sel, v) => { await page.fill(sel, v); };
const blockSel = (i, f) => `#dle-ed .dle-blk:nth-child(${i}) [data-dle-bf="${f}"]`;
const blockTypes = page => page.$$eval('#dle-ed .dle-blk', bs => bs.map(x => x.dataset.type));
// The last save's body.
const lastSave = async page => { const s = await calls(page, 'marketing-campaign-save'); return s.length ? s[s.length - 1].body : null; };
// A 1×1 PNG, a JPEG's first bytes, a WebP: made up here.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const WEBP = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8 ', 'binary');

// ── 1. Access ──────────────────────────────────────────────────────────
await section('1. access', async () => {
  const shown = sel => page.evaluate(q => { const x = document.querySelector(q); return !!x && !!x.getClientRects().length; }, sel);
  let { page, errs } = await open({ who: SU });
  check(await page.evaluate(() => { const n = document.getElementById('nav-deals-emails');
    return !!n && !n.classList.contains('hidden') && !!n.closest('#nav-website-sub') && n.textContent.trim() === 'Deals Emails'; }), "a superuser has Deals Emails in the sidebar's Website group");
  await page.evaluate(() => window.toggleWebsiteMenu(true));
  await page.click('#nav-deals-emails');
  await page.waitForFunction(() => document.querySelectorAll('#dle-list tbody tr').length > 0, null, { timeout: 5000 });
  eq(await page.$$eval('[id^="page-"]', ps => ps.filter(p => !p.classList.contains('hidden')).map(p => p.id)), ['page-deals-emails'], '…which opens its own page, and only that');
  check(await page.evaluate(() => document.getElementById('nav-deals-emails').classList.contains('active') && !document.getElementById('nav-website-sub').classList.contains('hidden')
    && !document.getElementById('sidebar').classList.contains('ad-mode')), "…with its item lit, Website open, and Bargain Lane's own sidebar (not Admin's)");
  eq((await calls(page, 'marketing-campaigns')).map(c => c.method), ['GET'], '…which reads the list once, by GET');
  eq(await page.$$eval('#dle-list tbody tr', rs => rs.map(r => Number(r.dataset.id))), [7, 6, 5, 4, 3, 2, 1], '…every email, newest first');
  // It left Admin: no row, no tool, and a tab that last had it open lands on Admin's first tool.
  await page.evaluate(() => { sessionStorage.setItem('retjg.adminTool', 'deals-emails'); window.navigateToPage('admin-settings'); });
  await page.waitForTimeout(300);
  eq(await page.evaluate(() => [...document.querySelectorAll('#page-admin-settings [data-tool="deals-emails"], #ad-side [data-ad-tool="deals-emails"], #page-admin-settings #dle-pane')].length), 0,
    '🔑 Admin has no Deals emails row or tool any more');
  check(await page.evaluate(() => !!document.querySelector('#ad-side .nav-item[data-ad-tool="contact-import"]')), '…(control: Contact import is still there)');
  eq(await page.$$eval('#page-admin-settings .ad-tool', ts => ts.filter(t => !t.hidden).map(t => t.dataset.tool)), ['users'], '…and a tab that last had it open there gets Users');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);

  ({ page, errs } = await open({ who: ADMIN }));
  check(await page.evaluate(() => document.getElementById('nav-deals-emails').classList.contains('hidden')), '🛑 an admin who is not a superuser has no Deals Emails item');
  check(await page.evaluate(() => !document.getElementById('nav-site-analytics').classList.contains('hidden')), '…(control: they do have Website › Analytics)');
  await page.evaluate(() => window.navigateToPage('deals-emails'));
  await page.waitForTimeout(300);
  check(!(await shown('#page-deals-emails')), '🛑 …opening it by hand is refused');
  check(!(await page.evaluate(() => window.__dle.calls.some(c => /^marketing-campaign/.test(c.action)))), '…and never asks the worker');

  ({ page } = await open({ who: SU, theme: 'dark', phone: true }));
  await page.click('#bn-menu');
  await page.waitForTimeout(300);
  check(await shown('#menu-list .menu-row[data-page="deals-emails"]'), "on a phone the superuser's Menu lists it");
  await page.click('#menu-list .menu-row[data-page="deals-emails"]');
  await page.waitForTimeout(300);
  check(await shown('#dle-pane'), '…and tapping it opens the page');
});

// ── 2. Compose ─────────────────────────────────────────────────────────
await section('2. compose', async () => {
  const { page, errs, dialogs } = await open({ who: SU });
  await openTool(page);
  // A typed name or subject is text wherever it lands.
  check(await page.evaluate(() => !document.querySelector('#dle-pane img[src="x"]') && window.__xss === undefined), "a hostile email name in the list is painted as text: no element, nothing ran");
  eq(await page.$eval('#dle-list tr[data-id="7"] .dle-open', n => n.textContent), HOSTILE, '…and reads exactly as typed');
  await openId(page, 7);
  eq(await page.$eval('#dle-ed [data-dle-f="name"]', n => n.value), HOSTILE, '…and fills the Name box exactly, quotes and all');
  check(await page.evaluate(() => !document.querySelector('#dle-pane img[src="x"]') && window.__xss === undefined), '…still nothing ran');
  eq(await page.$eval('#dle-ed-title', n => n.textContent), HOSTILE, "…and titles the editor as text");

  await page.click('#dle-new');
  await page.waitForFunction(() => !document.getElementById('dle-work').hidden && /New email/.test(document.getElementById('dle-ed-title').textContent), null, { timeout: 3000 });
  eq(await blockTypes(page), ['headline', 'text'], 'New email starts with a headline and a text block');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.dleF === 'name'), '…with the Name box focused');
  check(!(await isDisabled(page, '#dle-save')), '…Save is on');
  check(await isDisabled(page, '#dle-test') && await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-sched'), '…and Send test, Send now and Schedule are off');
  check(/Save it first/.test(await txt(page, '#dle-why')), `…saying why (${await txt(page, '#dle-why')})`);
  check(/shows once the draft is saved/.test(await txt(page, '#dle-pv-note')) && await page.$eval('#dle-pvf', n => n.hidden), '…and no preview until it is saved');

  // The page refuses what the worker would, with no call.
  await page.click('#dle-save');
  await page.waitForTimeout(100);
  check(!(await calls(page, 'marketing-campaign-save')).length, 'Save with nothing typed sends nothing');
  const m0 = await msg(page);
  check(/^Not saved\. Give it a name\. Write a subject\. Block 1 \(headline\) is empty: write it, or remove the block\. Block 2 \(text\) is empty/.test(m0), `…and says every reason in plain words (${m0})`);
  check(await page.$eval('#dle-msg', n => n.classList.contains('err')), '…as an error');
  eq(await page.$$eval('#dle-ed [aria-invalid="true"]', ns => ns.map(n => n.dataset.dleF || n.dataset.dleBf)), ['name', 'subject', 'text', 'text'], '…marking each box that is wrong');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.dleF === 'name'), '…and focusing the first');

  await type(page, '#dle-ed [data-dle-f="name"]', '  Week 52  ');
  await type(page, '#dle-ed [data-dle-f="subject"]', 'Week 52 deals');
  await type(page, '#dle-ed [data-dle-f="preheader"]', 'New pallets Friday');
  check(await page.$$eval('#dle-ed [aria-invalid="true"]', ns => ns.length) === 2, 'a box put right loses its mark as it is typed in');
  await type(page, blockSel(1, 'text'), 'Fresh bins');
  await type(page, blockSel(2, 'text'), 'Line one\r\n\r\n\r\n  line   two  ');
  await page.click('#dle-ed [data-dle-act="add"][data-t="button"]');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.dleBf === 'label'), '+ Button adds a block and focuses its label');
  await type(page, blockSel(3, 'label'), 'Find a store');
  await type(page, blockSel(3, 'url'), 'http://bargainlane.com');
  await page.click('#dle-ed [data-dle-act="add"][data-t="small"]');
  await type(page, blockSel(4, 'text'), 'While supplies last.');
  eq(await blockTypes(page), ['headline', 'text', 'button', 'small'], '…and + Small print another, at the end');
  // Reorder: small print up above the button, then the headline down below the text.
  const kSmall = await page.$eval('#dle-ed .dle-blk:nth-child(4)', n => n.dataset.k);
  await page.click(`#dle-ed [data-dle-act="up"][data-k="${kSmall}"]`);
  eq(await blockTypes(page), ['headline', 'text', 'small', 'button'], 'Up moves a block up one');
  check(await page.evaluate(k => document.activeElement && document.activeElement.dataset.dleAct === 'up' && document.activeElement.dataset.k === k, kSmall), '…and focus stays on its Up');
  check(await isDisabled(page, '#dle-ed .dle-blk:nth-child(1) [data-dle-act="up"]') && await isDisabled(page, '#dle-ed .dle-blk:nth-child(4) [data-dle-act="down"]'),
    "…the first block's Up and the last one's Down are off");
  const kHead = await page.$eval('#dle-ed .dle-blk:nth-child(1)', n => n.dataset.k);
  await page.click(`#dle-ed [data-dle-act="down"][data-k="${kHead}"]`);
  eq(await blockTypes(page), ['text', 'headline', 'small', 'button'], 'Down moves a block down one');
  await page.click(`#dle-ed [data-dle-act="up"][data-k="${kHead}"]`);
  eq(await blockTypes(page), ['headline', 'text', 'small', 'button'], '…and back');
  eq(await page.$eval(blockSel(2, 'text'), n => n.value), 'Line one\r\n\r\n\r\n  line   two  '.replace(/\r\n/g, '\n'), '…what was typed travels with its block');
  await page.click('#dle-ed [data-dle-act="add"][data-t="headline"]');
  const kExtra = await page.$eval('#dle-ed .dle-blk:nth-child(5)', n => n.dataset.k);
  await page.click(`#dle-ed [data-dle-act="remove"][data-k="${kExtra}"]`);
  eq(await blockTypes(page), ['headline', 'text', 'small', 'button'], 'Remove takes a block out');

  // An http:// link is refused here, in the worker's words, with no call.
  await page.click('#dle-save');
  await page.waitForTimeout(100);
  check(!(await calls(page, 'marketing-campaign-save')).length, 'an http:// link: Save sends nothing');
  check(/Block 4 \(button\) needs a link that starts with https:\/\//.test(await msg(page)), `…and says so (${await msg(page)})`);
  check(await page.$eval(blockSel(4, 'url'), n => n.getAttribute('aria-invalid') === 'true'), '…marking the link');
  await type(page, blockSel(4, 'url'), 'https://bargainlane.com/stores');
  await page.click('[data-dle-act="aud"][data-v="reached"]');
  await page.check('#dle-ed [data-dle-f="ramp"]');
  await page.click('#dle-save');
  await waitMsg(page, /^Saved\./);
  eq(await lastSave(page), { name: 'Week 52', subject: 'Week 52 deals', preheader: 'New pallets Friday', audience: 'reached', ramp: true,
    blocks: [{ type: 'headline', text: 'Fresh bins' }, { type: 'text', text: 'Line one\n\nline two' }, { type: 'small', text: 'While supplies last.' },
      { type: 'button', label: 'Find a store', url: 'https://bargainlane.com/stores' }] },
  '🔑 Save sends exactly the worker\'s fields, tidied as the worker tidies them, blocks in the order shown, no id for a new one');
  check(/Next: Send test to me/.test(await msg(page)), `…says what is next (${await msg(page)})`);
  const id = await page.evaluate(() => window.__dle.campaigns.find(c => c.name === 'Week 52').id);
  check(await page.$eval(`#dle-list tr[data-id="${id}"]`, n => n.classList.contains('dle-on') && /Week 52/.test(n.textContent) && /Not tested yet/.test(n.textContent)),
    '…the list shows it, marked open, Draft and not tested');
  eq(await page.$$eval('#dle-ed-badge .dle-badge', bs => bs.map(x => x.textContent)), ['Draft', 'Not tested'], "…and so does the editor's bar");
  const g = await calls(page, 'marketing-campaign-get');
  check(g.length && g[g.length - 1].id === String(id) && g[g.length - 1].method === 'GET', '…read back by GET marketing-campaign-get&id=');
  check(!(await page.$eval('#dle-pvf', n => n.hidden)), '…and its preview shows');
  // A second save of the same draft carries its id; a name-only change is not dirty for long.
  await type(page, '#dle-ed [data-dle-f="name"]', 'Week 52 (final)');
  check(!(await page.$eval('#dle-discard', n => n.hidden)), 'a change shows Discard changes');
  await page.click('#dle-save');
  await waitMsg(page, /^Saved\./);
  eq((await lastSave(page)).id, id, '…and a second Save carries the id');
  check(await page.$eval('#dle-save', n => n.disabled) && await page.$eval('#dle-discard', n => n.hidden), '…after which Save is off and Discard gone: nothing unsaved');
  eq(await page.evaluate(() => window.__dle.refused), [], 'the fake worker, which refuses what the real one does, refused nothing');
  check(dialogs.length === 0, `no native dialogs (${dialogs.join(', ')})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 3. Images ──────────────────────────────────────────────────────────
await section('3. images', async () => {
  const { page, errs } = await open({ who: SU });
  await openTool(page);
  await openId(page, 6);
  await page.click('#dle-ed [data-dle-act="add"][data-t="image"]');
  eq(await blockTypes(page), ['headline', 'text', 'button', 'small', 'image'], '+ Image adds an image block');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.dleAct === 'pick'), '…with Choose image focused');
  const kImg = await page.$eval('#dle-ed .dle-blk:nth-child(5)', n => n.dataset.k);
  const file = `#dle-ed input[type="file"][data-dle-file="${kImg}"]`;
  // Refused here: another type, or over 1 MB. No call.
  await page.setInputFiles(file, { name: 'flyer.webp', mimeType: 'image/webp', buffer: WEBP });
  await page.waitForTimeout(80);
  check(/Only JPEG or PNG images/.test(await msg(page)) && !(await calls(page, 'marketing-campaign-image')).length, `a WebP is refused before it is sent (${await msg(page)})`);
  await page.setInputFiles(file, { name: 'big.png', mimeType: 'image/png', buffer: Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]) });
  await page.waitForTimeout(80);
  check(/1\.0 MB, and the most is 1 MB/.test(await msg(page)) && !(await calls(page, 'marketing-campaign-image')).length, `…and so is one over 1 MB (${await msg(page)})`);
  // The server refuses a PNG that isn't one, in plain words.
  await page.setInputFiles(file, { name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('not an image at all, just text') });
  await waitMsg(page, /JPEG or PNG/);
  check(/Only JPEG or PNG images: Outlook and older mail apps can't show WebP or HEIC/.test(await msg(page)), `UNSUPPORTED_TYPE from the worker in plain words (${await msg(page)})`);
  check(!(await page.$(`#dle-ed .dle-blk[data-k="${kImg}"] img`)), '…and no image is set');
  // A JPEG the server can't read (its structure doesn't parse): 415 UNSUPPORTED_TYPE too, but said as what it is.
  await page.setInputFiles(file, { name: 'flyer.jpg', mimeType: 'image/jpeg', buffer: Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 16, 0x4A, 0x46, 0x49, 0x46, 0, 1, 0xFF, 0xD9]) });
  await waitMsg(page, /JPEG can't be read/);
  check(/^That JPEG can't be read: the file may be damaged, or saved in a way the server can't open\. Open it in a photo editor, save it again as a JPEG, and choose that\.$/.test(await msg(page)),
    `an unreadable JPEG in plain words (${await msg(page)})`);
  // A photo turned by its camera data (415 ROTATED): the server's own words, whole.
  await page.setInputFiles(file, { name: 'phone.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE1]), Buffer.from('ROT'), Buffer.from([0xFF, 0xC0, 0, 17, 0xFF, 0xD9])]) });
  await waitMsg(page, /camera data/);
  check(/^This photo is turned by its camera data, which email can't use, so it would show sideways or upside down\. Rotate it in a photo app and save it again, or upload it as a PNG\.$/.test(await msg(page)),
    `🔑 ROTATED: the server's words, whole (${await msg(page)})`);
  // A real PNG.
  await page.setInputFiles(file, { name: 'flyer.png', mimeType: 'image/png', buffer: PNG });
  await waitMsg(page, /Image uploaded/);
  const up = (await calls(page, 'marketing-campaign-image')).pop();
  eq([up.method, up.body.form, up.body.image && up.body.image.type, up.body.image && up.body.image.size], ['POST', ['image'], 'image/png', PNG.length],
    '🔑 an image goes up as multipart, in the one field "image"');
  check(/^https:\/\/api\.retjghub\.com\/\?action=marketing-campaign-image$/.test(up.url), `…to ?action=marketing-campaign-image alone (${up.url})`);
  const src = await page.$eval(`#dle-ed .dle-blk[data-k="${kImg}"] img.dle-thumb`, n => n.getAttribute('src'));
  check(/^https:\/\/api\.retjghub\.com\/public\/v1\/email-img\/[0-9a-f-]{36}\.png$/.test(src), `…and its thumbnail is the stored image (${src})`);
  check(/Now write its alt text/.test(await msg(page)) && await page.evaluate(k => document.activeElement && document.activeElement.dataset.dleBf === 'alt' && document.activeElement.dataset.k === k, kImg),
    '…then it asks for alt text and focuses the box');
  // Alt text is needed.
  const n0 = (await calls(page, 'marketing-campaign-save')).length;
  await page.click('#dle-save');
  await page.waitForTimeout(80);
  check((await calls(page, 'marketing-campaign-save')).length === n0, 'Save with no alt text sends nothing');
  check(/Block 5 \(image\) needs alt text: what it shows, for anyone whose mail app hides images/.test(await msg(page)), `…and says why (${await msg(page)})`);
  await type(page, `#dle-ed [data-dle-bf="alt"][data-k="${kImg}"]`, 'A bin of toys');
  await page.click('#dle-save');
  await waitMsg(page, /^Saved\./);
  eq((await lastSave(page)).blocks[4], { type: 'image', src, alt: 'A bin of toys', width: 1, height: 1 }, '…with it, the image block goes with its src, alt, width and height');
  check(await page.evaluate(() => { const f = document.getElementById('dle-pvf'); return /A bin of toys/.test(f.srcdoc); }), '…and the preview has it');
  // Image upload not set up on the server.
  const { page: p2 } = await open({ who: SU, configured: { images: false } });
  await openTool(p2);
  check(/Image upload isn't set up\. The worker is missing MEDIA \(the image storage\), so image blocks can't be added\./.test(await txt(p2, '#dle-setup')), `🔑 no MEDIA: named, and what it is for (${await txt(p2, '#dle-setup')})`);
  await openId(p2, 6);
  check(await isDisabled(p2, '#dle-ed [data-dle-act="add"][data-t="image"]') && !(await isDisabled(p2, '#dle-ed [data-dle-act="add"][data-t="text"]')), '…and + Image is off (+ Text is not)');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 4. The image-only warning ──────────────────────────────────────────
await section('4. image-only warning', async () => {
  const IMGB = { type: 'image', src: 'https://api.retjghub.com/public/v1/email-img/0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0.png', alt: 'Flyer', width: 600, height: 800 };
  const { page } = await open({ who: SU, seed: [{ id: 1, name: 'Flyer only', subject: 'Deals', blocks: [IMGB] }, { id: 2, name: 'Full', subject: 'Deals', blocks: FULL }] });
  await openTool(page);
  await openId(page, 1);
  const w = await txt(page, '#dle-warn');
  check(/^No headline and no text block\. An email that is only a picture is often filtered as spam, and says nothing to anyone whose mail app hides images\. Add a headline and a text block\.$/.test(w),
    `an image-only email is warned about (${w})`);
  await page.click('#dle-ed [data-dle-act="add"][data-t="headline"]');
  check(/^No text block\./.test(await txt(page, '#dle-warn')), `…with a headline added, it still asks for text (${await txt(page, '#dle-warn')})`);
  await page.click('#dle-ed [data-dle-act="add"][data-t="text"]');
  check((await txt(page, '#dle-warn')) === '', '…and with both, the warning goes');
  const k = await page.$eval('#dle-ed .dle-blk[data-type="headline"]', n => n.dataset.k);
  await page.click(`#dle-ed [data-dle-act="remove"][data-k="${k}"]`);
  check(/^No headline\./.test(await txt(page, '#dle-warn')), `…and comes back when the headline is removed (${await txt(page, '#dle-warn')})`);
  await page.click('#dle-ed [data-dle-act="discard"]');
  await page.click(`${UIC} button[data-act="ok"]`);
  await page.waitForTimeout(60);
  await openId(page, 2);
  check((await txt(page, '#dle-warn')) === '', '(control: an email with a headline and text has no warning)');
});

// ── 5. Send waits for a test of the current content ────────────────────
await section('5. send gating', async () => {
  const { page, dialogs } = await open({ who: SU });
  await openTool(page);
  await openId(page, 6);
  check(await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-sched'), '🔑 an untested draft: Send now and Schedule are off');
  check(/Send is off until a test of this exact version has gone out/.test(await txt(page, '#dle-why')), `…saying why (${await txt(page, '#dle-why')})`);
  check(!(await isDisabled(page, '#dle-test')), '…and Send test to me is on');
  await page.click('#dle-test');
  await waitMsg(page, /Test sent/);
  const t = (await calls(page, 'marketing-campaign-test')).pop();
  eq([t.method, t.body], ['POST', { id: 6 }], 'Send test to me POSTs { id } alone');
  check(/^Test sent to owner@example\.com, with \[TEST\] before the subject/.test(await msg(page)), `…and says where it went (${await msg(page)})`);
  check(!(await isDisabled(page, '#dle-send')) && !(await isDisabled(page, '#dle-sched')), '🔑 (control) after the test, Send now and Schedule are on');
  eq(await page.$$eval('#dle-ed-badge .dle-badge', bs => bs.map(x => x.textContent)), ['Draft', 'Tested'], '…and the bar says Tested');
  check(/Tested/.test(await txt(page, '#dle-list tr[data-id="6"]')), '…and so does the list');
  // An edit: off again, before any save.
  await type(page, '#dle-ed [data-dle-f="subject"]', 'Week 51 deals, updated');
  check(await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-test'), '🔑 an edit turns Send (and Send test) off at once');
  check(/unsaved changes/.test(await txt(page, '#dle-why')), `…saying to save and test (${await txt(page, '#dle-why')})`);
  eq(await page.$$eval('#dle-ed-badge .dle-badge', bs => bs.map(x => x.textContent)), ['Draft', 'Unsaved changes'], '…and the bar says so');
  check(/It shows the saved version/.test(await txt(page, '#dle-pv-note')), '…and the preview says it is of the saved version');
  // Typing it back the same: nothing unsaved, and Send on again.
  await type(page, '#dle-ed [data-dle-f="subject"]', 'Week 51 deals');
  check(!(await isDisabled(page, '#dle-send')), 'typing it back as it was: Send is on again');
  // Save a content change: the server's `tested` turns false, and Send waits for a new test.
  await type(page, '#dle-ed [data-dle-f="subject"]', 'Week 51 deals, updated');
  await page.click('#dle-save');
  await waitMsg(page, /^Saved\./);
  check(/The content changed, so Send waits for a new test/.test(await msg(page)), `🔑 a saved content change resets the test (${await msg(page)})`);
  check(await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-sched') && !(await isDisabled(page, '#dle-test')), '…Send and Schedule off, Send test on');
  await page.click('#dle-test');
  await waitMsg(page, /Test sent/);
  check(!(await isDisabled(page, '#dle-send')), '…a new test turns Send on');
  // A name-only change isn't content: the server keeps it tested, and the page follows the server.
  await type(page, '#dle-ed [data-dle-f="name"]', 'Week 51 renamed');
  await page.click('#dle-save');
  await waitMsg(page, /^Saved\./);
  check(!(await isDisabled(page, '#dle-send')), 'a saved name-only change keeps it tested (as the server says)');
  // Over the size limit: off, and said.
  await page.evaluate(() => { window.__dle.bytes = 95 * 1024; });
  await page.click('#dle-list tr[data-id="7"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="7"]'), null, { timeout: 3000 });
  await page.click('#dle-list tr[data-id="6"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="6"]') && /95 KB/.test(document.getElementById('dle-size').textContent), null, { timeout: 3000 });
  check(/^Size: 95 KB of the most 90 KB\. Too big to send/.test(await txt(page, '#dle-size')) && await page.$eval('#dle-size', n => n.classList.contains('err')), `🔑 over 90 KB the size line says too big (${await txt(page, '#dle-size')})`);
  check(await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-sched'), '…and Send is off, though it was tested');
  await page.evaluate(() => { window.__dle.bytes = null; });
  await page.click('#dle-list tr[data-id="7"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="7"]'), null, { timeout: 3000 });
  await page.click('#dle-list tr[data-id="6"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="6"]') && /^Size: [\d.]+ KB of the most 90 KB\.$/.test(document.getElementById('dle-size').textContent), null, { timeout: 3000 });
  check(!(await isDisabled(page, '#dle-send')), '(control: under it, Send is on)');
  check(dialogs.length === 0, `no native dialogs (${dialogs.join(', ')})`);
});

// ── 6. The confirm ─────────────────────────────────────────────────────
// Tomorrow at 9:00 Eastern, as the datetime-local box and as the UTC instant it means.
const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 864e5));
const nineEt = (() => { for (const h of [13, 14]) { const t = Date.parse(`${etDay}T${String(h).padStart(2, '0')}:00:00Z`);
  if (Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t))) === 9) return new Date(t).toISOString(); } })();
await section('6. the confirm', async () => {
  const { page, dialogs } = await open({ who: SU, seed: SEED.map(c => (c.id === 6 ? { ...c, tested: true } : c)) });
  await openTool(page);
  await openId(page, 6);
  check(!(await isDisabled(page, '#dle-send')), '(a tested draft, warm-up on: Send is on)');
  const g0 = (await calls(page, 'marketing-campaign-get')).length;
  await page.click('#dle-send');
  await page.waitForSelector(UIC, { timeout: 3000 });
  check((await calls(page, 'marketing-campaign-get')).length === g0 + 1, 'Send now reads the email again first (who gets it now, and whether it is what was tested)');
  const c1 = await txt(page, UIC);
  check(/Send this email now\?/.test(c1), `🔑 it asks in the Hub's own dialog (${c1.slice(0, 40)})`);
  check(/“Week 51 deals” goes to 1,234 people: everyone on the list who can be mailed\./.test(c1), `🔑 …stating how many people get it (${c1})`);
  check(/Warm-up: at most 150 of them go on its first day of sending, the most recently engaged first, and more each day until everyone has it\. The day's cap counts every deals email sent that day\./.test(c1),
    "🔑 …and how many go on its first day under the warm-up, the cap shared");
  check(/Its first emails go within a minute\. It sends only between 9:00 AM and 8:00 PM Eastern each day\./.test(c1) && /Send to 1,234 people/.test(c1),
    `🔑 …when the first go and between which hours (audienceNow.window), and a button naming the count`);
  await page.click(`${UIC} button[data-act="cancel"]`);
  await page.waitForTimeout(100);
  check(!(await calls(page, 'marketing-campaign-send')).length, 'Cancel in the question sends nothing');
  // Outside its hours now: the server's firstSendAt is later, and the question says when.
  await page.evaluate(t => { window.__dle.firstSendAt = t; }, nineEt);
  await page.click('#dle-send');
  await page.waitForSelector(UIC, { timeout: 3000 });
  const c1b = await txt(page, UIC);
  check(/Its first emails go .* 9:00 AM Eastern, when its sending hours open\. It sends only between 9:00 AM and 8:00 PM Eastern each day\./.test(c1b), `🔑 a first send later than now is named (audienceNow.firstSendAt) (${c1b})`);
  await page.click(`${UIC} button[data-act="cancel"]`);
  await page.waitForTimeout(100);
  await page.evaluate(() => { delete window.__dle.firstSendAt; });
  check(/^Nothing was sent\.$/.test(await msg(page)) && !(await isDisabled(page, '#dle-send')), '…says so, and Send is on again');
  // Schedule: the time read as Eastern.
  await page.click('#dle-sched');
  await page.waitForTimeout(80);
  check(/Pick the day and the time/.test(await msg(page)) && !(await page.$(UIC)), 'Schedule with no time asks for one, and asks nothing else');
  await page.fill('#dle-when', `${etDay}T09:00`);
  await page.click('#dle-sched');
  await page.waitForSelector(UIC, { timeout: 3000 });
  const c2 = await txt(page, UIC);
  check(/Schedule this email\?/.test(c2) && /It starts .* 9:00 AM Eastern\. Its daily sending hours are set from that start, so its first emails go then or when those hours next open: once it's scheduled, this page says exactly when\. That is the count now: who gets it is decided when it starts\./.test(c2),
    `Schedule asks too, naming the time in Eastern, and that its hours follow from it (${c2})`);
  check(/at most 150 of them go on its first day of sending/.test(c2), '…and the first day\'s warm-up share');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /^Scheduled for/);
  eq((await calls(page, 'marketing-campaign-send')).pop().body, { id: 6, contentHash: await page.evaluate(() => window.__dle.campaigns.find(c => c.id === 6).contentHash), scheduledFor: nineEt },
    `🔑 Schedule sends { id, contentHash, scheduledFor }: 9:00 Eastern as UTC (${nineEt})`);
  check(/Scheduled for .* 9:00 AM Eastern\./.test(await msg(page)), `…and says when (${await msg(page)})`);
  check(/Scheduled for .* 9:00 AM Eastern\. It sends only between 9:00 AM and 8:00 PM Eastern each day\. Who gets it is decided when it starts\./.test(await txt(page, '#dle-live')) && !!(await page.$('#dle-cancel')),
    `🔑 …the editor becomes its scheduled view, with its hours from the server, and Unschedule (${await txt(page, '#dle-live')})`);
  // The server's first send later than the scheduled time (outside its hours): said.
  const later = new Date(Date.parse(nineEt) + 864e5).toISOString();
  await page.evaluate(t => { window.__dle.firstSendAt = t; }, later);
  await page.click('#dle-list tr[data-id="7"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="7"]'), null, { timeout: 3000 });
  await openId(page, 6);
  check(/Its first emails go .* 9:00 AM Eastern, when its sending hours open\./.test(await txt(page, '#dle-live')), `…and a first send after it, when its hours open (${await txt(page, '#dle-live')})`);
  await page.evaluate(() => { delete window.__dle.firstSendAt; });
  check(/Scheduled/.test(await txt(page, '#dle-list tr[data-id="6"]')), '…and the list says Scheduled');
  // Unschedule (back to a draft, test kept), then Send now: { id, contentHash } exactly.
  await page.click('#dle-cancel');
  await page.waitForSelector(UIC, { timeout: 3000 });
  check(/goes back to a draft and nothing is sent/.test(await txt(page, UIC)), 'Unschedule asks first, saying it goes back to a draft');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /Unscheduled/);
  eq((await calls(page, 'marketing-campaign-cancel')).pop().body, { id: 6 }, '…POSTs { id }');
  check(!(await isDisabled(page, '#dle-send')), '…and it is a tested draft again');
  // A campaign without warm-up, to only part of the list, on staging with no webhook yet.
  await page.evaluate(() => { const c = window.__dle.campaigns.find(x => x.id === 6); c.ramp = false; c.audience = 'reached'; Object.assign(window.__dle.configured, { stagingGuard: true, webhook: false }); });
  await page.click('#dle-send');
  await page.waitForSelector(UIC, { timeout: 3000 });
  const c3 = await txt(page, UIC);
  check(/goes to 400 people: only people an earlier deals email reached \(on staging, only the test inboxes\)\./.test(c3), `the confirm names the audience, and staging (${c3})`);
  check(/No warm-up: it goes to all of them as fast as it can\./.test(c3), '…says when there is no warm-up');
  check(/Its first emails go within a minute\.\n*\s*No warm-up/.test(c3) && !/It sends only between/.test(c3), '…with no hours to keep (no window)');
  check(/Bounces and complaints aren't recorded yet \(the worker is missing RESEND_WEBHOOK_SECRET, the bounce and complaint webhook's secret\)/.test(c3), '…and warns when the webhook is missing, by name');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /^Sending/);
  eq((await calls(page, 'marketing-campaign-send')).pop().body, { id: 6, contentHash: await page.evaluate(() => window.__dle.campaigns.find(c => c.id === 6).contentHash) },
    '🔑 Send now sends { id, contentHash } and no time');
  check(dialogs.length === 0, `no native confirm() or alert() (${dialogs.join(', ')})`);
  eq(await page.evaluate(() => window.__dle.refused), [], 'the fake worker refused nothing');
});

// ── 7. Refusals in plain words ─────────────────────────────────────────
await section('7. refusals', async () => {
  // No code, no JSON, no "undefined" (the secrets' names are words the person needs, so they stay).
  const plain = m => !/\{|undefined|\[object|\b(NOT_[A-Z_]+|WRONG_STATUS|TEST_LIMIT|STALE|EMAIL_FAILED|SESSION_ONLY)\b/.test(m);
  // NOT_MIGRATED on the list.
  let { page } = await open({ who: SU });
  await page.evaluate(() => { window.__dle.fail = a => (a === 'marketing-campaigns' ? { status: 503, body: { error: "Deals emails aren't set up on the server yet: migration-114 has not run.", code: 'NOT_MIGRATED' } } : null); });
  await page.evaluate(() => window.navigateToPage('deals-emails'));
  await page.waitForFunction(() => /migration/.test(document.getElementById('dle-list-status').textContent), null, { timeout: 4000 });
  const nm = await txt(page, '#dle-list-status');
  check(/^Deals emails aren't set up on the server yet: its database step \(migration-114\) hasn't been run, so nothing can be saved or sent\.$/.test(nm), `NOT_MIGRATED: ${nm}`);
  check(await isDisabled(page, '#dle-new'), '…New email is off');
  await page.evaluate(() => { window.__dle.fail = null; });
  await page.click('#dle-list [data-dle-act="refresh"]');
  await page.waitForFunction(() => document.querySelectorAll('#dle-list tbody tr').length, null, { timeout: 3000 });
  check(!(await isDisabled(page, '#dle-new')), '…and Try again loads it once the server is ready');

  // NOT_CONFIGURED: from `configured`, at the top, and Send test and Send off.
  ({ page } = await open({ who: SU, configured: { send: false, webhook: false, stagingGuard: true, missing: ['SIGNUP_FROM', 'TICKETS_SIGNING_KEY', 'RESEND_WEBHOOK_SECRET'] }, seed: SEED.map(c => (c.id === 6 ? { ...c, tested: true } : c)) }));
  await openTool(page);
  const setup = await txt(page, '#dle-setup');
  check(/Sending isn't set up yet\. The worker is missing SIGNUP_FROM \(the From address the emails go out from\) and TICKETS_SIGNING_KEY \(the key that signs each email's unsubscribe link\)\. Drafts can be written/.test(setup)
    && !/RESEND_MARKETING_API_KEY/.test(setup), `🔑 NOT_CONFIGURED names exactly the missing ones (configured.missing), with what each is for (${setup})`);
  check(/Bounces and complaints aren't recorded yet\. The worker is missing RESEND_WEBHOOK_SECRET \(the bounce and complaint webhook's secret\)/.test(setup), '…and the webhook\'s');
  check(/Staging\. Only @resend\.dev addresses and the test allowlist get these emails/.test(setup), '…and says when it is staging');
  await openId(page, 6);
  check(await isDisabled(page, '#dle-test') && await isDisabled(page, '#dle-send'), '…Send test and Send are off, even for a tested draft');
  check(/sending isn't set up on the server yet/.test(await txt(page, '#dle-why')), `…saying why (${await txt(page, '#dle-why')})`);
  check(!(await isDisabled(page, '#dle-ed [data-dle-act="add"][data-t="text"]')), '…while the draft can still be written');

  // Each refusal of Send test / Send, as the worker answers it.
  ({ page } = await open({ who: SU, configured: { missing: ['TICKETS_SIGNING_KEY'] }, seed: SEED.map(c => (c.id === 6 ? { ...c, tested: true } : c)) }));
  await openTool(page);
  await openId(page, 6);
  const cases = [
    ['marketing-campaign-test', { status: 503, body: { code: 'NOT_CONFIGURED', error: "Sending isn't set up yet." } }, /^Sending isn't set up on the server yet: the worker is missing TICKETS_SIGNING_KEY \(the key that signs each email's unsubscribe link\)\.$/],
    ['marketing-campaign-test', { status: 429, body: { error: 'At most 5 tests an hour. Try again later.', code: 'TEST_LIMIT' } }, /^That's the most tests in an hour \(5\)\. Try again later\.$/],
    ['marketing-campaign-test', { status: 502, body: { error: "Resend didn't take the test (500)", code: 'EMAIL_FAILED' } }, /^Resend didn't take the test \(500\)\. Nothing was marked tested/],
    ['marketing-campaign-test', { status: 403, body: { error: 'Forbidden', code: 'SESSION_ONLY' } }, /^You aren't signed in to the Hub/],
    ['marketing-campaign-test', 'network', /^No answer from the Hub's server/],
    ['marketing-campaign-send', { status: 409, body: { error: 'Send yourself a test of this exact content first.', code: 'NOT_TESTED' } }, /^Send yourself a test of this exact version first: Send stays off until one has gone out\.$/],
    ['marketing-campaign-send', { status: 409, body: { error: 'This campaign changed since you opened it. Reload it.', code: 'STALE' } }, /^This email changed since you opened it .* It has been reloaded/],
    ['marketing-campaign-send', { status: 409, body: { error: 'This campaign is sent; that needs it a draft.', code: 'WRONG_STATUS', status: 'sent' } }, /^This email is sent now, so that can't be done\. It has been reloaded\.$/],
  ];
  for (const [action, f, re] of cases) {
    await page.evaluate(([a, f]) => { window.__dle.fail = (x) => (x === a ? f : null); }, [action, f]);
    const before = (await calls(page, 'marketing-campaign-get')).length;
    if (action === 'marketing-campaign-test') await page.click('#dle-test');
    else { await page.click('#dle-send'); await page.waitForSelector(UIC, { timeout: 3000 }); await page.click(`${UIC} button[data-act="ok"]`); }
    await page.waitForFunction(() => document.getElementById('dle-msg').classList.contains('err') && !document.getElementById('dle-ed').disabled, null, { timeout: 5000 });
    await page.waitForTimeout(80);
    const m = await msg(page);
    const code = f === 'network' ? 'network' : f.body.code;
    check(re.test(m) && plain(m), `${code} in plain words: ${m}`);
    if (['NOT_TESTED', 'STALE', 'WRONG_STATUS'].includes(code)) check((await calls(page, 'marketing-campaign-get')).length > before + (action === 'marketing-campaign-send' ? 1 : 0), `…${code} reloads the email`);
    await page.evaluate(() => { window.__dle.fail = null; const c = window.__dle.campaigns.find(x => x.id === 6); Object.assign(c, { status: 'draft', testHash: c.contentHash }); });
    await page.click('#dle-list tr[data-id="7"] .dle-open');
    await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="7"]'), null, { timeout: 3000 });
    await page.click('#dle-list tr[data-id="6"] .dle-open');
    await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="6"]') && !document.getElementById('dle-send').disabled, null, { timeout: 3000 });
  }
  // Content changed under the page (another tab saved it): caught before the question, nothing asked, nothing sent.
  await page.evaluate(() => { const c = window.__dle.campaigns.find(x => x.id === 6); c.subject = 'Changed elsewhere'; c.contentHash = 'hOTHER'; });
  const s0 = (await calls(page, 'marketing-campaign-send')).length;
  await page.click('#dle-send');
  await waitMsg(page, /Nothing was sent/);
  check(!(await page.$(UIC)) && (await calls(page, 'marketing-campaign-send')).length === s0, '🔑 content that changed since it was opened is caught before the question: nothing asked, nothing sent');
  check(/^Nothing was sent\. This email changed since you opened it/.test(await msg(page)), `…in plain words (${await msg(page)})`);
  eq(await page.$eval('#dle-ed [data-dle-f="subject"]', n => n.value), 'Changed elsewhere', '…and the editor shows the content as it is now');
  check(await isDisabled(page, '#dle-send'), '…which was not tested, so Send is off');
  // NOT_DRAFT on a save.
  await page.evaluate(() => { window.__dle.fail = a => (a === 'marketing-campaign-save' ? { status: 409, body: { error: 'Only a draft can be edited; this one is sending.', code: 'NOT_DRAFT', status: 'sending' } } : null); });
  await type(page, '#dle-ed [data-dle-f="name"]', 'x');
  await page.click('#dle-save');
  await waitMsg(page, /Only a draft/);
  check(/^Not saved\. Only a draft can be changed, and this one is sending now\. It has been reloaded\.$/.test(await msg(page)), `NOT_DRAFT: ${await msg(page)}`);
  await page.evaluate(() => { window.__dle.fail = null; });

  // Every paused reason, on its page and in the list.
  const REASONS = [['MANUAL', /^Paused\. Someone paused it\./, 'by hand'], ['AUTO_BOUNCES', /too many hard bounces \(at least 10, and over 2%/, 'itself: bounces'],
    ['AUTO_COMPLAINTS', /too many spam complaints \(at least 3, and over 0\.05%/, 'itself: complaints'], ['QUOTA', /Resend's sending quota is used up\. Raise the quota or wait for it to reset/, 'Resend quota'],
    ['RESEND_REFUSED', /Resend refused to send it\. Check the marketing key and the domain/, 'Resend refused'], ['SEND_ERRORS', /Resend refused every email of one batch, even sent one at a time/, 'send errors']];
  for (const [r, re, short] of REASONS) {
    await page.evaluate(r => { window.__dle.campaigns.find(x => x.id === 3).pausedReason = r; }, r);
    await page.click('#dle-list-panel .ad-bar [data-dle-act="refresh"]');
    await page.waitForFunction(s => document.querySelector('#dle-list tr[data-id="3"]') && document.querySelector('#dle-list tr[data-id="3"]').textContent.includes(s), short, { timeout: 3000 });
    await page.click('#dle-list tr[data-id="7"] .dle-open');
    await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="7"]'), null, { timeout: 3000 });
    await openId(page, 3);
    const w = await txt(page, '#dle-live .ad-warnbox');
    check(re.test(w) && plain(w), `paused ${r}: ${w}`);
    check((await txt(page, '#dle-list tr[data-id="3"] td:nth-child(2)')) === `Paused ${short}`, `…and the list's short form: "${short}"`);
  }
});

// ── 8. Pause, Resume, Cancel ───────────────────────────────────────────
await section('8. pause, resume, cancel', async () => {
  const { page, dialogs } = await open({ who: SU });
  await openTool(page);
  await openId(page, 5);
  check(!!(await page.$('#dle-pause')) && !!(await page.$('#dle-cancel')) && !(await page.$('#dle-resume')) && !(await page.$('#dle-save')), 'a sending email: Pause and Cancel, nothing to edit');
  await page.click('#dle-pause');
  await waitMsg(page, /^Paused\./);
  eq((await calls(page, 'marketing-campaign-pause')).pop().body, { id: 5 }, 'Pause POSTs { id }, with no question (Resume undoes it)');
  check(!!(await page.$('#dle-resume')) && !(await page.$('#dle-pause')) && /Someone paused it/.test(await txt(page, '#dle-live')), '…and the email shows paused, with Resume');
  await page.click('#dle-resume');
  await page.waitForSelector(UIC, { timeout: 3000 });
  check(/Resume “Deals are back”\? The rest \(900 people\) goes out from the next minute\./.test(await txt(page, UIC)), `Resume asks first, with how many are left (${await txt(page, UIC)})`);
  await page.click(`${UIC} button[data-act="cancel"]`);
  await page.waitForTimeout(80);
  check(!(await calls(page, 'marketing-campaign-resume')).length, '…and Cancel there resumes nothing');
  await page.click('#dle-resume');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /^Resumed/);
  eq((await calls(page, 'marketing-campaign-resume')).pop().body, { id: 5 }, '…OK POSTs { id }');
  await page.click('#dle-cancel');
  await page.waitForSelector(UIC, { timeout: 3000 });
  const c = await txt(page, UIC);
  check(/Nothing more of “Deals are back” goes out: the 900 people still waiting won't get it\. The 334 people it already went to keep it\. There's no undo\./.test(c), `Cancel asks, saying what stops and that there is no undo (${c})`);
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /^Cancelled/);
  eq((await calls(page, 'marketing-campaign-cancel')).pop().body, { id: 5 }, '…and POSTs { id }');
  check(!(await page.$('#dle-pause')) && !(await page.$('#dle-cancel')) && /Cancelled/.test(await txt(page, '#dle-live')), '…after which nothing more can be done to it');
  // WRONG_STATUS when the page is behind (it finished meanwhile).
  await openId(page, 3);
  await page.evaluate(() => { window.__dle.campaigns.find(x => x.id === 3).status = 'sent'; });
  await page.click('#dle-resume');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /now, so that can't be done/);
  check(/^This email is sent now, so that can't be done\. It has been reloaded\.$/.test(await msg(page)) && !(await page.$('#dle-resume')), `WRONG_STATUS reloads it (${await msg(page)})`);
  // Delete a draft: asks, then gone.
  await openId(page, 7);
  await page.click('#dle-delete');
  await page.waitForSelector(UIC, { timeout: 3000 });
  check(/There's no undo/.test(await txt(page, UIC)), 'Delete draft asks first, saying there is no undo');
  await page.click(`${UIC} button[data-act="ok"]`);
  await page.waitForFunction(() => /Deleted the draft/.test(document.getElementById('dle-list-status').textContent), null, { timeout: 3000 });
  check(!(await page.$('#dle-list tr[data-id="7"]')) && await page.$eval('#dle-work', n => n.hidden), '…then it is gone from the list and the editor closes');
  check(dialogs.length === 0, `no native dialogs (${dialogs.join(', ')})`);
});

// ── 9. Stats while it sends ────────────────────────────────────────────
await section('9. stats polling', async () => {
  const { page } = await open({ who: SU, clock: true });
  await openTool(page);
  await openId(page, 5);
  const tile = k => page.$eval(`#dle-live .dle-tile[data-c="${k}"] .dle-tile-v`, n => n.textContent);
  eq([await tile('sent'), await tile('left'), await tile('delivered')], ['334', '900', '300'], 'a sending email shows its counts as tiles');
  check(/Warm-up day 3: today 260 of 500 \(all campaigns\), sending between 9:00 AM and 8:00 PM Eastern\.$/.test(await txt(page, '#dle-live .dle-note')),
    `🔑 …and today's warm-up: every campaign's sends against the cap, and the hours (${await txt(page, '#dle-live .dle-note')})`);
  const n0 = (await calls(page, 'marketing-campaign-stats')).length;
  await page.evaluate(() => { const c = window.__dle.campaigns.find(x => x.id === 5); c.stats.sent = 534; c.stats.queued = 700; c.today.sent = 400; c.today.sentAll = 460; });
  await page.clock.fastForward(14000);
  await page.waitForTimeout(150);
  check((await calls(page, 'marketing-campaign-stats')).length === n0, 'nothing is read before 15 seconds');
  await page.clock.fastForward(2000);
  await page.waitForFunction(n0 => window.__dle.calls.filter(c => c.action === 'marketing-campaign-stats').length > n0, n0, { timeout: 3000 });
  await page.waitForTimeout(100);
  const st = (await calls(page, 'marketing-campaign-stats')).pop();
  eq([st.method, st.id], ['GET', '5'], '🔑 after 15 seconds it reads marketing-campaign-stats&id= by GET');
  eq([await tile('sent'), await tile('left')], ['534', '700'], '…and the tiles follow');
  check(/today 460 of 500 \(all campaigns\)/.test(await txt(page, '#dle-live')), '…and today\'s share');
  eq(await page.$eval('#dle-list tr[data-id="5"] td[data-c="sent"]', n => n.textContent), '534', '…and the list row');
  // Outside the window, the cap reached, and a campaign without the warm-up.
  const pollOnce = async () => { const n = (await calls(page, 'marketing-campaign-stats')).length; await page.clock.fastForward(16000);
    await page.waitForFunction(n => window.__dle.calls.filter(c => c.action === 'marketing-campaign-stats').length > n, n, { timeout: 3000 }); await page.waitForTimeout(100); };
  const etHm = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()).replace(/^24/, '00');
  await page.evaluate(() => { window.__dle.campaigns.find(x => x.id === 5).today.open = false; });
  await pollOnce();
  const when = etHm < '09:00' ? 'today' : 'tomorrow';
  check(new RegExp(`Outside those hours now: the next sends ${when} at 9:00 AM\\.$`).test(await txt(page, '#dle-live .dle-note')), `🔑 outside the hours it says when the next go (${await txt(page, '#dle-live .dle-note')})`);
  await page.evaluate(() => { Object.assign(window.__dle.campaigns.find(x => x.id === 5).today, { open: true, sentAll: 500 }); });
  await pollOnce();
  check(/today 500 of 500 \(all campaigns\).* Today's cap is reached: the next sends tomorrow at 9:00 AM\.$/.test(await txt(page, '#dle-live .dle-note')), `…and with the cap reached, tomorrow (${await txt(page, '#dle-live .dle-note')})`);
  await page.evaluate(() => { const c = window.__dle.campaigns.find(x => x.id === 5); c.ramp = false; c.today = { day: null, cap: null, sent: 50, sentAll: null, window: null, open: null }; });
  await pollOnce();
  check(/The counts refresh every 15 seconds\. Today: 50 sent\.$/.test(await txt(page, '#dle-live .dle-note')), `…and one without the warm-up says only its own sends today (${await txt(page, '#dle-live .dle-note')})`);
  await page.evaluate(() => { const c = window.__dle.campaigns.find(x => x.id === 5); c.ramp = true; c.today = { day: 2, cap: 500, sent: 400, sentAll: 460, window: { from: '09:00', to: '20:00' }, open: true }; });
  // A change of status: the email's view follows.
  await page.evaluate(() => { Object.assign(window.__dle.campaigns.find(x => x.id === 5), { status: 'paused', pausedReason: 'AUTO_COMPLAINTS' }); });
  await page.clock.fastForward(16000);
  await page.waitForFunction(() => document.getElementById('dle-resume'), null, { timeout: 3000 });
  check(/too many spam complaints/.test(await txt(page, '#dle-live')), '🔑 when it pauses itself, the next refresh shows why, with Resume');
  const n1 = (await calls(page, 'marketing-campaign-stats')).length;
  await page.clock.fastForward(16000);
  await page.waitForTimeout(150);
  // A paused email has nothing coming: but #4 is scheduled, so the list is read instead.
  check((await calls(page, 'marketing-campaign-stats')).length === n1, "…and a paused one's counts aren't read again");
  // Leaving the page stops it.
  await openId(page, 4);
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  const s0 = (await calls(page, 'marketing-campaign-stats')).length;
  await page.clock.fastForward(31000);
  await page.waitForTimeout(150);
  check((await calls(page, 'marketing-campaign-stats')).length === s0, '🔑 on another page, nothing more is read');
  await page.evaluate(() => window.navigateToPage('deals-emails'));
  await page.waitForTimeout(150);
  await page.clock.fastForward(16000);
  await page.waitForFunction(s0 => window.__dle.calls.filter(c => c.action === 'marketing-campaign-stats').length > s0, s0, { timeout: 3000 });
  check(true, '(control: back on the page, the scheduled one open, it reads again)');
});

// ── 10. The preview ────────────────────────────────────────────────────
await section('10. preview', async () => {
  // deviceScaleFactor 1: at 2, Playwright's emulation lays a sandboxed srcdoc frame (out of process) out at HALF its width,
  // with or without this page (measured 2026-12-16: 248 inside a 496px frame; a frame without sandbox measures 496).
  const { page, errs } = await open({ who: SU, dsf: 1 });
  // The server's html, with a script in it, an onerror and a link: none may run or reach the page.
  await page.evaluate(() => {
    window.__dle.html = '<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff;color:#14110a"><p id="x">Fresh bins</p>'
      + '<script>try{parent.__pwned=1}catch(e){}try{parent.postMessage("pwned","*")}catch(e){}<\/script>'
      + '<img src="x" onerror="try{parent.postMessage(\'pwned-img\',\'*\')}catch(e){}"><img src="https://api.retjghub.com/public/v1/email-img/0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0.png" alt="Flyer">'
      + '<a href="https://bargainlane.com/stores" target="_top">Find a store</a></body></html>';
  });
  await openTool(page);
  await openId(page, 6);
  const html = await page.evaluate(() => window.__dle.html);
  const f = await page.evaluate(() => { const n = document.getElementById('dle-pvf'); return { sandbox: n.getAttribute('sandbox'), tokens: n.sandbox.length, srcdoc: n.srcdoc, doc: n.contentDocument === null, hidden: n.hidden, tag: n.tagName }; });
  check(f.tag === 'IFRAME' && !f.hidden, 'the preview is an iframe, shown');
  check(f.sandbox === '' && f.tokens === 0, '🔑 sandbox="" is there and EMPTY: no scripts, no same origin, no forms, no top navigation');
  check(f.srcdoc === html, '🔑 Light shows the server\'s html byte for byte (C12: the preview is what is sent)');
  check(f.doc, '🔑 the page cannot reach into it (an opaque origin)');
  await page.waitForTimeout(400);
  check(await page.evaluate(() => window.__pwned === undefined && !window.__dle.messages.some(m => /pwned/.test(m))), '🔑 no script in it ran: nothing reached the page, not even a postMessage');
  const fr = page.frames().find(x => x !== page.mainFrame() && x.parentFrame() === page.mainFrame() && /about:srcdoc/.test(x.url()));
  const shown = fr ? await fr.$eval('#x', n => n.textContent).catch(() => null) : null;
  check(shown === 'Fresh bins', `(control: the frame really did render the email: "${shown}")`);
  // The email lays out at the frame's own width (a frame shown after its html is set must not keep a 300px layout).
  const inner = fr ? await fr.evaluate(() => innerWidth).catch(() => null) : null, outer = await page.$eval('#dle-pvf', n => n.clientWidth);
  check(inner === outer && outer > 300, `…at the frame's full width (${inner} inside, ${outer} outside)`);
  check(/^Light: the email exactly as it is sent\.$/.test(await txt(page, '#dle-pv-note')), `…labelled (${await txt(page, '#dle-pv-note')})`);
  // Dark.
  await page.click('#dle-pv-seg button[data-v="dark"]');
  await page.waitForTimeout(100);
  const d = await page.evaluate(() => { const n = document.getElementById('dle-pvf'); return { srcdoc: n.srcdoc, cls: n.classList.contains('dle-dark'), filter: getComputedStyle(n).filter, sandbox: n.getAttribute('sandbox') }; });
  check(d.cls && /invert\(1\)/.test(d.filter), `Dark inverts the frame (${d.filter})`);
  check(d.srcdoc === html.replace('<body', '<style>img{filter:invert(1) hue-rotate(180deg)}</style><body'), '…adding only a style that turns images back, before <body>');
  check(d.sandbox === '', '…in the same empty sandbox');
  eq(await page.$$eval('#dle-pv-seg button', bs => bs.map(b => b.getAttribute('aria-pressed'))), ['false', 'true'], '…and Dark is pressed');
  check(/^Dark: roughly how a mail app that recolours emails/.test(await txt(page, '#dle-pv-note')), "…labelled as an approximation");
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.__pwned === undefined && !window.__dle.messages.some(m => /pwned/.test(m))), '…and still nothing ran');
  await page.click('#dle-pv-seg button[data-v="light"]');
  check(await page.$eval('#dle-pvf', n => n.srcdoc) === html, 'Light again: the server\'s html again');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 11. Every theme: contrast, console, width ──────────────────────────
for (const [theme, phone] of [['light', false], ['dark', false], ['oled', false], ['light', true], ['dark', true]]) {
  const tag = theme + (phone ? ', phone' : '');
  await section(`11. ${tag}`, async () => {
    const IMGB = { type: 'image', src: 'https://api.retjghub.com/public/v1/email-img/0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0.png', alt: 'Flyer', width: 600, height: 800 };
    const seed = SEED.map(c => (c.id === 6 ? { ...c, blocks: [...FULL, IMGB] } : c.id === 7 ? { ...c, name: 'Flyer only', subject: 'Deals', blocks: [IMGB] } : c));
    const { page, errs, consoleErrs, dialogs } = await open({ who: SU, theme, phone, seed, configured: { webhook: false, stagingGuard: true } });
    await openTool(page);
    await contrast(page, '#page-deals-emails h1 + p', 'title', tag);
    await contrast(page, '#dle-pane .ad-lede', 'lede', tag);
    await contrast(page, '#dle-setup .ad-warnbox', 'setup: warning', tag);
    await contrast(page, '#dle-setup .ad-warnbox b', 'setup: warning, bold', tag);
    await contrast(page, '#dle-setup .dle-note', 'setup: staging note', tag);
    await contrast(page, '#dle-list-status', 'list: status line', tag);
    await contrast(page, '#dle-list thead th', 'list: header', tag);
    await contrast(page, '#dle-list .dle-open', 'list: names', tag);
    await contrast(page, '#dle-list .dle-sub', 'list: subjects and status lines', tag);
    await contrast(page, '#dle-list td.dle-n:not(.dle-zero)', 'list: counts', tag);
    await contrast(page, '#dle-list td.dle-zero', 'list: zeros and dashes', tag);
    for (const st of ['draft', 'scheduled', 'sending', 'paused', 'sent', 'cancelled']) await contrast(page, `#dle-list .dle-st-${st}`, `list: ${st} badge`, tag);
    await contrast(page, '#dle-list-panel .dle-legend > span', 'legend', tag);
    await contrast(page, '#dle-list-panel .dle-legend .dle-badge', 'legend badges', tag);
    // The draft editor, an image-only one (the warning).
    await openId(page, 7);
    await contrast(page, '#dle-ed .ad-field > span', 'editor: labels and hints', tag);
    await contrast(page, '#dle-ed .dle-in', 'editor: typed text', tag);
    await contrast(page, '#dle-ed .dle-kind', 'editor: block names', tag);
    await contrast(page, '#dle-ed .ad-btn:not(:disabled):not(.ad-primary)', 'editor: buttons', tag);
    await contrast(page, '#dle-ed .ad-seg button', 'editor: audience switch', tag);
    await contrast(page, '#dle-ed .dle-check', 'editor: warm-up box', tag);
    await contrast(page, '#dle-ramp-why.err', 'editor: warm-up needed (refused)', tag);
    await contrast(page, '#dle-ed .ad-tag', 'editor: write tags', tag);
    await contrast(page, '#dle-warn .ad-warnbox', 'editor: image-only warning', tag);
    await contrast(page, '#dle-warn .ad-warnbox b', 'editor: image-only warning, bold', tag);
    await contrast(page, '#dle-size', 'editor: size line', tag);
    await contrast(page, '#dle-why', 'editor: why Send is off', tag);
    await contrast(page, '#dle-ed-badge .dle-badge', 'editor: bar badges', tag);
    await contrast(page, '#dle-pv-note', 'preview: note', tag);
    await contrast(page, '#dle-pv-seg button', 'preview: Light / Dark', tag);
    // Messages: an error, then a success.
    await page.click('#dle-ed [data-dle-act="add"][data-t="text"]');
    await contrast(page, '#dle-ed .ad-btn.ad-primary:not(:disabled)', 'editor: Save', tag);
    await page.click('#dle-save');
    await contrast(page, '#dle-msg.err', 'message: error', tag);
    await type(page, '#dle-ed .dle-blk[data-type="text"] [data-dle-bf="text"]', 'Come in');
    await page.check('#dle-ed [data-dle-f="ramp"]');
    await contrast(page, '#dle-ramp-why:not(.err)', 'editor: warm-up needed (why)', tag);
    await page.click('#dle-save');
    await waitMsg(page, /^Saved/);
    await contrast(page, '#dle-msg.ok', 'message: success', tag);
    // A text block's box, a button block's.
    await openId(page, 6);
    await shot(page, `deals-emails-draft-${theme}${phone ? '-phone' : ''}`);
    await contrast(page, '#dle-ed .dle-ta', 'editor: typed paragraphs', tag);
    await contrast(page, '#dle-list tr.dle-on .dle-open', 'list: the open row', tag);
    // Sending: the note and the tiles; paused: the warning.
    await openId(page, 5);
    await contrast(page, '#dle-live .dle-note', 'sending: note', tag);
    await contrast(page, '#dle-live .dle-tile-l', 'tiles: labels', tag);
    await contrast(page, '#dle-live .dle-tile-v', 'tiles: counts', tag);
    await contrast(page, '#dle-ed .ad-btn.ad-danger', 'Cancel button', tag);
    await openId(page, 3);
    await contrast(page, '#dle-live .ad-warnbox', 'paused: warning', tag);
    await contrast(page, '#dle-live .ad-warnbox b', 'paused: warning, bold', tag);
    await contrast(page, '#dle-ed .ad-btn.ad-primary', 'Resume button', tag);
    await page.click('#dle-pv-seg button[data-v="dark"]');
    await page.waitForTimeout(80);
    await shot(page, `deals-emails-${theme}${phone ? '-phone' : ''}`);
    if (phone) {
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${tag}] nothing is wider than the phone`);
      check(await page.evaluate(() => document.getElementById('dle-pvf').getBoundingClientRect().right <= innerWidth), `[${tag}] …the preview included`);
      await openId(page, 6);
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${tag}] …and the editor`);
      check(await page.evaluate(() => [...document.querySelectorAll('#dle-ed .ad-btn')].filter(b => b.getClientRects().length).every(b => b.getBoundingClientRect().height >= 36)), `[${tag}] the editor's buttons are at least 36px tall`);
    }
    check(dialogs.length === 0, `[${tag}] no native dialogs (${dialogs.join(', ')})`);
    check(!errs.length, `[${tag}] no page errors (${errs.slice(0, 2).join(' | ')})`);
    check(!consoleErrs.length, `[${tag}] no console errors (${consoleErrs.slice(0, 2).join(' | ')})`);
  });
}

// ── 12. Warm-up first ──────────────────────────────────────────────────
await section('12. warm-up first', async () => {
  const box = '#dle-ed [data-dle-f="ramp"]', state = p => p.$eval(box, n => [n.checked, n.disabled]);
  const LEGACY = { id: 8, name: 'Everyone, no warm-up', subject: 'Deals', audience: 'all', ramp: false, tested: true, blocks: FULL };
  let { page, dialogs } = await open({ who: SU, seed: [...SEED, LEGACY] });
  await openTool(page);
  await openId(page, 6);
  eq(await state(page), [true, true], '🔑 no warm-up has finished: an email to everyone has the warm-up on, and the box is locked');
  check(/^Needed for now: news\.bargainlane\.com is still new to inboxes, so an email to everyone uses the warm-up until a warm-up email has finished\. To send without it, pick Only people an earlier email reached\.$/.test(await txt(page, '#dle-ramp-why')),
    `…saying why beside it (${await txt(page, '#dle-ramp-why')})`);
  await page.click('[data-dle-act="aud"][data-v="reached"]');
  eq(await state(page), [true, false], 'Only people an earlier email reached: the box is free');
  check((await txt(page, '#dle-ramp-why')) === '', '…and the reason goes');
  await page.uncheck(box);
  await page.click('[data-dle-act="aud"][data-v="all"]');
  eq(await state(page), [true, true], '🔑 picking Everyone again turns the warm-up back on, locked: the combination can\'t be picked');
  // A new email starts with it on. (Back where it started, nothing is unsaved, so nothing is asked.)
  await page.click('#dle-new');
  await page.waitForFunction(() => /New email/.test(document.getElementById('dle-ed-title').textContent), null, { timeout: 3000 });
  eq(await state(page), [true, true], 'a new email starts with the warm-up on and locked');
  // An older draft saved to everyone without it: shown as it is, refused, and said.
  await page.click('#dle-list tr[data-id="8"] .dle-open');
  await page.waitForFunction(() => document.querySelector('#dle-list tr.dle-on[data-id="8"]'), null, { timeout: 3000 });
  await page.waitForTimeout(60);
  eq(await state(page), [false, false], 'an older draft to everyone without the warm-up shows the box off, and free to turn on');
  check(/^An email to everyone needs the warm-up until a warm-up email has finished: turn it on, or pick Only people an earlier email reached\.$/.test(await txt(page, '#dle-ramp-why'))
    && await page.$eval('#dle-ramp-why', n => n.classList.contains('err')), `…saying so as an error (${await txt(page, '#dle-ramp-why')})`);
  check(await isDisabled(page, '#dle-send') && await isDisabled(page, '#dle-sched'), '🔑 …Send is off, though it was tested');
  check(/^Send is off: an email to everyone needs the warm-up/.test(await txt(page, '#dle-why')), `…saying why (${await txt(page, '#dle-why')})`);
  await type(page, '#dle-ed [data-dle-f="name"]', 'Everyone, renamed');
  const n0 = (await calls(page, 'marketing-campaign-save')).length;
  await page.click('#dle-save');
  await page.waitForTimeout(80);
  check((await calls(page, 'marketing-campaign-save')).length === n0 && /^Not saved\. An email to everyone needs the warm-up/.test(await msg(page)), `…and Save refuses it here, with no call (${await msg(page)})`);
  await page.check(box);
  await page.click('#dle-save');
  await waitMsg(page, /^Saved/);
  eq([(await lastSave(page)).audience, (await lastSave(page)).ramp], ['all', true], '…with the warm-up on, it saves');
  check(!(await isDisabled(page, '#dle-send')), '…and, still tested (the warm-up is not content), Send is on');
  // The server's own refusal, if the page's list is behind: in plain words, and the list read again.
  await page.evaluate(() => { window.__dle.fail = (a) => (a === 'marketing-campaign-send' ? { status: 409, body: { error: 'news.bargainlane.com is still new to inboxes: an email to everyone has to use the warm-up (daily caps) until a warm-up email has finished. Turn on the warm-up, or send only to people already reached.', code: 'WARMUP_FIRST' } } : null); });
  const l0 = (await calls(page, 'marketing-campaigns')).length;
  await page.click('#dle-send');
  await page.click(`${UIC} button[data-act="ok"]`);
  await waitMsg(page, /still new to inboxes/);
  check(/^news\.bargainlane\.com is still new to inboxes: an email to everyone has to use the warm-up \(daily caps\) until a warm-up email has finished\. Turn on the warm-up, or send only to people already reached\.$/.test(await msg(page)),
    `🔑 WARMUP_FIRST in plain words (${await msg(page)})`);
  await page.waitForTimeout(150);
  check((await calls(page, 'marketing-campaigns')).length > l0, '…and the list is read again (whether a warm-up has finished)');
  await page.evaluate(() => { window.__dle.fail = null; });
  check(dialogs.length === 0, `no native dialogs (${dialogs.join(', ')})`);

  // 🔑 The server's warmedUp, not a guess from the list: a finished warm-up only to people reached lifts nothing...
  ({ page } = await open({ who: SU, seed: [...SEED, { id: 10, name: 'Reached warm-up', subject: 'Deals', status: 'sent', ramp: true, audience: 'reached', finishedAt: '2026-12-15T20:00:00.000Z', stats: STATS({ queued: 0 }) }] }));
  await openTool(page);
  await openId(page, 6);
  eq(await state(page), [true, true], '🔑 a finished warm-up to people reached only (the server says warmedUp: false): still locked');
  // ...and one older than the list's 50 does.
  ({ page } = await open({ who: SU }));
  await page.evaluate(() => { window.__dle.warmedUp = true; });
  await openTool(page);
  await openId(page, 6);
  eq(await state(page), [true, false], '🔑 the server says warmedUp: true (its warm-up is older than the list): free');
  // Once a warm-up email has finished: everyone, without it, is allowed (and the server agrees).
  ({ page } = await open({ who: SU, seed: [...SEED, { id: 9, name: 'Deals are back (done)', subject: 'Deals', status: 'sent', ramp: true, finishedAt: '2026-12-15T20:00:00.000Z', stats: STATS({ queued: 0 }) }] }));
  await openTool(page);
  await openId(page, 6);
  eq(await state(page), [true, false], '(control: after a warm-up email has finished, the box is free for everyone)');
  check((await txt(page, '#dle-ramp-why')) === '', '…with nothing to explain');
  await page.uncheck(box);
  await page.click('#dle-save');
  await waitMsg(page, /^Saved/);
  eq([(await lastSave(page)).audience, (await lastSave(page)).ramp], ['all', false], '…and everyone without the warm-up saves');
  // And a save the server refuses anyway (the page's list behind): said, and the list read again.
  await page.evaluate(() => { window.__dle.fail = (a) => (a === 'marketing-campaign-save' ? { status: 409, body: { error: 'news.bargainlane.com is still new to inboxes: an email to everyone has to use the warm-up (daily caps) until a warm-up email has finished. Turn on the warm-up, or send only to people already reached.', code: 'WARMUP_FIRST', field: 'ramp' } } : null); });
  await type(page, '#dle-ed [data-dle-f="name"]', 'Week 51 again');
  await page.click('#dle-save');
  await waitMsg(page, /still new to inboxes/);
  check(/^Not saved\. news\.bargainlane\.com is still new to inboxes/.test(await msg(page)), `WARMUP_FIRST on a save, in plain words (${await msg(page)})`);
});

// ── 13. Add Buddy ───────────────────────────────────────────────────────
// Each step tolerates a missing control (clickIf, the .catch()es), so on a page without it every check below reports
// its own failure instead of the first one stopping the section (DLE_INDEX=<main's index.html> DLE_ONLY=13).
await section('13. add buddy', async () => {
  const BUDDY = {
    waving: { type: 'image', src: 'https://bargainlane.com/brand/email-buddy-waving-v1.png', alt: 'Buddy, the Bargain Lane mascot, waving', width: 160, height: 235 },
    'thumbs-up': { type: 'image', src: 'https://bargainlane.com/brand/email-buddy-thumbs-up-v1.png', alt: 'Buddy, the Bargain Lane mascot, giving a thumbs up', width: 160, height: 242 },
  };
  const W = '#dle-ed [data-dle-act="buddy"][data-v="waving"]', T = '#dle-ed [data-dle-act="buddy"][data-v="thumbs-up"]';
  const clickIf = async (pg, sel) => { const n = await pg.$(sel); if (n) await n.click(); return !!n; };
  // The website, for its email PNGs only: the real file when the site repo sits beside this one, else a 1×1 PNG.
  const site = path.resolve(repo, '../bargainlane-site-signup/public/brand');
  const { page, errs, consoleErrs } = await open({ who: SU, dsf: 1 });
  const fetched = [];
  await page.route(/^https:\/\/bargainlane\.com\/brand\/email-[a-z0-9-]+\.png$/, r => {
    const f = path.join(site, new URL(r.request().url()).pathname.split('/').pop());
    fetched.push(r.request().url());
    return r.fulfill({ status: 200, contentType: 'image/png', body: fs.existsSync(f) ? fs.readFileSync(f) : PNG });
  });
  await openTool(page);
  await openId(page, 6);
  const btns = await page.$$eval('#dle-ed [data-dle-act="buddy"]', bs => bs.map(b => [b.dataset.v, b.textContent.trim(), b.getAttribute('aria-label'), b.disabled]));
  eq(btns, [['waving', '+ Waving', 'Add Buddy waving', false], ['thumbs-up', '+ Thumbs up', 'Add Buddy thumbs up', false]], 'an Add Buddy control: waving or thumbs up');
  eq(await page.$eval('#dle-buddy-l', n => n.textContent.trim()).catch(() => null), 'Add Buddy', '…labelled Add Buddy');
  const n0 = (await calls(page, 'marketing-campaign-image')).length;
  const added = await clickIf(page, W);
  eq(await blockTypes(page), ['headline', 'text', 'button', 'small', 'image'], '+ Waving adds an image block');
  const kW = await page.$eval('#dle-ed .dle-blk:nth-child(5)', n => n.dataset.k).catch(() => '');
  eq([await page.$eval(`#dle-ed .dle-blk[data-k="${kW}"] img.dle-thumb`, n => n.getAttribute('src')).catch(() => null),
    await page.$eval(`#dle-ed [data-dle-bf="alt"][data-k="${kW}"]`, n => n.value).catch(() => null)], [BUDDY.waving.src, BUDDY.waving.alt], '…with the website\'s Buddy PNG and its alt text filled in');
  check(added && await page.evaluate(k => document.activeElement && document.activeElement.dataset.dleBf === 'alt' && document.activeElement.dataset.k === k, kW), '…the alt text focused, to change');
  await clickIf(page, T);
  eq((await blockTypes(page)).length, 6, '+ Thumbs up adds another');
  check(added && (await calls(page, 'marketing-campaign-image')).length === n0, '🔑 nothing is uploaded: Buddy is the website\'s picture');
  await page.$eval('#dle-save', n => n.click());   // (a click on a disabled Save does nothing, instead of waiting for it)
  await waitMsg(page, /^Saved\./).catch(() => null);
  eq(((await lastSave(page)) || { blocks: [] }).blocks.slice(4), [BUDDY.waving, BUDDY['thumbs-up']], '🔑 Save sends each as an image block: the PNG\'s URL, the alt text, 160 wide and its height');
  // The preview frame loads Buddy from bargainlane.com (the Hub page has no CSP or img-src limit to stop it).
  const fr = page.frames().find(x => x !== page.mainFrame() && /about:srcdoc/.test(x.url()));
  await (fr ? fr.waitForFunction(() => [...document.images].length === 2 && [...document.images].every(i => i.complete), null, { timeout: 5000 }).catch(() => null) : null);
  const imgs = fr ? await fr.evaluate(() => [...document.images].map(i => [i.getAttribute('src'), i.naturalWidth > 0])).catch(() => null) : null;
  eq(imgs, [[BUDDY.waving.src, true], [BUDDY['thumbs-up'].src, true]], '🔑 the preview frame shows both, loaded from https://bargainlane.com');
  check(fetched.includes(BUDDY.waving.src) && !errs.length && !consoleErrs.length, `…fetched from there (${fetched.length}), with no page or console errors (${[...errs, ...consoleErrs].slice(0, 2).join(' | ')})`);
  // No image storage on the server: + Image is off, Buddy still works (nothing to upload).
  const { page: p2 } = await open({ who: SU, configured: { images: false } });
  await openTool(p2);
  await openId(p2, 6);
  check(await isDisabled(p2, '#dle-ed [data-dle-act="add"][data-t="image"]') && !(await isDisabled(p2, W).catch(() => true)), 'with no MEDIA, + Image is off but Add Buddy is not');
  await clickIf(p2, W);
  await p2.$eval('#dle-save', n => n.click());
  await waitMsg(p2, /^Saved\./).catch(() => null);
  eq(((await lastSave(p2)) || { blocks: [] }).blocks.at(-1), BUDDY.waving, '…and Buddy saves');
  // A phone: the control is there and fits.
  const { page: p3 } = await open({ who: SU, phone: true });
  await openTool(p3);
  await openId(p3, 6);
  const rights = await p3.$$eval('#dle-ed [data-dle-act="buddy"]', bs => bs.map(b => b.getBoundingClientRect().right));
  const vw = await p3.evaluate(() => innerWidth);
  check(rights.length === 2 && rights.every(r => r <= vw + 0.5) && await p3.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    `on a phone the Add Buddy buttons are there and fit the screen (${rights.map(Math.round).join(', ')})`);
});

check(liveHitLists.every(h => h.length === 0), `🛑 nothing reached the live API from any of ${liveHitLists.length} contexts` + (liveHitLists.flat().length ? ': ' + liveHitLists.flat().slice(0, 3).join(' ~ ') : ''));
await b.close();
srv.close();
if (measured.length) console.log('Painted contrast (lowest over every match):\n  ' + measured.join('\n  '));
const bad = results.filter(r => !r[0]);
for (const [okk, m] of results) if (!okk) console.log('  FAIL ' + m);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
