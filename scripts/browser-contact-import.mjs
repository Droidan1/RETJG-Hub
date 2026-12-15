// Admin › Bargain Lane › Contact import (2026-12-15; docs/plans/klaviyo-replacement.md §4, §4a) — in a REAL BROWSER,
// against a fake worker that answers exactly §4a's shapes, on a desktop and a phone, in light, dark and pure black.
//
// 🛑 NOT PART OF `scripts/test.sh` (it needs playwright-core and a Chromium). Run it by hand after a change:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-contact-import.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// CIM_INDEX=<path> serves that index.html instead of dist's (to prove the check fails on main's page).
// Every person, email and phone here is made up: example.com addresses and 555 numbers (this repo is public).
//
// The worker's half (who may call it, what it writes) is scripts/test-marketing-import.mjs. This checks the page:
//   1. Who has the tool: a superuser, in the rail and Admin's sidebar; an admin never, not even by hand
//   2. The CSV parser, through the real file input: BOM, CRLF and LF, quoted commas, a line break and "" inside
//      quotes, extra columns in any order, trimming, trailing blank lines; what reaches the worker, field by field
//   3. A missing column refuses the file and names it; nothing is sent
//   4. Duplicates: by lowercased email and by phone as E.164, the most restrictive status kept, the count shown
//   5. 1,201 rows → 3 chunks of 500/500/201, one at a time, in order, one file fingerprint; totals summed;
//      Import off before the dry run; uiConfirm (never confirm()) shows the totals, Cancel sends nothing;
//      the import sends the same chunks with the totals on chunk 0 only; the summary before and after
//   6. Unknown values (field, value, count, summed over chunks) block Import, painted as text, never as markup
//   7. A chunk that fails stops the run, says running Import again is safe, and a second Import starts again
//   8. The worker's refusals in plain words: SESSION_ONLY, SUPERUSER_ONLY, NOT_MIGRATED, NOT_CONFIGURED,
//      UNKNOWN_VALUES, no answer
//   9. Every theme: painted contrast ≥ 4.5:1 for the totals table and the rest of the tool's text, no console
//      errors, nothing wider than a phone
//  10. Privacy: no row reaches the console, local/session storage or a URL
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core:\n  npm install --no-save playwright-core\n  bash scripts/build.sh < /dev/null\n  node scripts/browser-contact-import.mjs\n');
  process.exit(2);
}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh < /dev/null first.'); process.exit(2); }
const INDEX = process.env.CIM_INDEX ? path.resolve(process.env.CIM_INDEX) : path.join(root, 'index.html');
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
const SHOTS = process.env.CIM_SHOTS || '';
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); };

// ── colour ─────────────────────────────────────────────────────────────
const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
const over = (top, base) => [0, 1, 2].map(i => top[i] * top[3] + base[i] * (1 - top[3])).concat(1);
const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
  return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
// The text colour of EVERY element matching `sel` against everything painted under it, composited from the page's own
// ground up; the lowest ratio is the one reported.
async function contrast(page, sel, label, theme) {
  const all = await page.evaluate((s) => [...document.querySelectorAll(s)].filter(n => n.getClientRects().length && n.textContent.trim()).map(n => {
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
  measured.push(`${theme.padEnd(11)} ${label} ${worst.toFixed(2)}:1 (${all.length})`);
  check(worst >= 4.5, `[${theme}] ${label} is ≥ 4.5:1 (${worst.toFixed(2)}:1 over ${all.length})`);
}

// ── the fake worker, inside the page: exactly §4a's shapes ─────────────
function pageMocks({ who, theme }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
    localStorage.setItem('bioPromptDismissed', '1');
  } catch (e) {}
  const EMAIL_KEYS = ['newSubscribed', 'newUnsubscribed', 'newSuppressed', 'nowUnsubscribed', 'nowSuppressed', 'unchanged',
    'skippedNeverSubscribed', 'skippedNoEmail', 'skippedBadEmail'];
  const SMS_KEYS = ['newSubscribed', 'newUnsubscribed', 'nowUnsubscribed', 'unchanged', 'skippedNoConsent', 'skippedBadPhone'];
  const ROW_KEYS = ['id', 'email', 'firstName', 'lastName', 'phone', 'emailConsent', 'emailConsentAt', 'emailMethod', 'emailMethodDetail',
    'doubleOptIn', 'suppressions', 'suppressionsAt', 'smsConsent', 'smsConsentAt', 'smsMethod', 'smsMethodDetail'];
  const M = window.__cim = {
    calls: [], refused: [], inflight: 0, maxInflight: 0, delay: 8,
    fail: null,            // (action, body) → { status, body } | 'network' | null
    db: { sub: 120, unsub: 14, supp: 3, smsSub: 0, smsUnsub: 0, bySource: { ticket: 137 }, imports: [] },
  };
  // A per-chunk classification simple enough to sum by hand: every count the worker can send, most of them 0.
  // The real worker's validation (worker.js mktClassify, plan §4a "Clarified while building" and "Fixed after review"):
  // a consent word it doesn't know (a blank email consent on a row with an email included), a suppressions cell that
  // isn't a JSON list of the five reasons, a subscribed email or text consent with no time, are unknown, and the row is
  // counted nowhere else. An unknown value is echoed only if it is a status word (^[A-Z][A-Z0-9_]{0,39}$) or blank;
  // anything else comes back as a placeholder, so free text that slid into the column can't leak.
  const WORDS = ['SUBSCRIBED', 'UNSUBSCRIBED', 'NEVER_SUBSCRIBED'];
  const OPT_OUT = ['UNSUBSCRIBE', 'SPAM_COMPLAINT'], HOLD = ['HARD_BOUNCE', 'INVALID_EMAIL', 'USER_SUPPRESSED'];
  const word = v => v === '' || /^[A-Z][A-Z0-9_]{0,39}$/.test(v) ? v : '(not shown: not a status word)';
  const list = v => { if (v === '') return []; try { const a = JSON.parse(v); return Array.isArray(a) && a.every(x => typeof x === 'string') ? a : null; } catch (e) { return null; } };
  const nanp = d => /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? '+1' + d : null;
  const e164 = v => /^\+1/.test(v) ? nanp(v.slice(2)) : /^\+[2-9]\d{7,14}$/.test(v) ? v : /^\d{10}$/.test(v) ? nanp(v)
    : /^1\d{10}$/.test(v) ? nanp(v.slice(1)) : (m => m ? nanp(m[1] + m[2] + m[3]) : null)(/^\((\d{3})\)(\d{3})-(\d{4})$/.exec(v));
  function classify(rows) {
    const email = Object.fromEntries(EMAIL_KEYS.map(k => [k, 0])), sms = Object.fromEntries(SMS_KEYS.map(k => [k, 0]));
    const unknown = new Map();
    const unk = (field, value) => { const k = field + '|' + value; unknown.set(k, { field, value, count: ((unknown.get(k) || {}).count || 0) + 1 }); };
    for (const r of rows) {
      const bad = [];
      if (!WORDS.includes(r.emailConsent) && !(r.emailConsent === '' && r.email === '')) bad.push(['emailConsent', word(r.emailConsent)]);
      if (![...WORDS, ''].includes(r.smsConsent)) bad.push(['smsConsent', word(r.smsConsent)]);
      const sup = list(r.suppressions);
      if (!sup) bad.push(['suppressions', '(not a JSON list)']);
      else sup.filter(x => !OPT_OUT.includes(x) && !HOLD.includes(x)).forEach(x => bad.push(['suppressions', word(x)]));
      const out = !!sup && sup.some(x => OPT_OUT.includes(x)), hold = !!sup && sup.some(x => HOLD.includes(x));
      if (r.email && r.emailConsent === 'SUBSCRIBED' && !out && !r.emailConsentAt) bad.push(['emailConsentAt', '']);
      const phone = e164(r.phone);
      if (r.smsConsent === 'SUBSCRIBED' && phone && !r.smsConsentAt) bad.push(['smsConsentAt', '']);
      if (bad.length) { bad.forEach(([f, v]) => unk(f, v)); continue; }
      if (!r.email) email.skippedNoEmail++;
      else if (r.emailConsent === 'UNSUBSCRIBED' || out) email.newUnsubscribed++;
      else if (r.emailConsent === 'SUBSCRIBED' && hold) email.newSuppressed++;
      else if (r.emailConsent === 'SUBSCRIBED') email.newSubscribed++;
      else email.skippedNeverSubscribed++;
      if (r.smsConsent !== 'SUBSCRIBED' && r.smsConsent !== 'UNSUBSCRIBED') sms.skippedNoConsent++;
      else if (!phone) sms.skippedBadPhone++;
      else if (r.smsConsent === 'SUBSCRIBED') sms.newSubscribed++;
      else sms.newUnsubscribed++;
    }
    return { email, sms, unknown: [...unknown.values()] };
  }
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const API = 'https://api.retjghub.com/';
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action');
    let body = null; try { body = o.body ? JSON.parse(o.body) : null; } catch (e) {}
    const method = o.method || 'GET';
    M.calls.push({ url: s, action, method, body });
    if (action === 'auth-me') return J(who);
    if (action === 'marketing-contacts-summary') {
      const f = M.fail && M.fail(action, body);
      if (f === 'network') throw new TypeError('Failed to fetch');
      if (f) return J(f.body, f.status);
      const d = M.db;
      return J({ ok: true, email: { subscribed: d.sub, unsubscribed: d.unsub, suppressed: d.supp, bySource: { ...d.bySource } },
        sms: { subscribed: d.smsSub, unsubscribed: d.smsUnsub }, imports: d.imports.map(x => ({ ...x })) });
    }
    if (action === 'marketing-import-preview' || action === 'marketing-import') {
      M.inflight++; M.maxInflight = Math.max(M.maxInflight, M.inflight);
      await new Promise(r => setTimeout(r, M.delay));
      M.inflight--;
      const f = M.fail && M.fail(action, body);
      if (f === 'network') throw new TypeError('Failed to fetch');
      if (f) return J(f.body, f.status);
      // The body, refused as the worker refuses it (§4a, "Clarified while building"): rows strict, totals on the
      // import's chunk 0 only and under 8 KB. A page that sends anything else fails here, not in production.
      const refuse = (error, code) => { M.refused.push(error); return J(code ? { error, code } : { error }, 400); };
      const extra = Object.keys(body || {}).filter(k => !['source', 'fileSha256', 'chunkIndex', 'chunkCount', 'rows', 'totals'].includes(k));
      if (extra.length) return refuse(`unknown keys: ${extra.join(', ')}`);
      if (body.source !== 'klaviyo') return refuse('source must be "klaviyo"');
      if (!/^[0-9a-f]{64}$/i.test(body.fileSha256 || '')) return refuse('fileSha256 must be 64 hex characters');
      if (!Number.isInteger(body.chunkCount) || body.chunkCount < 1 || !Number.isInteger(body.chunkIndex) || body.chunkIndex < 0 || body.chunkIndex >= body.chunkCount) return refuse('bad chunkIndex/chunkCount');
      if (!Array.isArray(body.rows)) return refuse('rows must be a list');
      if (body.rows.length > 500) return refuse('At most 500 rows a chunk', 'TOO_MANY_ROWS');
      const badRow = body.rows.findIndex(r => !r || typeof r !== 'object' || Object.keys(r).length !== ROW_KEYS.length
        || !ROW_KEYS.every(k => typeof r[k] === 'string'));
      if (badRow >= 0) return refuse(`rows[${badRow}]: exactly the 16 fields, every one text`);
      if (action === 'marketing-import' && body.chunkIndex === 0) {
        if (!body.totals || typeof body.totals !== 'object' || Array.isArray(body.totals)) return refuse("totals (the dry run's totals) is required on the import's first chunk");
        if (JSON.stringify(body.totals).length > 8192) return refuse('totals is too large');
      } else if (body.totals !== undefined) return refuse("totals goes only on the import's first chunk");
      const c = classify(body.rows);
      if (action === 'marketing-import') {
        if (c.unknown.length) return J({ ok: false, code: 'UNKNOWN_VALUES', error: "This chunk has values the import doesn't know. Nothing was written.", chunkIndex: body.chunkIndex, unknown: c.unknown }, 422);
        const d = M.db;
        if (body.chunkIndex === 0 && !d.imports.some(x => x.file === body.fileSha256.slice(0, 12)))
          d.imports.unshift({ file: body.fileSha256.slice(0, 12), source: 'klaviyo', startedBy: 'owner@example.com', startedAt: '2026-12-15T20:04:00.000Z', finishedAt: null });
        d.sub += c.email.newSubscribed; d.unsub += c.email.newUnsubscribed; d.supp += c.email.newSuppressed;
        d.smsSub += c.sms.newSubscribed; d.smsUnsub += c.sms.newUnsubscribed;
        d.bySource.klaviyo = (d.bySource.klaviyo || 0) + c.email.newSubscribed + c.email.newUnsubscribed + c.email.newSuppressed;
        if (body.chunkIndex === body.chunkCount - 1) d.imports[0].finishedAt = '2026-12-15T20:05:00.000Z';
        return J({ ok: true, chunkIndex: body.chunkIndex, email: c.email, sms: c.sms, unknown: [] });
      }
      return J({ ok: true, chunkIndex: body.chunkIndex, email: c.email, sms: c.sms, unknown: c.unknown });
    }
    return J({ ok: false, error: 'not in this harness' }, 404);
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const BL = [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }];
const SU = { authenticated: true, email: 'owner@example.com', name: 'Sam Owner', role: 'superuser', stores: [], pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'admin@example.com', name: 'Ada Admin', role: 'admin', stores: [], pages: {}, businesses: BL };

async function open({ who = SU, theme = 'light', phone = false } = {}) {
  const ctx = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: 2, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [], consoleErrs = [], logs = [], dialogs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // An error for a resource this harness blocks (fonts, the CDN's scripts: every host but the page's own) is the
  // harness, not the page; any other console error counts.
  page.on('console', m => {
    logs.push(m.text());
    const from = (m.location() && m.location().url) || '';
    if (m.type() === 'error' && !(/^Failed to load resource/.test(m.text()) && from && !from.startsWith(ORIGIN))) consoleErrs.push(`${m.text()} @ ${from}`);
  });
  page.on('dialog', d => { dialogs.push(d.type()); d.dismiss().catch(() => {}); });
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(pageMocks, { who, theme });
  await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__cim.calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
    + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs, consoleErrs, logs, dialogs };
}
// Open Admin › Contact import, and wait for the summary it reads first.
async function openTool(page) {
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForFunction(() => !document.getElementById('page-admin-settings').classList.contains('hidden'), null, { timeout: 5000 });
  await page.evaluate(() => adOpenTool('contact-import'));
  await page.waitForFunction(() => window.__cim.calls.some(c => c.action === 'marketing-contacts-summary')
    && /Subscribed/.test((document.getElementById('cim-now') || {}).textContent || ''), null, { timeout: 4000 });
}
const calls = (page, action) => page.evaluate(a => window.__cim.calls.filter(c => c.action === a), action);
const text = async (page, sel) => ((await page.innerText(sel)) || '').trim().replace(/\s+/g, ' ');
const pick = (page, name, csv) => page.setInputFiles('#cim-file', { name, mimeType: 'text/csv', buffer: Buffer.isBuffer(csv) ? csv : Buffer.from(csv, 'utf8') });
const waitInfo = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.getElementById('cim-file-info').textContent), re.source, { timeout: 5000 });
const waitMsg = (page, re) => page.waitForFunction(r => new RegExp(r).test(document.getElementById('cim-msg').textContent), re.source, { timeout: 8000 });
// Click Dry run and wait for THIS run to end: a new preview call, then the closing line (the last run's may still show).
async function dryRun(page) {
  const n0 = (await calls(page, 'marketing-import-preview')).length;
  await page.click('#cim-dry');
  await page.waitForFunction(n0 => window.__cim.calls.filter(c => c.action === 'marketing-import-preview').length > n0
    && !document.getElementById('cim-dry').disabled && /Dry run finished|dry run stopped/.test(document.getElementById('cim-msg').textContent), n0, { timeout: 8000 });
}
// Click Import, OK the Hub's dialog, and wait for THIS import to end.
async function importNow(page) {
  const n0 = (await calls(page, 'marketing-import')).length;
  await page.click('#cim-import');
  await page.click(`${UIC} button[data-act="ok"]`);
  await page.waitForFunction(n0 => window.__cim.calls.filter(c => c.action === 'marketing-import').length > n0
    && !document.getElementById('cim-file').disabled && /Import finished|import stopped/.test(document.getElementById('cim-msg').textContent), n0, { timeout: 8000 });
}
// The totals table, as painted: { 'email.newSubscribed': ['1,200', '1,200'], … } (dry run, then imported when shown).
const totals = page => page.$$eval('#cim-totals tr[data-k]', rs => Object.fromEntries(rs.map(r => [r.dataset.k, [...r.querySelectorAll('td.cim-n')].map(td => td.textContent.trim())])));
const sha = buf => crypto.createHash('sha256').update(buf).digest('hex');
const isDisabled = (page, sel) => page.$eval(sel, n => n.disabled);
// uiConfirm's overlay (other dialogs on the page carry role="dialog" too, hidden).
const UIC = 'body > div[role="dialog"][aria-modal="true"][style*="99999"]';

// ── the files (made up) ────────────────────────────────────────────────
const COLS = ['Klaviyo ID', 'Email', 'First Name', 'Last Name', 'Phone Number', 'Email Marketing Consent', 'Email Marketing Consent Timestamp',
  'Email Marketing Consent Method', 'Email Marketing Consent Method Detail', 'Email Marketing Double Opted In', 'Email Suppressions',
  'Email Suppressions Timestamp', 'sms_marketing_consent', 'sms_marketing_consent_timestamp', 'SMS Marketing Consent Method',
  'SMS Marketing Consent Method Detail'];
const KEYS = ['id', 'email', 'firstName', 'lastName', 'phone', 'emailConsent', 'emailConsentAt', 'emailMethod', 'emailMethodDetail',
  'doubleOptIn', 'suppressions', 'suppressionsAt', 'smsConsent', 'smsConsentAt', 'smsMethod', 'smsMethodDetail'];
const field = v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
// rows: objects keyed by KEYS (missing = ''); cols: the header, in the file's order (extra columns are left blank).
const csvOf = (rows, cols = COLS) => [cols.map(field).join(','), ...rows.map(r => cols.map(c => field(String(r[KEYS[COLS.indexOf(c)]] ?? ''))).join(','))].join('\r\n') + '\r\n';
const row = (o) => Object.fromEntries(KEYS.map(k => [k, o[k] ?? '']));

// 2. Written by hand so every RFC 4180 case is in the bytes: a BOM, CRLF, columns in another order with three extra,
// a quoted comma, "" inside quotes (the JSON arrays are written that way by any spreadsheet), a CRLF inside a quoted
// field, spaces to trim, and blank lines at the end.
// The first header is quoted, right after the BOM: a BOM left in would make it a field that starts with \uFEFF, so its
// quotes would be read as text and the column not found (trim alone would hide a BOM before a bare name).
const HAND_HEAD = '"Email",Klaviyo ID,First Name,Last Name,Organization,Phone Number,Email Marketing Consent,Email Marketing Consent Timestamp,'
  + 'Email Marketing Consent Method,Email Marketing Consent Method Detail,Email Marketing Double Opted In,Email Suppressions,'
  + 'Email Suppressions Timestamp,sms_marketing_consent,sms_marketing_consent_timestamp,SMS Marketing Consent Method,'
  + 'SMS Marketing Consent Method Detail,Profile Created On,City';
const HAND = '﻿' + HAND_HEAD + '\r\n'
  + ' Pat.Doe@Example.com ,01ABC,Pat,"Doe, Jr.","Acme, ""Main"" St",(317)555-0101,SUBSCRIBED,2025-03-01 10:00:00 EST,KLAVIYO_FORM,'
  + '"Spring form\r\nline two",True,[],[],SUBSCRIBED,2025-03-02 11:00:00 EST,KLAVIYO_FORM,,2025-01-01 09:00:00 EST,Fort Wayne\r\n'
  + 'kim@example.com,01DEF,Kim,"O""Brien",,3175550102,UNSUBSCRIBED,2025-04-01 08:00:00 EDT,,,False,"[""UNSUBSCRIBE""]",'
  + '"[""2025-04-01 08:00:00 EDT""]",,,,,2025-02-01 09:00:00 EST,"Lafayette, IN"\r\n'
  + ',01GHI,  Lee  ,,,+13175550103,NEVER_SUBSCRIBED,,,,,[],[],UNSUBSCRIBED,2025-05-01 12:00:00 UTC,TEXT,STOP,2025-03-01 09:00:00 EST,\r\n'
  + '\r\n   \r\n\r\n';
const HAND_ROWS = (nl) => [
  row({ id: '01ABC', email: 'Pat.Doe@Example.com', firstName: 'Pat', lastName: 'Doe, Jr.', phone: '(317)555-0101', emailConsent: 'SUBSCRIBED',
    emailConsentAt: '2025-03-01 10:00:00 EST', emailMethod: 'KLAVIYO_FORM', emailMethodDetail: `Spring form${nl}line two`, doubleOptIn: 'True',
    suppressions: '[]', suppressionsAt: '[]', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-03-02 11:00:00 EST', smsMethod: 'KLAVIYO_FORM' }),
  row({ id: '01DEF', email: 'kim@example.com', firstName: 'Kim', lastName: 'O"Brien', phone: '3175550102', emailConsent: 'UNSUBSCRIBED',
    emailConsentAt: '2025-04-01 08:00:00 EDT', doubleOptIn: 'False', suppressions: '["UNSUBSCRIBE"]', suppressionsAt: '["2025-04-01 08:00:00 EDT"]' }),
  row({ id: '01GHI', firstName: 'Lee', phone: '+13175550103', emailConsent: 'NEVER_SUBSCRIBED', suppressions: '[]', suppressionsAt: '[]',
    smsConsent: 'UNSUBSCRIBED', smsConsentAt: '2025-05-01 12:00:00 UTC', smsMethod: 'TEXT', smsMethodDetail: 'STOP' }),
];
// Same rows in the key order the page builds them, so JSON comparison is exact.
const ordered = r => Object.fromEntries(KEYS.map(k => [k, r[k]]));

// 5. 1,201 people: 1,100 subscribed, 60 opted out, 41 bounced; every tenth subscribed to texts, every 25th opted out of them.
function bigRows(n = 1201, tweak = () => ({})) {
  return Array.from({ length: n }, (_, i) => row({
    id: `01K${String(i).padStart(5, '0')}`, email: `person${String(i).padStart(4, '0')}@example.com`, firstName: `First${i}`, lastName: `Last${i}`,
    phone: `317555${String(i).padStart(4, '0')}`,
    emailConsent: i % 20 === 7 ? 'UNSUBSCRIBED' : 'SUBSCRIBED', emailConsentAt: '2025-06-01 10:00:00 EDT', emailMethod: 'LIST_IMPORT',
    suppressions: i % 29 === 3 && i % 20 !== 7 ? '["HARD_BOUNCE"]' : '[]', suppressionsAt: i % 29 === 3 && i % 20 !== 7 ? '["2025-07-01 10:00:00 EDT"]' : '[]',
    smsConsent: i % 25 === 0 ? 'UNSUBSCRIBED' : i % 10 === 0 ? 'SUBSCRIBED' : '', smsConsentAt: i % 10 === 0 ? '2025-06-02 10:00:00 EDT' : '',
    smsMethod: i % 10 === 0 ? 'KLAVIYO_FORM' : '', ...tweak(i),
  }));
}
const BIG = bigRows();
const BIG_CSV = Buffer.from(csvOf(BIG), 'utf8');
const BIG_SUMS = (() => {
  const e = { newSubscribed: 0, newUnsubscribed: 0, newSuppressed: 0 }, s = { newSubscribed: 0, newUnsubscribed: 0, skippedNoConsent: 0 };
  for (const r of BIG) {
    if (r.emailConsent === 'UNSUBSCRIBED') e.newUnsubscribed++; else if (/HARD_BOUNCE/.test(r.suppressions)) e.newSuppressed++; else e.newSubscribed++;
    if (r.smsConsent === 'SUBSCRIBED') s.newSubscribed++; else if (r.smsConsent === 'UNSUBSCRIBED') s.newUnsubscribed++; else s.skippedNoConsent++;
  }
  return { e, s };
})();
const n = x => x.toLocaleString('en-US');

// ── 1. Who has the tool ────────────────────────────────────────────────
await section('1. who has the tool', async () => {
  let { page, errs } = await open({ who: SU });
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !!document.querySelector('#ad-rail .ad-item[data-tool="contact-import"]:not(.ad-off)')), 'a superuser has Contact import in the rail');
  check(await page.evaluate(() => !!document.querySelector('#ad-side [data-ad-sub="bl"] .nav-item[data-ad-tool="contact-import"]')), "…and in Admin's sidebar, under Bargain Lane");
  check(await page.evaluate(() => adAllowed('contact-import')), '…and adAllowed lets them open it');
  await page.click('#ad-side [data-ad-group="bl"]');
  await page.click('#ad-side .nav-item[data-ad-tool="contact-import"]');
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !document.getElementById('cim-pane').hidden), '…and the sidebar row opens the tool');
  check((await calls(page, 'marketing-contacts-summary')).length === 1, '…which reads the summary once, before any dry run');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);

  ({ page, errs } = await open({ who: ADMIN }));
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !adAllowed('contact-import')), 'an admin who is not a superuser is not allowed the tool');
  check(await page.evaluate(() => { const b = document.querySelector('#ad-rail .ad-item[data-tool="contact-import"]'); return !!b && !b.getClientRects().length; }),
    "…its rail row is there but hidden from them");
  check(await page.evaluate(() => !document.querySelector('#ad-side .nav-item[data-ad-tool="contact-import"]')), "…and it is not in their sidebar");
  check(await page.evaluate(() => !!document.querySelector('#ad-side .nav-item[data-ad-tool="truck-emails"]')), '…(control: the sidebar is drawn, with the tools they DO have)');
  await page.evaluate(() => { try { adOpenTool('contact-import'); } catch (e) {} });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => document.getElementById('cim-pane').hidden), '…opening it by hand shows another tool');
  check(!(await page.evaluate(() => window.__cim.calls.some(c => /^marketing-/.test(c.action)))), '…and never asks the worker');

  ({ page } = await open({ who: SU, theme: 'dark', phone: true }));
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !!document.querySelector('#ad-rail .ad-item[data-tool="contact-import"]').getClientRects().length), "on a phone the superuser's rail lists it");
  await page.click('#ad-rail .ad-item[data-tool="contact-import"]');
  await page.waitForTimeout(300);
  check(await page.evaluate(() => !document.getElementById('cim-pane').hidden), '…and tapping it opens the tool');
});

// ── 2. The parser, through the real file input ─────────────────────────
await section('2. parsing', async () => {
  const { page, errs } = await open({ who: SU });
  await openTool(page);
  check(await isDisabled(page, '#cim-dry') && await isDisabled(page, '#cim-import'), 'before a file, Dry run and Import are both off');
  const bytes = Buffer.from(HAND, 'utf8');
  check(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF, '(the file starts with a UTF-8 BOM)');
  await pick(page, 'klaviyo-profiles.csv', bytes);
  await waitInfo(page, /rows? read/);
  check(/3 rows read/.test(await text(page, '#cim-file-info')), `three rows read: the blank lines at the end are not rows (${await text(page, '#cim-file-info')})`);
  check(/No duplicates/.test(await text(page, '#cim-file-info')) && /3 rows to send, in 1 chunk/.test(await text(page, '#cim-file-info')), '…no duplicates, one chunk');
  check(new RegExp(`File ${sha(bytes).slice(0, 12)}`).test(await text(page, '#cim-file-info')), "…and the file's SHA-256 is shown, as the summary lists it");
  check(!(await isDisabled(page, '#cim-dry')) && await isDisabled(page, '#cim-import'), '🔑 Import stays off until a dry run; Dry run is on');
  await dryRun(page);
  const [p] = await calls(page, 'marketing-import-preview');
  eq(p && p.body.rows, HAND_ROWS('\r\n').map(ordered), '🔑 each row reaches the worker as its sixteen fields, trimmed, blank = "", quotes, commas and line breaks intact');
  check(p && p.body.fileSha256 === sha(bytes) && p.method === 'POST' && p.body.source === 'klaviyo' && p.body.chunkIndex === 0 && p.body.chunkCount === 1,
    '…in a POST with the file bytes\' SHA-256 (BOM and all), source klaviyo, chunk 0 of 1');
  eq(Object.keys(p.body).sort(), ['chunkCount', 'chunkIndex', 'fileSha256', 'rows', 'source'], '…and no totals on a dry run');
  check(p && Object.keys(p.body.rows[0]).length === 16, '…and only the sixteen columns: Organization, Profile Created On and City stay on the computer');

  // The same file with LF line endings and no BOM reads the same.
  const lf = Buffer.from(HAND.replace(/^﻿/, '').replace(/\r\n/g, '\n'), 'utf8');
  await pick(page, 'klaviyo-lf.csv', lf);
  await waitInfo(page, /klaviyo-lf\.csv: 3 rows read/);
  await dryRun(page);
  const p2 = (await calls(page, 'marketing-import-preview'))[1];
  eq(p2 && p2.body.rows, HAND_ROWS('\n').map(ordered), 'LF line endings and no BOM parse to the same rows');
  check(p2 && p2.body.fileSha256 === sha(lf), '…with that file\'s own fingerprint');
  eq(await page.evaluate(() => window.__cim.refused), [], 'the fake worker refused nothing');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 3. A missing column ────────────────────────────────────────────────
await section('3. missing column', async () => {
  const { page } = await open({ who: SU });
  await openTool(page);
  const cols = COLS.filter(c => c !== 'Email Suppressions Timestamp' && c !== 'sms_marketing_consent');
  await pick(page, 'short.csv', csvOf(BIG.slice(0, 5), cols));
  await waitInfo(page, /missing/);
  const t = await text(page, '#cim-file-info');
  check(/missing 2 columns the import needs: Email Suppressions Timestamp, sms_marketing_consent/.test(t) && /Nothing was read/.test(t), `the file is refused, naming both missing columns (${t})`);
  check(await isDisabled(page, '#cim-dry') && await isDisabled(page, '#cim-import'), '…Dry run and Import stay off');
  check(await page.$eval('#cim-file-info', n => n.classList.contains('err')), '…and it reads as an error');
  await page.evaluate(() => document.getElementById('cim-dry').click());
  await page.waitForTimeout(200);
  check(!(await calls(page, 'marketing-import-preview')).length, '…and nothing is sent');
  // A data row with one cell too many (a stray comma), after a row whose quoted field spans two lines: refused by the
  // line it is on, with none of its values.
  const odd = [{ ...BIG[0], emailMethodDetail: 'two\r\nlines' }, BIG[1], BIG[2]];
  const lines = csvOf(odd.slice(0, 2)) + csvOf([odd[2]]).split('\r\n')[1] + ',\r\n';
  await pick(page, 'uneven.csv', lines);
  await waitInfo(page, /number of cells/);
  const u = await text(page, '#cim-file-info');
  check(/^Line 5 of the file doesn't have the same number of cells as the header row/.test(u) && /Nothing was read/.test(u), `🔑 a row with a stray comma refuses the file, naming its line (${u})`);
  check(!/@|person|317555|First/.test(u), '…and none of its values');
  check(await isDisabled(page, '#cim-dry'), '…and Dry run stays off');
  check(!(await calls(page, 'marketing-import-preview')).length, '…and nothing is sent');
  // Control: the whole header is accepted.
  await pick(page, 'full.csv', csvOf(BIG.slice(0, 5)));
  await waitInfo(page, /5 rows read/);
  check(!(await isDisabled(page, '#cim-dry')), '(control: the full header is accepted and Dry run turns on)');
});

// ── 4. Duplicates ──────────────────────────────────────────────────────
await section('4. duplicates', async () => {
  const { page } = await open({ who: SU });
  await openTool(page);
  const D = [
    row({ id: 'r1', email: 'dup.a@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]', phone: '(317)555-0101', smsConsent: 'SUBSCRIBED' }),
    row({ id: 'r2', email: 'Dup.A@Example.com', emailConsent: 'UNSUBSCRIBED', suppressions: '[]', phone: '3175550101', smsConsent: 'UNSUBSCRIBED' }),
    row({ id: 'r3', email: 'dup.b@example.com', emailConsent: 'SUBSCRIBED', suppressions: '["HARD_BOUNCE"]', phone: '3175550102', smsConsent: 'SUBSCRIBED' }),
    row({ id: 'r4', email: 'DUP.B@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]' }),
    row({ id: 'r5', email: 'c@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]', phone: '+13175550103', smsConsent: 'UNSUBSCRIBED' }),
    row({ id: 'r6', email: 'd@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]', phone: '13175550103', smsConsent: 'SUBSCRIBED' }),
    row({ id: 'r7', email: 'e@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]' }),
    row({ id: 'r8', email: 'E@example.com', emailConsent: 'NEVER_SUBSCRIBED', suppressions: '[]', phone: '3175550104', smsConsent: 'SUBSCRIBED', smsMethod: 'TEXT' }),
    row({ id: 'r9', email: 'f@example.com', emailConsent: 'UNSUBSCRIBED', suppressions: '[]', phone: '555-0199', smsConsent: 'SUBSCRIBED' }),
    row({ id: 'r10', email: 'g@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]', phone: '555-0199', smsConsent: 'UNSUBSCRIBED' }),
    // The phone's own status decides the phone, not the email's: r11's opted-out EMAIL must not carry its subscribed TEXT
    // consent over r12's text opt-out.
    row({ id: 'r11', email: 'h@example.com', emailConsent: 'UNSUBSCRIBED', suppressions: '[]', phone: '3175550105', smsConsent: 'SUBSCRIBED' }),
    row({ id: 'r12', email: 'i@example.com', emailConsent: 'SUBSCRIBED', suppressions: '[]', phone: '(317)555-0105', smsConsent: 'UNSUBSCRIBED' }),
  ];
  await pick(page, 'dupes.csv', csvOf(D));
  await waitInfo(page, /rows read/);
  const t = await text(page, '#cim-file-info');
  check(/12 rows read/.test(t) && /Merged 3 emails and 3 phone numbers that appeared more than once, each keeping its most restrictive status/.test(t) && /10 rows to send/.test(t),
    `🔑 the merge is counted and shown (${t})`);
  await dryRun(page);
  const sent = (await calls(page, 'marketing-import-preview'))[0].body.rows;
  const blankSms = { phone: '', smsConsent: '', smsConsentAt: '', smsMethod: '', smsMethodDetail: '' };
  const blankEmail = { email: '', emailConsent: '', emailConsentAt: '', emailMethod: '', emailMethodDetail: '', doubleOptIn: '', suppressions: '', suppressionsAt: '' };
  eq(sent.map(r => r.id), ['r2', 'r3', 'r5', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12'], 'the rows sent, in file order');
  eq(sent[0], ordered(D[1]), 'same email in another case + same phone in another format: ONE row, the opted-out email and the opted-out phone');
  eq(sent[1], ordered(D[2]), 'suppressed beats subscribed for the same email');
  eq([sent[2].phone, sent[2].smsConsent], ['+13175550103', 'UNSUBSCRIBED'], 'two people sharing a phone: the phone goes once, opted out');
  eq(sent[3], ordered({ ...D[5], ...blankSms }), '…and the other person is still imported, by email, without the phone');
  eq(sent[4], ordered(D[6]), 'the row that kept the email keeps its own (empty) text side');
  eq(sent[5], ordered({ ...D[7], ...blankEmail }),
    "🔑 a never-subscribed duplicate's text consent goes as its OWN row: its own Klaviyo ID, every email field blank");
  eq([sent[6].phone, sent[7].phone], ['555-0199', '555-0199'], '(control: a phone the worker cannot use is not a merge key)');
  eq([[sent[8].emailConsent, sent[8].phone, sent[8].smsConsent], [sent[9].emailConsent, sent[9].phone, sent[9].smsConsent]],
    [['UNSUBSCRIBED', '', ''], ['SUBSCRIBED', '(317)555-0105', 'UNSUBSCRIBED']], "🔑 a phone keeps its own most restrictive status (the text opt-out), whatever the emails' statuses");
  eq(await page.evaluate(() => window.__cim.refused), [], '…and the merged rows are still exactly the sixteen fields (nothing refused)');
});

// ── 4b. The merge never hides a value the worker would refuse ─────────
await section('4b. merge keeps what the worker refuses', async () => {
  const { page } = await open({ who: SU });
  await openTool(page);
  const at = { emailConsentAt: '2025-06-01 10:00:00 EDT', suppressions: '[]', suppressionsAt: '[]' };
  const cases = [
    ['an unknown suppression reason', [row({ id: 'x1', email: 'x@example.com', emailConsent: 'SUBSCRIBED', ...at }),
      row({ id: 'x2', email: 'X@example.com', emailConsent: 'SUBSCRIBED', ...at, suppressions: '["SOFT_BOUNCE"]', suppressionsAt: '["2025-07-01 10:00:00 EDT"]' })],
      ['Email Suppressions', 'SOFT_BOUNCE', '1'], 'x2'],
    ['a consent word in the wrong case', [row({ id: 'y1', email: 'y@example.com', emailConsent: 'SUBSCRIBED', ...at }),
      row({ id: 'y2', email: 'y@example.com', emailConsent: 'Unsubscribed', ...at })],
      ['Email Marketing Consent', '(not shown: not a status word)', '1'], 'y2'],
    ['an unknown text consent word on a shared phone', [row({ id: 'p1', email: 'p1@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '3175550111', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-06-02 10:00:00 EDT' }),
      row({ id: 'p2', email: 'p2@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '(317)555-0111', smsConsent: 'PENDING' })],
      ['sms_marketing_consent', 'PENDING', '1'], null],
    ['a suppressions cell that is not a list', [row({ id: 'z1', email: 'z@example.com', emailConsent: 'UNSUBSCRIBED', ...at }),
      row({ id: 'z2', email: 'Z@example.com', emailConsent: 'SUBSCRIBED', ...at, suppressions: 'HARD_BOUNCE' })],
      ['Email Suppressions', '(not a JSON list)', '1'], 'z2'],
  ];
  for (const [what, rows, want, sentId] of cases) {
    const n0 = (await calls(page, 'marketing-import-preview')).length;
    await pick(page, `${sentId || 'phone'}.csv`, csvOf(rows));
    await waitInfo(page, /rows read/);
    await dryRun(page);
    const sent = (await calls(page, 'marketing-import-preview'))[n0].body.rows;
    if (sentId) eq(sent.map(r => r.id), [sentId], `${what}: the row holding it is the one sent`);
    else eq(sent.map(r => [r.id, r.phone, r.smsConsent]), [['p1', '', ''], ['p2', '(317)555-0111', 'PENDING']], `${what}: the phone goes with the unknown word`);
    eq(await page.$$eval('#cim-unknown tbody tr', rs => rs.map(r => [...r.children].map(td => td.textContent))), [want], `🔑 ${what}: the dry run shows it`);
    check(await isDisabled(page, '#cim-import'), `🔑 ${what}: Import stays blocked`);
  }
  // A text word the worker doesn't know, on a row that loses its email and has no usable phone, still goes.
  await pick(page, 'nophone.csv', csvOf([row({ id: 'w1', email: 'w@example.com', emailConsent: 'SUBSCRIBED', ...at, smsConsent: 'MAYBE' }),
    row({ id: 'w0', email: 'W@example.com', emailConsent: 'UNSUBSCRIBED', ...at })]));
  await waitInfo(page, /rows read/);
  await dryRun(page);
  eq((await calls(page, 'marketing-import-preview')).at(-1).body.rows.map(r => [r.id, r.email, r.smsConsent]), [['w1', '', 'MAYBE'], ['w0', 'W@example.com', '']],
    "an unknown text word on a row that loses its email (and has no usable phone) is still sent, as its own row");
  check(await isDisabled(page, '#cim-import'), '…so Import stays blocked');
  // Never subscribed + a bounce outranks subscribed (plan §3.1).
  await pick(page, 'never-bounce.csv', csvOf([row({ id: 'n1', email: 'dup@example.com', emailConsent: 'SUBSCRIBED', ...at }),
    row({ id: 'n2', email: 'DUP@example.com', emailConsent: 'NEVER_SUBSCRIBED', suppressions: '["HARD_BOUNCE"]', suppressionsAt: '["2025-07-01 10:00:00 EDT"]' })]));
  await waitInfo(page, /rows read/);
  await dryRun(page);
  eq((await calls(page, 'marketing-import-preview')).at(-1).body.rows.map(r => r.id), ['n2'], '🔑 never subscribed with a hard bounce is sent as the suppressed row, over subscribed');
  // Phones: a +1 number must be a real North American one to be a merge key; another country's keeps 8–15 digits.
  await pick(page, 'phones.csv', csvOf([
    row({ id: 'f1', email: 'f1@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '+11235550100', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-06-02 10:00:00 EDT' }),
    row({ id: 'f2', email: 'f2@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '1235550100', smsConsent: 'UNSUBSCRIBED' }),
    row({ id: 'f3', email: 'f3@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '+442071234567', smsConsent: 'SUBSCRIBED', smsConsentAt: '2025-06-02 10:00:00 EDT' }),
    row({ id: 'f4', email: 'f4@example.com', emailConsent: 'SUBSCRIBED', ...at, phone: '+442071234567', smsConsent: 'UNSUBSCRIBED' }),
  ]));
  await waitInfo(page, /rows read/);
  check(/Merged 0 emails and 1 phone number/.test(await text(page, '#cim-file-info')), `🔑 only the valid number merges: area code 123 is not North American (${await text(page, '#cim-file-info')})`);
  await dryRun(page);
  eq((await calls(page, 'marketing-import-preview')).at(-1).body.rows.map(r => [r.id, r.phone]),
    [['f1', '+11235550100'], ['f2', '1235550100'], ['f3', ''], ['f4', '+442071234567']], '…and a UK number keeps the opt-out');
  eq(await page.evaluate(() => window.__cim.refused), [], 'every row is still exactly the sixteen fields (nothing refused)');
});

// ── 5. Chunks, totals, uiConfirm, import, summary ──────────────────────
await section('5. chunks, totals and the import', async () => {
  const { page, errs, dialogs } = await open({ who: SU });
  await openTool(page);
  check(/120/.test(await text(page, '#cim-now tr[data-k="email"]')) && /ticket 137/.test(await text(page, '#cim-now')), 'the summary is shown before a dry run');
  await pick(page, 'big.csv', BIG_CSV);
  await waitInfo(page, /1,201 rows read/);
  check(/1,201 rows to send, in 3 chunks/.test(await text(page, '#cim-file-info')), '1,201 rows: three chunks');
  check(await isDisabled(page, '#cim-import'), 'Import is off before the dry run');
  await page.evaluate(() => document.getElementById('cim-import').click());
  await page.waitForTimeout(150);
  check(!(await page.$(UIC)) && !(await calls(page, 'marketing-import')).length, '…and clicking it anyway does nothing');
  await dryRun(page);
  const pv = await calls(page, 'marketing-import-preview');
  eq(pv.map(c => [c.body.chunkIndex, c.body.chunkCount, c.body.rows.length]), [[0, 3, 500], [1, 3, 500], [2, 3, 201]], '🔑 500, 500, 201: chunk 0, 1, 2 of 3, in order');
  check(await page.evaluate(() => window.__cim.maxInflight) === 1, '…one at a time: no chunk is sent before the one before it is answered');
  check(pv.every(c => c.body.fileSha256 === sha(BIG_CSV) && c.body.source === 'klaviyo' && !('totals' in c.body)), '…all with the file\'s SHA-256 and no totals');
  eq(pv.flatMap(c => c.body.rows.map(r => r.id)), BIG.map(r => r.id), '…every row exactly once, in file order');
  check(pv.every(c => c.body.rows.every(r => JSON.stringify(Object.keys(r).sort()) === JSON.stringify([...KEYS].sort()) && Object.values(r).every(v => typeof v === 'string'))),
    '…every row exactly the sixteen fields, all text (the worker refuses any other key)');
  const T = await totals(page);
  eq([T['email.newSubscribed'], T['email.newUnsubscribed'], T['email.newSuppressed'], T['sms.newSubscribed'], T['sms.newUnsubscribed'], T['sms.skippedNoConsent']],
    [[n(BIG_SUMS.e.newSubscribed)], [n(BIG_SUMS.e.newUnsubscribed)], [n(BIG_SUMS.e.newSuppressed)], [n(BIG_SUMS.s.newSubscribed)], [n(BIG_SUMS.s.newUnsubscribed)], [n(BIG_SUMS.s.skippedNoConsent)]],
    "🔑 the three chunks' counts are summed");
  eq(Object.keys(T).length, 15, '…a row for each of the 9 email and 6 text counts');
  eq(await page.$$eval('#cim-totals tr.cim-sec th', ts => ts.map(t => t.textContent)), ['Email', 'Text messages'], '…under Email and Text messages');
  check(await page.$eval('#cim-totals tr[data-k="email.nowSuppressed"] td.cim-n', td => td.classList.contains('cim-zero')), '…a zero drawn as a zero (grey)');
  const align = await page.$$eval('#cim-totals tr[data-k="email.newSubscribed"] td', tds => tds.map(td => getComputedStyle(td).textAlign));
  eq(align, ['left', 'right'], 'labels sit left and figures right, as painted');
  check(/It wrote nothing/.test(await text(page, '#cim-totals-status')), 'the totals say the dry run wrote nothing');
  check(!(await isDisabled(page, '#cim-import')), '🔑 after a clean dry run Import is on');

  // uiConfirm, never confirm(): Cancel sends nothing.
  await page.click('#cim-import');
  await page.waitForSelector(UIC, { timeout: 3000 });
  const dlg = await text(page, UIC);
  check(/Import these contacts\?/.test(dlg) && new RegExp(`New, subscribed: ${n(BIG_SUMS.e.newSubscribed)}`).test(dlg)
    && new RegExp(`New, already opted out: ${n(BIG_SUMS.s.newUnsubscribed)}`).test(dlg) && /Import 1,201 rows from big\.csv/.test(dlg) && /running Import again is safe/.test(dlg),
    `🔑 Import asks first, in the Hub's own dialog, showing the totals (${dlg.slice(0, 120)}…)`);
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.act === 'cancel'), '…with Cancel focused, so Enter does not import');
  await page.click(`${UIC} button[data-act="cancel"]`);
  await page.waitForTimeout(200);
  check(!(await calls(page, 'marketing-import')).length, '…and Cancel sends nothing');
  const sum0 = (await calls(page, 'marketing-contacts-summary')).length;
  await importNow(page);
  const im = await calls(page, 'marketing-import');
  eq(im.map(c => [c.body.chunkIndex, c.body.chunkCount, c.body.rows.length, 'totals' in c.body]), [[0, 3, 500, true], [1, 3, 500, false], [2, 3, 201, false]],
    '🔑 the import sends the same three chunks in order, with totals on chunk 0 only');
  eq(im.map(c => c.body.rows), pv.map(c => c.body.rows), '…the very rows the dry run sent');
  const tot = im[0].body.totals;
  check(tot && tot.email.newSubscribed === BIG_SUMS.e.newSubscribed && tot.sms.newUnsubscribed === BIG_SUMS.s.newUnsubscribed && Object.keys(tot.email).length === 9 && Object.keys(tot.sms).length === 6,
    `…and the totals are the dry run's (${JSON.stringify(tot).slice(0, 90)}…)`);
  check(await page.evaluate(() => window.__cim.maxInflight) === 1, '…one at a time');
  check(dialogs.length === 0, `no native confirm() or alert() (${dialogs.join(', ')})`);
  eq(await page.evaluate(() => window.__cim.refused), [], 'the fake worker, which refuses what the real one refuses, refused nothing');
  await page.waitForFunction(n0 => window.__cim.calls.filter(c => c.action === 'marketing-contacts-summary').length > n0, sum0, { timeout: 3000 });
  await page.waitForFunction(() => /klaviyo/.test(document.getElementById('cim-now').textContent), null, { timeout: 3000 });
  check(new RegExp(n(120 + BIG_SUMS.e.newSubscribed)).test(await text(page, '#cim-now tr[data-k="email"]')), '🔑 after the import the summary is read again and shows the new counts');
  check(/klaviyo/.test(await text(page, '#cim-now')) && new RegExp(sha(BIG_CSV).slice(0, 12)).test(await text(page, '#cim-now')), '…with the import listed by its file fingerprint');
  const T2 = await totals(page);
  eq(T2['email.newSubscribed'], [n(BIG_SUMS.e.newSubscribed), n(BIG_SUMS.e.newSubscribed)], 'the totals gain an Imported column');
  check(!(await page.$('#cim-totals td.cim-diff')), '…with no amber cell when the import matched the dry run');
  check(/Import finished: 3 chunks/.test(await text(page, '#cim-msg')), 'and it says it finished');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 6. Unknown values block Import, as text ────────────────────────────
const HOSTILE = '<img src=x onerror="window.__xss=1">\'"';
const UNKNOWN_CSV = csvOf(bigRows(600, i => i === 3 || i === 550 ? { emailConsent: 'PENDING' } : i === 10 ? { smsConsent: HOSTILE }
  : i === 20 ? { emailConsentAt: '' } : {}));
await section('6. unknown values', async () => {
  const { page } = await open({ who: SU });
  // The worker never echoes free text as an unknown value (it sends a placeholder), so hostile text reaches this page
  // through what it does echo: the summary's sources and who started an import, and the file's own name.
  await page.evaluate((h) => { const d = window.__cim.db; d.bySource[h] = 2;
    d.imports.push({ file: 'abcdef012345', source: h, startedBy: h, startedAt: h, finishedAt: null }); }, HOSTILE);
  await openTool(page);
  check((await text(page, '#cim-now')).includes(HOSTILE.replace(/\s+/g, ' ')), 'hostile text from the summary is painted as text');
  await pick(page, `x${HOSTILE}.csv`, UNKNOWN_CSV);
  await waitInfo(page, /600 rows read/);
  await dryRun(page);
  check((await calls(page, 'marketing-import-preview')).length === 2, 'the dry run still reads every chunk');
  const rows = await page.$$eval('#cim-unknown tbody tr', rs => rs.map(r => [...r.children].map(td => td.textContent)));
  eq(rows, [['Email Marketing Consent', 'PENDING', '2'], ['sms_marketing_consent', '(not shown: not a status word)', '1'], ['Email Marketing Consent Timestamp', '(blank)', '1']],
    '🔑 each unknown value: its column, the value (free text only as the worker\'s placeholder), and its rows summed over both chunks; a blank consent time reads "(blank)"');
  check((await text(page, '#cim-totals-status')).includes(`x${HOSTILE}.csv`.replace(/\s+/g, ' ')), 'a hostile file name is painted as text');
  check(/\(blank\) is an empty cell where the import needs a value/.test(await text(page, '#cim-unknown')), '…and the note says what (blank) means');
  check(await page.evaluate(() => !document.querySelector('#cim-pane img') && window.__xss === undefined
    && ![...document.querySelectorAll('#cim-unknown *, #cim-totals *, #cim-totals-status *, #cim-now *')].some(e => [...e.attributes].some(a => /^on/i.test(a.name)))), '…no element, no handler, nothing ran');
  check(await isDisabled(page, '#cim-import'), '🔑 and Import stays off');
  check(/Import is off/.test(await text(page, '#cim-unknown')) && /Import stays off/.test(await text(page, '#cim-msg')), '…saying why');
  await page.evaluate(() => document.getElementById('cim-import').click());
  await page.waitForTimeout(150);
  check(!(await page.$(UIC)) && !(await calls(page, 'marketing-import')).length, '…and clicking it anyway sends nothing');
  // Control in the same run: a clean file turns Import on.
  await pick(page, 'clean.csv', csvOf(bigRows(600)));
  await waitInfo(page, /clean\.csv: 600 rows read/);
  check(await page.$eval('#cim-totals-panel', p => p.hidden) && await isDisabled(page, '#cim-import'), 'a new file clears the last dry run and turns Import off');
  await dryRun(page);
  check(!(await isDisabled(page, '#cim-import')) && !(await page.$('#cim-unknown table')), '(control: a file with no unknown values is not blocked)');
});

// ── 7. A chunk that fails ──────────────────────────────────────────────
await section('7. a failed chunk', async () => {
  const { page } = await open({ who: SU });
  await openTool(page);
  await pick(page, 'big.csv', BIG_CSV);
  await waitInfo(page, /1,201 rows read/);
  await dryRun(page);
  await page.evaluate(() => { window.__cim.fail = (a, body) => a === 'marketing-import' && body.chunkIndex === 1 ? 'network' : null; });
  const sum0 = (await calls(page, 'marketing-contacts-summary')).length;
  await importNow(page);
  const im = await calls(page, 'marketing-import');
  eq(im.map(c => c.body.chunkIndex), [0, 1], '🔑 the import stops at the chunk that failed: chunk 2 is never sent');
  const m = await text(page, '#cim-msg');
  check(/stopped at chunk 2 of 3/.test(m) && /No answer from the Hub's server/.test(m) && /The 1 chunk before it was imported/.test(m) && /Running Import again is safe/.test(m),
    `🔑 it says where, why, and that running Import again is safe (${m})`);
  check(await page.$eval('#cim-msg', n => n.classList.contains('err')), '…as an error');
  check(!(await isDisabled(page, '#cim-import')), '…and Import is on again');
  check(/stopped after 1 of 3 chunks/.test(await text(page, '#cim-totals-status')), '…the totals say the import is partial');
  check(!!(await page.$('#cim-totals td.cim-diff')), '…and the import\'s counts that differ from the dry run are amber');
  await page.waitForFunction(n0 => window.__cim.calls.filter(c => c.action === 'marketing-contacts-summary').length > n0, sum0, { timeout: 3000 });
  check(true, '…and the summary is read again after it stopped');
  await page.evaluate(() => { window.__cim.fail = null; });
  await importNow(page);
  eq((await calls(page, 'marketing-import')).map(c => c.body.chunkIndex), [0, 1, 0, 1, 2], 'running Import again sends every chunk again, from the first');
  eq((await calls(page, 'marketing-import')).map(c => 'totals' in c.body), [true, false, true, false, false], '…with totals on its first chunk again, and only there');
  eq(await page.evaluate(() => window.__cim.refused), [], '…and the fake worker refused nothing');
  // A failed dry run keeps Import off.
  await page.evaluate(() => { window.__cim.fail = (a, body) => a === 'marketing-import-preview' && body.chunkIndex === 2 ? { status: 503, body: { error: 'Database unavailable' } } : null; });
  await dryRun(page);
  check(/dry run stopped at chunk 3 of 3/.test(await text(page, '#cim-msg')) && /Nothing was written/.test(await text(page, '#cim-msg')), 'a dry run that stops says so');
  check(await isDisabled(page, '#cim-import'), '🔑 and an incomplete dry run never turns Import on');
});

// ── 8. The worker's refusals in plain words ────────────────────────────
await section('8. refusals in plain words', async () => {
  const { page } = await open({ who: SU });
  await page.evaluate(() => { window.__cim.fail = (a) => a === 'marketing-contacts-summary' ? { status: 503, body: { error: "Contact import isn't set up on the server yet: migration-112 has not run.", code: 'NOT_MIGRATED' } } : null; });
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.evaluate(() => adOpenTool('contact-import'));
  await page.waitForFunction(() => /Couldn't load/.test(document.getElementById('cim-now').textContent), null, { timeout: 4000 });
  check(/isn't set up for contacts yet/.test(await text(page, '#cim-now')), `NOT_MIGRATED on the summary (${await text(page, '#cim-now')})`);
  await pick(page, 'small.csv', csvOf(BIG.slice(0, 20)));
  await waitInfo(page, /20 rows read/);
  const cases = [
    [{ status: 403, body: { error: 'Forbidden', code: 'SESSION_ONLY' } }, /aren't signed in to the Hub/],
    [{ status: 403, body: { error: 'Forbidden', code: 'SUPERUSER_ONLY' } }, /Only a superuser can import contacts/],
    [{ status: 503, body: { error: "Contact import isn't set up on the server yet: migration-112 has not run.", code: 'NOT_MIGRATED' } }, /isn't set up for contacts yet/],
    [{ status: 503, body: { error: 'TICKETS_SIGNING_KEY is not set: it signs every new contact\'s unsubscribe link.', code: 'NOT_CONFIGURED' } }, /missing the key that signs each contact's unsubscribe link/],
    ['network', /No answer from the Hub's server/],
  ];
  for (const [f, re] of cases) {
    await page.evaluate((f) => { window.__cim.fail = (a) => a === 'marketing-import-preview' ? f : null; }, f);
    await dryRun(page);
    const m = await text(page, '#cim-msg');
    check(re.test(m) && !/\{|undefined|\[object/.test(m), `${f.body ? f.body.code : f}: ${m}`);
    check(await isDisabled(page, '#cim-import'), `…${f.body ? f.body.code : f} leaves Import off`);
  }
  // UNKNOWN_VALUES from the import itself (the worker found something the dry run did not): refused, listed, Import off.
  await page.evaluate(() => { window.__cim.fail = null; });
  await dryRun(page);
  check(!(await isDisabled(page, '#cim-import')), '(control: a clean dry run turns Import on)');
  await page.evaluate(h => { window.__hostile = h; }, HOSTILE);
  await page.evaluate(() => { window.__cim.fail = (a, body) => a === 'marketing-import' ? { status: 422, body: { ok: false, code: 'UNKNOWN_VALUES', error: "This chunk has values the import doesn't know. Nothing was written.", chunkIndex: body.chunkIndex, unknown: [{ field: 'doubleOptIn', value: 'Maybe', count: 4 }, { field: 'smsMethod', value: window.__hostile, count: 1 }] } } : null; });
  await importNow(page);
  check(/values the import doesn't know/.test(await text(page, '#cim-msg')), `UNKNOWN_VALUES from the import: ${await text(page, '#cim-msg')}`);
  eq(await page.$$eval('#cim-unknown tbody tr', rs => rs.map(r => [...r.children].map(td => td.textContent))),
    [['Email Marketing Double Opted In', 'Maybe', '4'], ['SMS Marketing Consent Method', HOSTILE, '1']], '…the refused values are listed, as text whatever the server sends');
  check(await page.evaluate(() => !document.querySelector('#cim-pane img') && window.__xss === undefined), '…a hostile one included: no element, nothing ran');
  check(await isDisabled(page, '#cim-import'), '…and Import is off until a new dry run');
});

// ── 9. Every theme: contrast, console, width ───────────────────────────
for (const [theme, phone] of [['light', false], ['dark', false], ['oled', false], ['light', true], ['dark', true]]) {
  const tag = theme + (phone ? ', phone' : '');
  await section(`9. ${tag}`, async () => {
    const { page, errs, consoleErrs } = await open({ who: SU, theme, phone });
    await openTool(page);
    await contrast(page, '#cim-pane .ad-h2', 'title', tag);
    await contrast(page, '#cim-pane .ad-lede', 'lede', tag);
    await contrast(page, '#cim-now th', 'summary: header', tag);
    await contrast(page, '#cim-now td:not(.cim-zero)', 'summary: cells', tag);
    await contrast(page, '#cim-now td.cim-zero', 'summary: zero / dash', tag);
    await contrast(page, '#cim-now .cim-line', 'summary: source line', tag);
    await contrast(page, '#cim-file-info', 'file: prompt', tag);
    await pick(page, 'big.csv', BIG_CSV);
    await waitInfo(page, /1,201 rows read/);
    await contrast(page, '#cim-file-info', 'file: rows read', tag);
    await dryRun(page);
    await page.evaluate(() => { window.__cim.fail = (a, body) => a === 'marketing-import' && body.chunkIndex === 2 ? { status: 503, body: { error: 'Database unavailable' } } : null; });
    await importNow(page);
    check(/import stopped/.test(await text(page, '#cim-msg')), `[${tag}] (the import stopped at chunk 3, so the Imported column differs)`);
    await page.waitForTimeout(350);   // the bar's width transition, then paint
    await contrast(page, '#cim-totals thead th', 'totals: header', tag);
    await contrast(page, '#cim-totals tr.cim-sec th', 'totals: section', tag);
    await contrast(page, '#cim-totals td.cim-l', 'totals: labels', tag);
    await contrast(page, '#cim-totals td.cim-n:not(.cim-zero):not(.cim-diff)', 'totals: counts', tag);
    await contrast(page, '#cim-totals td.cim-zero', 'totals: zeros', tag);
    await contrast(page, '#cim-totals td.cim-diff', 'totals: import differs (amber)', tag);
    await contrast(page, '#cim-totals-status', 'totals: status line', tag);
    await contrast(page, '#cim-totals-panel .cim-legend > span', 'legend', tag);
    await contrast(page, '#cim-totals-panel .cim-sw', 'legend swatches', tag);
    await contrast(page, '#cim-progress .ad-note', 'progress line', tag);
    await contrast(page, '#cim-msg', 'error line', tag);
    await page.evaluate(() => { window.__cim.fail = null; });
    await importNow(page);
    await contrast(page, '#cim-msg', 'finished line', tag);
    await page.waitForFunction(() => /klaviyo/.test(document.getElementById('cim-now').textContent), null, { timeout: 3000 });
    await contrast(page, '#cim-now tbody td', 'summary: imports list', tag);
    await shot(page, `contact-import-${theme}${phone ? '-phone' : ''}`);
    await pick(page, 'unknown.csv', UNKNOWN_CSV);
    await waitInfo(page, /600 rows read/);
    await dryRun(page);
    await contrast(page, '#cim-unknown p', 'unknown: note', tag);
    await contrast(page, '#cim-unknown th', 'unknown: header', tag);
    await contrast(page, '#cim-unknown td', 'unknown: cells', tag);
    await contrast(page, '#cim-pane .cim-bad p b', 'unknown: "Import is off"', tag);
    if (phone) check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${tag}] nothing is wider than the phone`);
    check(!errs.length, `[${tag}] no page errors (${errs.slice(0, 2).join(' | ')})`);
    check(!consoleErrs.length, `[${tag}] no console errors (${consoleErrs.slice(0, 2).join(' | ')})`);
  });
}

// ── 10. Privacy ────────────────────────────────────────────────────────
await section('10. privacy', async () => {
  const { page, logs } = await open({ who: SU });
  await openTool(page);
  await pick(page, 'big.csv', BIG_CSV);
  await waitInfo(page, /1,201 rows read/);
  await dryRun(page);
  await importNow(page);
  const leak = s => /person\d{4}@example\.com|317555\d{4}|First\d+|01K\d{5}/.test(s);
  check(!logs.some(leak), `no row reaches the console (${logs.filter(leak).slice(0, 1)})`);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  check(!leak(stored), '…or local or session storage');
  const urls = await page.evaluate(() => window.__cim.calls.filter(c => /^marketing-/.test(c.action)).map(c => c.url));
  check(urls.length && urls.every(u => /^https:\/\/api\.retjghub\.com\/\?action=marketing-[a-z-]+$/.test(u)), `…or a URL: the query is the action alone (${urls[0]})`);
  const dbs = await page.evaluate(async () => (indexedDB.databases ? (await indexedDB.databases()).map(d => d.name) : []));
  check(!dbs.some(d => /cim|contact|klaviyo|import/i.test(d || '')), `…and no IndexedDB of its own (${dbs.join(', ')})`);
});

await b.close();
srv.close();
if (measured.length) console.log('Painted contrast (lowest over every match):\n  ' + measured.join('\n  '));
const bad = results.filter(r => !r[0]);
for (const [okk, m] of results) if (!okk) console.log('  FAIL ' + m);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
