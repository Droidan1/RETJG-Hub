// Problem Reports (Brian, 2026-12-07; plan docs/plans/problem-reports.md), driven in a REAL BROWSER against a
// stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-problem-reports.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-problem-reports.mjs proves the worker: who may write and read, the limits, the purge. This proves the page:
// what hubLog records and sends (and what it never sends), Sign Studio's and the stickers' failures, Report a problem
// on a phone and a desktop, and the Admin list in both themes.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is missing or empty. Run `bash scripts/build.sh < /dev/null` first.\n');
  process.exit(2);
}
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const fail = new Set();   // paths this server answers 404 for, as a missing file would be
const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/') p = '/index.html';   // the installed app opens at "/", as start_url "./" does
  const f = path.join(root, p);
  if (fail.has(p) || !f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  // ?inject=…: the page with one more script of its own at the end, parsed like the real ones, so an error in it
  // carries the page's address and a line, as the main script's do. (A script Playwright adds has no address.)
  const inject = INJECT[new URL(q.url, 'http://x').searchParams.get('inject')];
  if (inject && p === '/index.html') return s.end(fs.readFileSync(f, 'utf8').replace('</body>', `<script>${inject}</script></body>`));
  fs.createReadStream(f).pipe(s);
});
const INJECT = {
  loc: 'setTimeout(function () { throw new TypeError("loc boom"); }, 1500); setTimeout(function () { Promise.reject(new RangeError("rej boom")); }, 1500);',
  wire: 'setTimeout(function () { throw new Error("over the wire"); }, 1500);',
  fn: 'function namedBoom() { throw new TypeError("fn boom"); } setTimeout(namedBoom, 1500);',
  // An anonymous callback, and a message that runs onto a second line holding an address: no name from either.
  fn2: 'setTimeout(function () { [1].forEach(function () { throw new Error("Sign-in failed for\\njane.doe@example.com"); }); }, 1500);',
};
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const VERSION = (fs.readFileSync(path.join(root, 'sw.js'), 'utf8').match(/const CACHE_NAME = '([^']+)'/) || [])[1];

let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

// ── The fake worker, inside the page. Every call is logged; problem-report bodies are kept to read back. ──
function mocks({ who, dark }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  window.__calls = []; window.__reports = []; window.__answers = {}; window.__reportAnswer = { status: 200, body: { ok: true } };
  window.__list = { ok: true, range: '7d', reports: [], people: [] }; window.__zebra = { available: 'none', write: 200 };
  const J = (x, status = 200, cl = false) => {
    const t = JSON.stringify(x);
    return new Response(t, { status, headers: Object.assign({ 'content-type': 'application/json' }, cl ? { 'content-length': String(new TextEncoder().encode(t).length) } : {}) });
  };
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (s.startsWith('http://127.0.0.1:9100/')) {
      const z = window.__zebra;
      if (s.endsWith('/available')) {
        if (z.available === 'throw') throw new TypeError('Failed to fetch');
        return J(z.available === 'one' ? { printer: [{ uid: 'zp1', name: 'ZD421' }] } : { printer: [] });
      }
      return new Response('', { status: z.write });
    }
    if (!s.startsWith('https://')) return real(u, o);   // the page's own files (fonts, jsPDF) from this server
    const url = new URL(s), action = url.searchParams.get('action') || '';
    // The order of these two survives the reload that signing out does.
    if (action === 'problem-report' || action === 'auth-logout') { try { sessionStorage.setItem('__order', (sessionStorage.getItem('__order') || '') + action + ','); } catch (e) {} }
    window.__calls.push({ action, method: (o.method || 'GET').toUpperCase(), q: url.search });
    if (action === 'problem-report') {
      const a = window.__reportAnswer;
      if (a === 'throw') throw new TypeError('Failed to fetch');
      try { window.__reports.push(JSON.parse(o.body)); } catch (e) { window.__reports.push({ unreadable: String(o.body) }); }
      return J(a.body, a.status);
    }
    if (action === 'auth-me') { window.__authed = true; return J(who); }
    if (action === 'problem-reports') { window.__lastList = url.search; return J(window.__list); }
    if (action === 'problem-kind-mute') { (window.__mutes = window.__mutes || []).push(JSON.parse(o.body || '{}')); return J({ ok: true }); }
    const a = window.__answers[action];
    if (a) {
      if (a.hold) await new Promise((r, j) => {
        const t = setTimeout(r, a.hold);
        if (o.signal) o.signal.addEventListener('abort', () => { clearTimeout(t); j(o.signal.reason || new DOMException('The user aborted a request.', 'AbortError')); });
      });
      if (a.throw) throw new TypeError('Failed to fetch');
      return J(a.body || {}, a.status || 200, !!a.cl);
    }
    return J({ ok: false, error: 'not in this harness' }, 404);
  };
}
const USER = (role, extra = {}) => ({ authenticated: true, email: `${role}@example.com`, name: 'Alex M', role, stores: ['BL1', 'BL4'], pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }], ...extra });
const ROLES = {
  manager: USER('manager'),
  superuser: USER('superuser', { email: 'brian@example.com', name: 'Brian', stores: null }),
  associate: USER('staff', { associate: true, stores: ['BL1'], pages: { 'merch-signs': 'edit', 'bin-dump': 'edit' } }),
  admin: USER('admin', { stores: null }),
  signedOut: { authenticated: false },
};

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open(role = 'manager', { dark = false, phone = false, before = null, at = '/index.html' } = {}) {
  const ctx = await b.newContext(Object.assign({ timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' },
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 900 } }));
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { who: ROLES[role], dark });
  if (before) await page.addInitScript(before);
  await page.goto(ORIGIN + at, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__authed && typeof window.navigateToPage === 'function', null, { timeout: 10000 });
  await page.waitForTimeout(700);
  return { ctx, page, errs };
}
// SECTIONS=2b,4 runs only those.
const ONLY = (process.env.SECTIONS || '').split(',').filter(Boolean);
async function section(name, fn) {
  if (ONLY.length && !ONLY.includes(name.split('.')[0])) return;
  try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const flush = async page => { await page.evaluate(() => window.hubLog.flush()); await page.waitForTimeout(250); };
const reports = page => page.evaluate(() => window.__reports);
// Every step in a list of reports, newest report's list being the longest.
const sm0 = rs => rs.reduce((a, r) => ((r.steps || []).length > a.length ? r.steps : a), []).map(s => s.m);
const throwLater = (page, msg, Ctor = 'Error') => page.evaluate(([m, C]) => { setTimeout(() => { throw new window[C](m); }, 0); }, [msg, Ctor]).then(() => page.waitForTimeout(60));
const api = (page, q, opts) => page.evaluate(([q, opts]) => fetch('https://api.retjghub.com/' + q, Object.assign({ credentials: 'include' }, opts || {}))
  .then(r => r.status, e => e.name), [q, opts]);

// ── 0. Order: hubLog runs before every other script ───────────────────────
await section('0. order', async () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const hub = html.indexOf('<script id="hub-log">'), sign = html.indexOf('<script id="sign-render">'), main = html.indexOf('const WORKER_BASE');
  check(hub > 0 && hub < sign && sign < main, 'the hub-log script comes before sign-render and the main script');
  const hubSrc = html.slice(hub, html.indexOf('</script>', hub));
  const ver = (hubSrc.match(/HUB_VERSION = '([^']+)'/) || [])[1];
  eq(ver, VERSION, 'HUB_VERSION matches sw.js CACHE_NAME');
});

// ── 1. A crash at startup, before sign-in is known, is still reported ─────
await section('1. startup crash', async () => {
  const before = () => { Object.defineProperty(window, 'SignRender', { configurable: true, get() { return undefined; }, set() { throw new Error('boom in sign-render'); } }); };
  const { page } = await open('manager', { before });
  await flush(page);
  const r = (await reports(page)).filter(x => x.kind === 'error' && /boom in sign-render/.test(x.message));
  eq(r.length, 1, 'the crash inside the sign-render script is reported once');
});

// ── 2. An error: what a report carries, scrubbed ──────────────────────────
await section('2. error report', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => window.navigateToPage('settings'));
  await page.waitForTimeout(200);
  await throwLater(page, 'cannot read x of 4417 for sam@example.com at "sentence quoted here" costing $12.50', 'TypeError');
  await flush(page);
  const rs = await reports(page);
  eq(rs.length, 1, 'one report');
  const r = rs[0] || {};
  eq([r.kind, r.page, r.count, r.appVersion], ['error', 'settings', 1, VERSION], 'kind, page, count, app version');
  check(/^TypeError: /.test(r.message || ''), `message starts with the error's name (${r.message})`);
  check(!/4417|sam@example\.com|sentence quoted here|12\.50/.test(r.message || ''), `digits, emails, quoted text and amounts are masked (${r.message})`);
  const d = r.device || {};
  check(d.ua && /^\d+x\d+$/.test(d.screen) && /^\d+x\d+$/.test(d.window) && typeof d.standalone === 'boolean' && d.online === true && d.theme === 'light', `device: ${JSON.stringify(d)}`);
  check((r.steps || []).some(s => s.m === 'page settings'), 'the steps include the page opened before it');
});

// ── 2b. Where: file and line, at "/" (the installed app's address), for an error and a rejection ──
await section('2b. location', async () => {
  const { page } = await open('manager', { at: '/?inject=loc' });
  await page.waitForTimeout(1200);
  await flush(page);
  const m = (await reports(page)).map(r => r.message);
  check(m.some(x => /^TypeError: loc boom @ index\.html:\d+$/.test(x)), `an error names index.html and its line (${JSON.stringify(m)})`);
  check(m.some(x => /^RangeError: rej boom @ index\.html:\d+$/.test(x)), `…and so does a rejection, from its stack (${JSON.stringify(m)})`);
});

// ── 3. Collapsing and the hourly cap ──────────────────────────────────────
await section('3. collapse and cap', async () => {
  const { page } = await open('manager');
  await throwLater(page, 'same thing broke');
  await throwLater(page, 'same thing broke');
  await flush(page);
  const one = await reports(page);
  eq([one.length, one[0] && one[0].count], [1, 2], 'the same error twice → one report, count 2');
  for (let i = 0; i < 12; i++) await throwLater(page, 'different thing ' + 'abcdefghijkl'[i]);
  await flush(page);
  eq((await reports(page)).length, 10, '12 more different errors → 10 reports in the hour, in all');
});

// ── 4. Server calls ───────────────────────────────────────────────────────
await section('4. server calls', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => Object.assign(window.__answers, {
    t500: { status: 500, body: { error: 'D1 exploded' } }, t403: { status: 403, body: { error: 'Forbidden', code: 'NEED_PAGE_EDIT' } },
    t401: { status: 401, body: { error: 'Unauthorized' } }, t404: { status: 404 }, tdrop: { throw: true }, tslow: { hold: 2000 },
    twrite: { status: 403, body: { error: 'Forbidden', code: 'NEED_PAGE_EDIT' } }, ttime: { hold: 2000 }, thide: { hold: 400, throw: true },
  }));
  await page.waitForTimeout(3200);   // nothing tapped for 3 s: what follows is background
  eq(await api(page, '?action=t403&store=BL1'), 403, 'background 403 answered');
  await api(page, '?action=t500&store=BL1&secret=xyz');
  await api(page, '?action=t401'); await api(page, '?action=t404');
  eq(await api(page, '?action=tdrop'), 'TypeError', 'a dropped connection still throws to the caller');
  eq(await page.evaluate(() => { const c = new AbortController(); const p = fetch('https://api.retjghub.com/?action=tslow', { signal: c.signal }).then(() => 'ok', e => e.name); c.abort(); return p; }), 'AbortError', 'an aborted call still rejects with AbortError');
  await api(page, '?history_d1=true&store=BL1&from=2025-01-01'); await api(page, '?mystery=1&store=BL1');
  eq(await api(page, '?action=twrite', { method: 'POST', body: '{}' }), 403, 'a refused write, in the background');
  eq(await page.evaluate(() => { const c = new AbortController(); const p = fetch('https://api.retjghub.com/?action=ttime', { signal: c.signal }).then(() => 'ok', e => e.name);
    setTimeout(() => c.abort(new DOMException('The read timed out', 'TimeoutError')), 50); return p; }), 'TimeoutError', 'a read that times out rejects with TimeoutError');
  // The app is put away while a call is running (an iPhone suspends it): its failure is not the Hub's.
  const hid = page.evaluate(() => fetch('https://api.retjghub.com/?action=thide').then(() => 'ok', e => e.name));
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(100);
  await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });
  eq(await hid, 'TypeError', 'the interrupted call still fails to its caller');
  await page.mouse.click(640, 5);   // a tap…
  await api(page, '?action=t403&store=BL4');   // …then a refusal: the "it won't let me" case
  await flush(page);
  const rs = await reports(page);
  eq(rs.map(r => [r.kind, r.message]).sort(), [['server', 't403 → 403 NEED_PAGE_EDIT'], ['server', 't500 → 500'], ['server', 'tdrop → no response'],
    ['server', 'ttime → timed out'], ['server', 'twrite → 403 NEED_PAGE_EDIT']],
    'reported: the 500, the dropped call, the timeout, a refused write, and a 403 after a tap; not a background GET 403, 401, 404, a cancelled call, or one interrupted by the app going to the background');
  check(sm0(rs).some(m => /^thide → no response/.test(m)), 'the interrupted call is a step');
  const sm = sm0(rs);
  check(sm.some(m => /^t401 → 401/.test(m)) && sm.some(m => /^t404 → 404/.test(m)) && sm.some(m => /^tslow → cancelled/.test(m)) && sm.some(m => /^t403 → 403/.test(m)),
    `the others are steps: ${JSON.stringify(sm)}`);
  check(sm.some(m => /^history → 404/.test(m)) && sm.some(m => /^other → 404/.test(m)), 'calls with no action get a fixed label (history, other)');
  const blob = JSON.stringify(rs);
  check(!/[?=&]/.test(rs.map(r => r.message).join('') + sm.join('')) && !/xyz|BL4|2025-01-01/.test(blob), 'no address detail (?, =, &, values) in any message or step');
  check(!/D1 exploded/.test(blob), "the server's error text is not stored");
  check(!(await page.evaluate(() => window.__calls.some(c => c.action === 'problem-report' && c.method !== 'POST'))), 'reports are POSTs');
});

// ── 5. Offline: held, then sent once ──────────────────────────────────────
await section('5. offline', async () => {
  const { ctx, page } = await open('manager');
  await ctx.setOffline(true);
  await page.waitForTimeout(100);
  await throwLater(page, 'broke while offline');
  await flush(page);
  eq((await reports(page)).length, 0, 'nothing is sent while offline');
  await ctx.setOffline(false);
  await page.waitForTimeout(600);
  const rs = await reports(page);
  eq([rs.length, rs[0] && rs[0].device && rs[0].device.online], [1, false], 'sent once when the connection returns (device says it was offline)');
  await flush(page);
  eq((await reports(page)).length, 1, '…and not again');
});

// ── 5b. Report a problem with no connection: it waits, then sends ─────────
await section('5b. report offline', async () => {
  const { ctx, page } = await open('manager');
  await ctx.setOffline(true);
  await page.waitForTimeout(100);
  await page.click('#nav-report-problem');
  await page.waitForSelector('[role="dialog"] textarea', { timeout: 4000 });
  await page.fill('[role="dialog"] textarea', 'Scanner froze in the back room');
  await page.click('[role="dialog"] button:has-text("Send")');
  await page.waitForTimeout(300);
  check(/sends by itself when the connection is back/.test(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map(d => d.textContent).join(' | '))), 'it says it will send when the connection is back');
  eq((await reports(page)).length, 0, 'nothing sent while offline');
  await ctx.setOffline(false);
  await page.waitForTimeout(600);
  eq((await reports(page)).map(r => [r.kind, r.note]), [['user', 'Scanner froze in the back room']], 'sent once the connection returns, note intact');
});

// ── 6. Sentinels: typed text and server text never reach a report ─────────
await section('6. sentinels', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => {
    window.__answers.tsrv = { status: 500, body: { error: 'QZXSENTB went wrong' } };
    window.__answers.tnest = { status: 200, cl: true, body: { ok: false, results: [{ store: 'BL1', error: 'QZXSENTC nested failure' }] } };
  });
  await page.evaluate(() => window.navigateToPage('merch-signs'));
  await page.waitForSelector('#ss-f-name-0', { timeout: 8000 });
  await page.fill('#ss-f-name-0', 'QZXSENTA'); await page.fill('#ss-f-price-0', '2');
  await page.click('[data-step="3"]'); await page.waitForTimeout(200);
  await page.click('[data-print="portrait"]').catch(() => {});
  await page.waitForTimeout(200);
  await throwLater(page, 'Found: QZXSENTA in the name');
  await page.evaluate(() => fetch('https://api.retjghub.com/?action=tsrv').then(r => r.json()).then(d => { setTimeout(() => { throw new Error(d.error); }, 0); }));
  await page.evaluate(() => fetch('https://api.retjghub.com/?action=tnest').then(r => r.json()).then(d => { setTimeout(() => { throw new Error(d.results[0].error); }, 0); }));
  await page.waitForTimeout(150);
  await flush(page);
  const blob = JSON.stringify(await reports(page));
  check((await reports(page)).length >= 3, 'the three errors were reported');
  check(!/QZXSENTA/.test(blob), 'text typed into a field appears in no report');
  check(!/QZXSENTB/.test(blob), "a server's error text, rethrown by page code, appears in no report");
  check(!/QZXSENTC/.test(blob), '…nor one nested in an ok:false reply');
  check(/sign: print portrait/.test(blob), 'the Print tap is a step (orientation only)');
});

// ── 7. Sign Studio failures ───────────────────────────────────────────────
await section('7. sign studio', async () => {
  fail.add('/fonts/luckiest-guy-400.ttf');
  const { page } = await open('manager');
  await page.evaluate(() => window.navigateToPage('merch-signs'));
  await page.waitForSelector('#ss-root .ss-fail', { timeout: 8000 });
  fail.delete('/fonts/luckiest-guy-400.ttf');
  await flush(page);
  eq((await reports(page)).map(r => [r.kind, r.message]), [['print', 'Sign Studio: sign files did not load (Error)']], 'a missing sign font → one print report');
});
await section('7b. sign studio pdf + blocked', async () => {
  const shell = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const JSPDF = (shell.match(/'(jspdf-[\d.]+\.umd\.min\.js)'/) || [])[1];
  fail.add('/' + JSPDF);
  const { page } = await open('manager');
  await page.evaluate(() => window.navigateToPage('merch-signs'));
  await page.waitForSelector('#ss-f-name-0', { timeout: 8000 });
  await page.click('[data-step="1"]'); await page.waitForTimeout(100);
  await page.click('[data-chips="template"] [data-v="price"]'); await page.waitForTimeout(100);
  if (!(await page.evaluate(() => !!document.getElementById('ss-f-name-1')))) { await page.click('[data-two]'); await page.waitForTimeout(100); }
  for (const [k, v] of Object.entries({ 'name-0': 'Work boots', 'price-0': '20', 'name-1': 'Premium work boots', 'price-1': '35' })) { await page.fill(`#ss-f-${k}`, v); await page.waitForTimeout(60); }
  await page.click('[data-step="2"]'); await page.waitForTimeout(100);
  await page.click('.ss-tile[data-v="blowout"]'); await page.waitForTimeout(100);
  await page.click('[data-step="3"]'); await page.waitForTimeout(200);
  eq(await page.$$eval('[data-print]', bs => bs.map(b => [b.getAttribute('data-print'), b.disabled])), [['landscape', true], ['portrait', false]], 'the one-way sign: landscape is off');
  await page.click('[data-pdf="portrait"]');
  await page.waitForTimeout(1500);
  fail.delete('/' + JSPDF);
  await flush(page);
  const rs = await reports(page);
  eq(rs.map(r => [r.kind, r.message.replace(/\(.*\)/, '()')]), [['print', 'Sign Studio: PDF failed ()']], 'a PDF that cannot be made → one print report');
  const sm = ((rs[0] || {}).steps || []).map(s => s.m);
  check(sm.some(m => m === "sign: landscape doesn't fit"), `the blocked orientation is a step (${JSON.stringify(sm.filter(m => /^sign/.test(m)))})`);
  check(!/Work boots/i.test(JSON.stringify(rs)), 'the sign text is not in the report');
});

// ── 8. Stickers: Browser Print unreachable, no printer, refused ───────────
await section('8. stickers', async () => {
  const { page } = await open('manager');
  // Change printer (a tap) for the probe's two failures; Calibrate for a refused write.
  for (const z of [{ available: 'throw' }, { available: 'none' }]) await page.evaluate(z => { Object.assign(window.__zebra, z); return window.psChangePrinter(); }, z);
  await page.evaluate(() => { Object.assign(window.__zebra, { available: 'one', write: 500 }); window.psCalibrate(); });
  await page.click('[role="dialog"] button:has-text("Calibrate")');
  await page.waitForTimeout(1500);
  await flush(page);
  eq((await reports(page)).map(r => [r.kind, r.message]), [
    ['print', 'Stickers: Browser Print not answering (TypeError)'],
    ['print', 'Stickers: no printer attached'],
    ['print', 'Stickers: calibration refused by Browser Print (500)'],
  ], 'one report for each');
});

// ── 9. Report a problem: phone Menu, desktop sidebar, an associate ────────
async function sendFromDialog(page, note) {
  await page.waitForSelector('[role="dialog"] textarea', { timeout: 4000 });
  await page.fill('[role="dialog"] textarea', note);
  await page.click('[role="dialog"] button:has-text("Send")');
  await page.waitForTimeout(300);
}
await section('9. report a problem', async () => {
  for (const [role, phone] of [['manager', true], ['associate', true], ['manager', false]]) {
    const { page, errs } = await open(role, { phone });
    if (phone) {
      await page.click('#bn-menu'); await page.waitForTimeout(250);
      await page.$eval('#menu-list .menu-row[data-act="report"]', e => e.scrollIntoView({ block: 'center' }));
      await page.click('#menu-list .menu-row[data-act="report"]');
    } else {
      await page.click('#nav-report-problem');
    }
    await sendFromDialog(page, "Can't scroll the list\non Bin Dump");
    const rs = await reports(page);
    eq(rs.map(r => [r.kind, r.note]), [['user', "Can't scroll the list\non Bin Dump"]], `${role} ${phone ? 'phone Menu' : 'desktop sidebar'}: sent at once, with the note`);
    check(Array.isArray(rs[0] && rs[0].steps) && rs[0].device && rs[0].appVersion === VERSION, `${role}: …with steps, device and version`);
    check(/Sent — thanks/.test(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map(d => d.textContent).join(' | '))), `${role}: says it was sent`);
    check(!errs.length, `${role}: no page errors (${errs.slice(0, 2).join(' | ')})`);
  }
});

// ── 10. The report endpoint failing never hurts the page ──────────────────
await section('10. endpoint down', async () => {
  const { page, errs } = await open('manager');
  await page.evaluate(() => { window.__reportAnswer = 'throw'; });
  await throwLater(page, 'first');
  await flush(page);
  await throwLater(page, 'second');
  await flush(page);
  const posts = await page.evaluate(() => window.__calls.filter(c => c.action === 'problem-report').length);
  eq(posts, 2, 'one attempt per report, no retry loop');
  await page.evaluate(() => { window.__reportAnswer = { status: 200, body: { ok: true } }; });
  await throwLater(page, 'third');
  await flush(page);
  const rs = await reports(page);
  check(!JSON.stringify(rs).includes('problem-report'), 'the report call never appears in a report or step');
  await page.evaluate(() => window.navigateToPage('settings'));
  check(await page.evaluate(() => !document.getElementById('page-settings').classList.contains('hidden')), 'the page still works');
  eq(errs.filter(e => !/first|second|third/.test(e)), [], 'no other page errors');
});

// ── 11. Admin › Hub › Problem reports ─────────────────────────────────────
const LIST = (now = Date.parse('2026-12-07T19:00:00Z')) => ({
  ok: true, range: '7d',
  reports: [
    { id: 3, at: new Date(now - 3600e3).toISOString(), kind: 'user', userId: 'u-a', name: 'Lead Associate', email: 'lead@example.com', role: 'associate', page: 'bin-dump',
      message: 'Report a problem', note: '<img src=x onerror="window.__xss=1">Can\'t scroll', appVersion: 'dashboard-cache-v340', count: 1,
      device: { ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', screen: '390x844', window: '390x664', standalone: true, online: true, theme: 'dark' },
      steps: [{ t: now - 3700e3, m: 'page bin-dump' }, { t: now - 3650e3, m: 'bin-dump-list → 200, 180 ms ×3' }] },
    { id: 2, at: new Date(now - 7200e3).toISOString(), kind: 'print', userId: 'u-m', name: 'Store Manager', email: 'mgr@example.com', role: 'manager', page: 'merch-signs',
      message: 'Sign Studio: sign files did not load (TypeError)', note: null, appVersion: VERSION, count: 2,
      device: { ua: 'Mozilla/5.0 (Windows NT 10.0)', screen: '1920x1080', window: '1280x900', standalone: false, online: true, theme: 'light' }, steps: [] },
    { id: 1, at: new Date(now - 2 * 864e5).toISOString(), kind: 'server', userId: 'u-gone', name: null, email: null, role: 'manager', page: 'dashboard',
      message: '<b>site-analytics</b> → 500', note: null, appVersion: VERSION, count: 1, device: {}, steps: [] },
  ],
  people: [{ userId: 'u-a', name: 'Lead Associate', email: 'lead@example.com' }, { userId: 'u-m', name: 'Store Manager', email: 'mgr@example.com' }],
});
const CONTRAST = sel => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
  const L = c => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3]));
  const out = [];
  for (const n of document.querySelectorAll(sel + ' *')) {
    const r = n.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(n).visibility === 'hidden' || n.closest('svg')) continue;
    const own = [...n.childNodes].filter(c => c.nodeType === 3 && c.textContent.trim()).map(c => c.textContent.trim()).join(' ');
    if (!own) continue;
    const layers = []; for (let e = n; e; e = e.parentElement) { const bg = getComputedStyle(e).backgroundColor; if (bg && bg !== 'rgba(0, 0, 0, 0)') layers.push(rgba(bg)); }
    let ground = rgba(getComputedStyle(document.body).backgroundColor).slice(0, 3);
    for (const l of layers.reverse()) ground = over(l, ground);
    const fg = over(rgba(getComputedStyle(n).color), ground);
    const [x, y] = [L(fg), L(ground)].sort((p, q) => q - p);
    out.push({ what: own.slice(0, 30), r: Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100 });
  }
  return out;
};
await section('11. admin list', async () => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const { page, errs } = await open('superuser', { dark });
    eq(await page.evaluate(() => document.documentElement.classList.contains('dark')), dark, `[${theme}] the app is in ${theme}`);
    await page.evaluate(l => { window.__list = l; }, LIST());
    await page.evaluate(() => window.navigateToPage('admin-settings'));
    await page.waitForTimeout(300);
    await page.click('#ad-side [data-ad-group="hub"]').catch(() => {});
    await page.waitForTimeout(150);
    await page.click('#ad-side [data-ad-tool="problems"]');
    await page.waitForSelector('#prb-tbl tbody tr', { timeout: 5000 });
    check(/range=7d/.test(await page.evaluate(() => window.__lastList)), `[${theme}] asks for 7 days first`);
    eq(await page.$$eval('#prb-tbl tbody tr[data-id]', rs => rs.length), 3, `[${theme}] three rows`);
    check(await page.evaluate(() => window.__xss === undefined && !document.querySelector('#prb-pane img')), `[${theme}] a note with HTML is shown as text, never run`);
    check(/<b>site-analytics<\/b>/.test(await page.evaluate(() => document.getElementById('prb-tbl').textContent)), `[${theme}] a message with HTML is shown as text`);
    check(/v340/.test(await page.evaluate(() => document.querySelector('#prb-tbl tr[data-id="3"]').textContent)) && await page.evaluate(() => !!document.querySelector('#prb-tbl tr[data-id="3"] .prb-old')),
      `[${theme}] an out-of-date app version is flagged`);
    check(/deleted|unknown/i.test(await page.evaluate(() => document.querySelector('#prb-tbl tr[data-id="1"]').textContent)), `[${theme}] a deleted person reads as such`);
    await page.click('#prb-tbl tr[data-id="3"]');
    await page.waitForTimeout(150);
    const det = await page.evaluate(() => document.querySelector('#prb-tbl tr.prb-detail')?.textContent || '');
    check(/Can't scroll/.test(det) && /page bin-dump/.test(det) && /×3/.test(det) && /390x844/.test(det), `[${theme}] a tapped row shows the note, the steps and the device`);
    const low = (await page.evaluate(CONTRAST, '#prb-pane')).filter(x => x.r < 4.5);
    eq(low, [], `[${theme}] every text in the pane is at least 4.5:1`);
    await page.click('#prb-range [data-range="24h"]');
    await page.waitForTimeout(250);
    check(/range=24h/.test(await page.evaluate(() => window.__lastList)), `[${theme}] 24 h asks again with range=24h`);
    await page.selectOption('#prb-kind', 'print');
    await page.waitForTimeout(250);
    check(/kind=print/.test(await page.evaluate(() => window.__lastList)), `[${theme}] the kind filter asks with kind=print`);
    eq(errs, [], `[${theme}] no page errors`);
  }
  // Not for anyone else: a manager's Admin has no Hub tools at all.
  const { page } = await open('manager');
  check(await page.evaluate(() => !document.querySelector('#ad-side [data-ad-tool="problems"]')), 'a manager is never offered the list');
});

// ── 12. The real network: no fake fetch, the worker answered by a route ───
await section('12. real network', async () => {
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const got = [];
  await page.route(u => !u.href.startsWith(ORIGIN) && !u.href.startsWith('https://api.retjghub.com/'), r => r.abort());
  await page.route('https://api.retjghub.com/**', async r => {
    const q = r.request(), cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'Content-Type', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    const action = new URL(q.url()).searchParams.get('action');
    if (action === 'problem-report') { got.push({ method: q.method(), body: q.postData() }); return r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '{"ok":true}' }); }
    if (action === 'auth-me') return r.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(ROLES.manager) });
    return r.fulfill({ status: 404, headers: cors, contentType: 'application/json', body: '{"ok":false}' });
  });
  await page.goto(ORIGIN + '/?inject=wire', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.hubLog, null, { timeout: 10000 });
  await page.waitForTimeout(2000);
  await page.evaluate(() => window.hubLog.flush());
  await page.waitForTimeout(800);
  const r = got.map(g => { try { return [g.method, JSON.parse(g.body).message]; } catch (e) { return [g.method, 'unreadable']; } });
  check(r.some(([m, msg]) => m === 'POST' && /^Error: over the wire @ index\.html:\d+$/.test(msg)), `the report reaches the network as a POST, with where it happened (${JSON.stringify(r)})`);
});

// ══ Phase 2 (2026-12-08) ═════════════════════════════════════════════════════

// ── 13. Taps: names from the code, never text from the screen ─────────────
const FIXTURE = `<div id="fx" style="padding:8px;background:#fff">
  <button id="Jane_Doe_btn" aria-label="Jane QZXNAMEA" title="QZXNAMEB">Jane QZXNAMEC</button>
  <button>$12.99 QZXPRICE</button>
  <button data-act="fx-go">Go</button>
  <button onclick="window.__fxClicked = (window.__fxClicked || 0) + 1">Count</button>
  <button id="fx-next">Next</button>
  <table id="fx-tbl"><tr data-id="u1"><td>QZXROWA Person</td></tr></table>
  <div id="fx-card" onclick="void 0"><span>QZXROWB Card</span></div>
  <select id="fx-sel"><option value="a">a</option><option value="QZXOPT">QZXOPT</option></select>
  <select id="fx-sel-42"><option value="a">a</option><option value="b">b</option></select>
  <input type="checkbox" id="fx-cb">
  <label for="fx-cbb" id="fx-lbl">tick</label><input type="checkbox" id="fx-cbb">
  <label id="fx-wrap"><input type="checkbox" id="fx-cbc"> <span id="fx-wrap-text">wrap</span></label>
  <input id="fx-text" type="text">
  <div id="fx-blank" style="height:40px"></div>
</div>`;
await section('13. taps', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => window.navigateToPage('merch-signs'));
  await page.waitForSelector('#ss-f-name-0', { timeout: 8000 });
  await page.fill('#ss-f-name-0', 'QZXTYPED'); await page.fill('#ss-f-price-0', '2');
  await page.click('[data-step="3"]'); await page.waitForTimeout(200);
  await page.click('[data-print="portrait"]').catch(() => {});
  await page.evaluate(html => { document.body.insertAdjacentHTML('afterbegin', html); }, FIXTURE);
  await page.evaluate(() => { const f = document.getElementById('fx'); f.style.position = 'fixed'; f.style.top = '0'; f.style.left = '0'; f.style.zIndex = '99998'; });
  for (const sel of ['#Jane_Doe_btn', '#fx button:nth-of-type(2)', '[data-act="fx-go"]', '#fx button:nth-of-type(4)', '#fx-tbl td', '#fx-card span', '#fx-cb', '#fx-lbl', '#fx-cbc', '#fx-wrap-text', '#fx-text', '#fx-blank']) await page.click(sel);
  for (let i = 0; i < 3; i++) await page.click('#fx-next');
  await page.selectOption('#fx-sel', 'QZXOPT');
  await page.selectOption('#fx-sel-42', 'b');
  await page.evaluate(() => document.querySelector('[data-act="fx-go"]').click());   // from code: not a tap
  await throwLater(page, 'after the taps');
  await flush(page);
  const rs = await reports(page), sm = sm0(rs), blob = JSON.stringify(rs);
  const taps = sm.filter(m => /^(tap|chose) /.test(m));
  check(taps.includes('tap data-step=3') && taps.includes('tap data-print=portrait'), `Sign Studio taps by their data names (${JSON.stringify(taps)})`);
  check(taps.some(m => /^tap button in #fx( ×\d+)?$/.test(m)), 'buttons with a name or a price on them, and an id that is not a slug → "button in #fx"');
  check(taps.filter(m => m === 'tap data-act=fx-go').length === 1, 'a data-act button by its name, and a .click() from code adds nothing');
  check(taps.includes('tap #fx-next ×3'), 'a repeated tap collapses (×3)');
  check(taps.includes('tap row in #fx-tbl') && taps.includes('tap row in #fx'), 'a table row and an onclick card → "row in #…"');
  check(taps.includes('tap #fx-cb on') && taps.filter(m => /fx-cbb/.test(m)).length === 1 && taps.includes('tap #fx-cbb on'), 'a checkbox, and one through its label, once each');
  check(taps.includes('chose #fx-sel'), 'a select → "chose #fx-sel"');
  check(taps.includes('chose #fx-sel-#') && !taps.some(m => /42/.test(m)), 'a select whose id holds a number → "chose #fx-sel-#"');
  check(taps.includes('tap #fx-cbc on') && taps.includes('tap #fx-cbc off') && taps.filter(m => /fx-cbc/.test(m)).length === 2, 'a checkbox inside a label: tapped directly, then through its text, once each');
  check(!taps.some(m => /fx-text|fx-blank/.test(m)), 'a text field and blank space add nothing');
  check(!/QZX(NAMEA|NAMEB|NAMEC|PRICE|ROWA|ROWB|OPT|TYPED)|Jane|12\.99/.test(blob), 'names in text/aria-label/title, a price, row text, an option and typed text are in no report');
  await page.evaluate(() => { for (let i = 0; i < 90; i++) window.hubLog.step('filler ' + i); });
  await throwLater(page, 'step count');
  await flush(page);
  const last = (await reports(page)).at(-1);
  eq((last.steps || []).length, 80, 'the page keeps 80 steps');
});
await section('13b. function name', async () => {
  const { page } = await open('manager', { at: '/?inject=fn' });
  await page.waitForTimeout(1200);
  await flush(page);
  const m = (await reports(page)).map(r => r.message);
  check(m.some(x => /^TypeError: fn boom @ index\.html:\d+ in namedBoom$/.test(x)), `an error names its function (${JSON.stringify(m)})`);
  const two = await open('manager', { at: '/?inject=fn2' });
  await two.page.waitForTimeout(1200);
  await flush(two.page);
  const m2 = (await reports(two.page)).map(r => r.message);
  check(m2.some(x => /^Error: Sign-in failed for/.test(x)) && !m2.some(x => / in |jane|doe/.test(x)), `an anonymous top frame gives no name, and the message's second line is never read as one (${JSON.stringify(m2)})`);
});

// ── 17. Signing out sends what is waiting first ─────────────────────────────
await section('17. sign out', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => sessionStorage.removeItem('__order'));
  await throwLater(page, 'waiting at sign out');
  await Promise.all([page.waitForEvent('load', { timeout: 8000 }).catch(() => {}), page.evaluate(() => { window.logout(); })]);
  await page.waitForTimeout(500);
  eq(await page.evaluate(() => sessionStorage.getItem('__order')), 'problem-report,auth-logout,', 'the waiting report goes out before the session ends');
});

// ── 14. The sign-in screen, signed out ─────────────────────────────────────
await section('14. sign-in', async () => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const { page, errs } = await open('signedOut', { dark });
    check(await page.evaluate(() => !document.getElementById('login-page').classList.contains('hidden')), `[${theme}] the sign-in screen shows`);
    await page.evaluate(() => { window.__answers['auth-login'] = { status: 500, body: { error: 'D1 down' } }; });
    await page.click('button[onclick="showSignInForm()"]');
    await page.fill('#login-email', 'qzxmail@example.com');
    await page.click('#login-btn');
    await page.waitForTimeout(300);
    await throwLater(page, 'crash on sign-in');
    await flush(page);
    const rs = await reports(page);
    check(rs.some(r => r.kind === 'server' && r.message === 'auth-login → 500' && r.page === 'sign-in'), `[${theme}] a failed sign-in call is sent, from page sign-in (${JSON.stringify(rs.map(r => [r.page, r.message]))})`);
    check(rs.some(r => r.kind === 'error' && r.page === 'sign-in'), `[${theme}] a crash on the sign-in screen is sent`);
    const sm = sm0(rs);
    check(sm.includes('page sign-in') && sm.includes('tap showSignInForm()') && sm.includes('tap #login-btn'), `[${theme}] steps: page sign-in, the taps (${JSON.stringify(sm.slice(-6))})`);
    check(!/qzxmail/.test(JSON.stringify(rs)), `[${theme}] the typed email is in no report`);
    const low = (await page.evaluate(CONTRAST, '#login-trouble-wrap')).filter(x => x.r < 4.5);
    eq(low, [], `[${theme}] "Trouble signing in?" is at least 4.5:1`);
    await page.click('#login-trouble');
    await sendFromDialog(page, "The code never came");
    const note = (await reports(page)).filter(r => r.kind === 'user');
    eq(note.map(r => [r.note, r.page]), [["The code never came", 'sign-in']], `[${theme}] "Trouble signing in?" sends the note`);
    check(/Sent — thanks/.test(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map(d => d.textContent).join(' | '))), `[${theme}] …and says it was sent`);
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.__reportAnswer = { status: 429, body: { error: 'Too many', code: 'TOO_MANY' } }; });
    await page.click('#login-trouble');
    await sendFromDialog(page, 'again');
    check(/Too many reports right now/.test(await page.evaluate(() => [...document.querySelectorAll('[role="dialog"]')].map(d => d.textContent).join(' | '))), `[${theme}] a refusal for too many says so, in its own words`);
    eq(errs.filter(e => !/crash on sign-in/.test(e)), [], `[${theme}] no other page errors`);
  }
});

// ── 15. The push's link: #problem-reports ──────────────────────────────────
await section('15. deep link', async () => {
  const cold = await open('superuser', { at: '/#problem-reports' });
  await cold.page.waitForTimeout(1500);
  check(await cold.page.evaluate(() => !document.getElementById('prb-pane').hidden && !document.getElementById('page-admin-settings').classList.contains('hidden')), 'a cold start at #problem-reports opens the Problems tool');
  check(/action=problem-reports/.test(await cold.page.evaluate(() => window.__lastList || '')), '…and loads the list');
  const warm = await open('superuser');
  await warm.page.evaluate(() => window.handleDeepLink('/#problem-reports'));
  await warm.page.waitForTimeout(600);
  check(await warm.page.evaluate(() => !document.getElementById('prb-pane').hidden), 'with the app open, the push link opens the tool too');
  const adm = await open('admin', { at: '/#problem-reports' });
  await adm.page.waitForTimeout(1500);
  check(await adm.page.evaluate(() => document.getElementById('prb-pane').hidden && !document.querySelector('.ad-tool[data-tool="users"]').hidden), 'an admin lands on Users, never the Problems tool');
});

// ── 16. The list: signed out, hidden count, push state ─────────────────────
await section('16. list phase 2', async () => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const { page, errs } = await open('superuser', { dark });
    const L = LIST();
    L.reports[0].push = 'pushed'; L.reports[1].push = 'not pushed'; L.reports[2].push = 'not sent';
    L.signedOutHidden = 3;
    L.people.push({ userId: 'signed-out', name: null, email: null });
    await page.evaluate(l => { window.__list = l; }, L);
    await page.evaluate(() => window.navigateToPage('problem-reports'));
    await page.waitForSelector('#prb-tbl tbody tr', { timeout: 5000 });
    check(/3 signed-out reports? hidden/.test(await page.evaluate(() => document.getElementById('prb-status').textContent)), `[${theme}] the status says how many signed-out reports are hidden`);
    check(await page.evaluate(() => /not pushed/.test(document.querySelector('#prb-tbl tr[data-id="2"]').textContent) && /not sent/.test(document.querySelector('#prb-tbl tr[data-id="1"]').textContent)), `[${theme}] not pushed / not sent tags`);
    eq(await page.evaluate(() => [...document.querySelectorAll('#prb-user option')].map(o => o.textContent).includes('Signed out')), true, `[${theme}] the person filter offers Signed out`);
    const low = (await page.evaluate(CONTRAST, '#prb-pane')).filter(x => x.r < 4.5);
    eq(low, [], `[${theme}] every text in the pane is at least 4.5:1`);
    await page.evaluate(() => {
      window.__list = { ok: true, range: '7d', signedOutHidden: 0, people: [{ userId: 'signed-out', name: null, email: null }],
        reports: [{ id: 9, at: new Date().toISOString(), kind: 'user', userId: 'signed-out', name: null, email: null, role: null, page: 'sign-in',
          message: 'Report a problem', note: 'Code never came', appVersion: null, count: 1, push: null, device: {}, steps: [] }] };
    });
    await page.selectOption('#prb-user', 'signed-out');
    await page.waitForTimeout(300);
    check(/user=signed-out/.test(await page.evaluate(() => window.__lastList)), `[${theme}] picking Signed out asks for user=signed-out`);
    check(/Signed out/.test(await page.evaluate(() => document.querySelector('#prb-tbl tr[data-id="9"]').textContent)) && !/Deleted user/.test(await page.evaluate(() => document.querySelector('#prb-tbl tr[data-id="9"]').textContent)), `[${theme}] a signed-out row reads Signed out, not Deleted user`);
    eq(errs, [], `[${theme}] no page errors`);
  }
});

// ══ Phase 3 (2026-12-08): stuck screens, digit masking, mute ═══════════════════
// Touch goes through the DevTools protocol, so the events are trusted and really scroll.
async function swipe(page, cdp, x0, y0, x1, y1, n = 10) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= n; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / n, y: y0 + (y1 - y0) * i / n }] });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(450);   // past the 250 ms momentum check
}
async function swipePath(page, cdp, pts) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pts[0][0], y: pts[0][1] }] });
  for (const [x, y] of pts.slice(1)) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] }); await page.waitForTimeout(16); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(450);
}
const stuckSteps = page => page.evaluate(() => window.hubLog.peek().map(s => s.m).filter(m => /^stuck: /.test(m)));
// Over the app, not under it. Written when #main-scroll still had overscroll contain on a phone, where Chrome 158 ended
// the scroll chain, so a swipe on the app's own content never moved the page (removed 2026-12-08; see
// browser-main-scroll-swipe.mjs). Kept: these fixtures need nothing from the app's layout.
const TALL = '<div id="fx-tall" style="position:absolute;top:0;left:0;width:100%;height:3000px;z-index:30"></div>';
const stuckReports = async page => (await reports(page)).filter(r => /^Stuck: /.test(r.message)).map(r => r.message);

await section('18. stuck: swipes', async () => {
  const { page, ctx } = await open('manager', { phone: true });
  const cdp = await ctx.newCDPSession(page);
  await page.evaluate(html => { document.body.insertAdjacentHTML('beforeend', html); window.scrollTo(0, 0); }, TALL);
  await swipe(page, cdp, 200, 600, 200, 300);
  const y = await page.evaluate(() => window.scrollY);
  check(y > 50, `precondition: an unlocked swipe really scrolls the page in this harness (scrollY ${y})`);
  eq(await stuckSteps(page), [], 'an unlocked swipe that scrolled is not stuck');
  await page.evaluate(() => window.scrollTo(0, 0));
  await swipe(page, cdp, 200, 300, 200, 600);
  eq(await stuckSteps(page), [], 'a swipe down at the top (nothing to scroll that way) is not stuck');
  // A swipe inside a fixed modal, with the page locked on purpose: never counted.
  await page.evaluate(() => { window.scrollTo(0, 400); document.body.style.overflow = 'hidden';
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-modal" aria-modal="true" role="dialog" style="position:fixed;inset:0;background:#123;z-index:50"></div>'); });
  for (let i = 0; i < 4; i++) await swipe(page, cdp, 200, 600, 200, 300);
  eq(await stuckSteps(page), [], 'swipes inside a fixed modal (page locked on purpose) are not stuck');
  // A layer that handles its own touch (preventDefault, touch-action none): never counted.
  await page.evaluate(() => { document.getElementById('fx-modal').remove();
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-lb" style="position:absolute;top:0;left:0;width:100%;height:5000px;touch-action:none;z-index:40"></div>');
    document.getElementById('fx-lb').addEventListener('touchmove', e => e.preventDefault(), { passive: false }); });
  for (let i = 0; i < 4; i++) await swipe(page, cdp, 200, 600, 200, 300);
  eq(await stuckSteps(page), [], 'swipes a layer handled itself (preventDefault) are not stuck');
  // A leaked lock on an ordinary page: four swipes up → steps, then a report.
  await page.evaluate(() => document.getElementById('fx-lb').remove());
  for (let i = 0; i < 4; i++) await swipe(page, cdp, 200, 600, 200, 300);
  eq(await stuckSteps(page), ["stuck: swipe didn't scroll page (page scroll locked) ×4"], 'four dead swipes on a locked page → the steps, with the reason');
  await swipe(page, cdp, 8, 400, 300, 420);
  eq((await stuckSteps(page)).length, 1, 'a sideways swipe from the left edge (swipe-back) is not judged');
  await flush(page);
  eq(await stuckReports(page), ["Stuck: swipe didn't scroll page (page scroll locked)"], '…and one report');
  // Chrome on Android: with the URL bar hidden, the document's clientHeight stays at the bar-shown height, so it is
  // innerHeight that says where the bottom is. At the true bottom, swipes up are not stuck.
  await page.evaluate(() => { document.body.style.overflow = ''; window.scrollTo(0, 1e6);
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, get: () => window.innerHeight - 56 }); });
  const n18 = (await stuckSteps(page)).length;
  for (let i = 0; i < 4; i++) await swipe(page, cdp, 200, 600, 200, 300);
  eq((await stuckSteps(page)).length, n18, 'swipes up at the true bottom (URL bar hidden) are not stuck');
  await page.evaluate(() => { delete document.documentElement.clientHeight; });
  // A scroll box with overscroll contain and nothing to scroll, over a page that has room: the reason names it.
  await page.evaluate(() => { document.body.style.overflow = ''; window.scrollTo(0, 0);
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-oc" style="position:absolute;top:0;left:0;width:100%;height:800px;overflow-y:auto;overscroll-behavior-y:contain;z-index:45">x</div>'); });
  await swipe(page, cdp, 200, 600, 200, 300);
  const ocY = await page.evaluate(() => window.scrollY), last = (await stuckSteps(page)).pop();
  if (ocY > 0) eq(last, "stuck: swipe didn't scroll page (page scroll locked) ×4", 'overscroll contain: this browser chained past it, so nothing is stuck');
  else eq(last, "stuck: swipe didn't scroll page (overscroll contain on #fx-oc)", 'overscroll contain on a box with nothing to scroll → the step names it');
});

await section('18b. stuck: sideways capture', async () => {
  const { page, ctx } = await open('manager', { phone: true });
  const cdp = await ctx.newCDPSession(page);
  await page.evaluate(html => { document.body.insertAdjacentHTML('beforeend', html); window.scrollTo(0, 0); document.body.style.overflow = 'hidden';
    document.body.insertAdjacentHTML('afterbegin', '<div id="fx-wide" style="position:absolute;top:150px;left:0;width:100%;height:500px;overflow-x:auto;z-index:40"><div style="width:3000px;height:480px"></div></div>'); }, TALL);
  // A thumb's arc: the first few pixels go sideways, so the browser locks the whole gesture sideways.
  const arc = async () => { const pts = []; for (let i = 0; i <= 4; i++) pts.push([300 - 10 * i, 600]); for (let i = 1; i <= 10; i++) pts.push([260, 600 - 25 * i]); await swipePath(page, cdp, pts); };
  await arc();
  const left = await page.evaluate(() => document.getElementById('fx-wide').scrollLeft);
  check(left > 10, `precondition: the arcing swipe moved the sideways scroller (scrollLeft ${left})`);
  eq(await stuckSteps(page), ['stuck: vertical swipe scrolled sideways in #fx-wide'], 'a vertical swipe that scrolled sideways → the step');
  await arc();
  await flush(page);
  eq(await stuckReports(page), ['Stuck: vertical swipe scrolled sideways in #fx-wide'], 'twice → a report');
  // At the bottom of an unlocked page there is nowhere to go: a swipe that went sideways there is not stuck.
  await page.evaluate(() => { document.body.style.overflow = ''; document.getElementById('fx-wide').style.height = '2900px'; window.scrollTo(0, 1e6); });
  check(await page.evaluate(() => document.elementFromPoint(260, 500).closest('#fx-wide') !== null), 'precondition: the sideways scroller is under the finger at the bottom');
  const nb = (await stuckSteps(page)).length, left0 = await page.evaluate(() => document.getElementById('fx-wide').scrollLeft);
  await arc();
  check(await page.evaluate(l => document.getElementById('fx-wide').scrollLeft !== l, left0), 'precondition: the arc moved it sideways');
  eq((await stuckSteps(page)).length, nb, 'a sideways capture with no room left to scroll is not stuck');
  // A carousel that moves by itself while a swipe dies elsewhere on a locked page: the swipe is dead, not sideways.
  await page.evaluate(() => { document.getElementById('fx-wide').remove(); document.body.style.overflow = 'hidden'; window.scrollTo(0, 0);
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-ticker" style="position:absolute;top:0;left:0;width:100%;height:60px;overflow-x:auto;z-index:40"><div style="width:3000px;height:40px"></div></div>');
    window.__tick = setInterval(() => { document.getElementById('fx-ticker').scrollLeft += 7; }, 20); });
  await swipe(page, cdp, 200, 600, 200, 300);
  await page.evaluate(() => clearInterval(window.__tick));
  eq((await stuckSteps(page)).at(-1), "stuck: swipe didn't scroll page (page scroll locked)", 'a carousel moving by itself does not turn a dead swipe into a sideways one');
});

await section('19. stuck: wheel', async () => {
  const { page } = await open('manager');
  await page.evaluate(html => { document.body.insertAdjacentHTML('beforeend', html); window.scrollTo(0, 0); }, TALL);
  await page.mouse.move(640, 450);
  await page.mouse.wheel(0, 400); await page.waitForTimeout(600);
  eq(await stuckSteps(page), [], 'a wheel that scrolled is not stuck');
  await page.evaluate(() => { document.body.style.overflow = 'hidden'; });
  await page.keyboard.down('Control'); await page.mouse.wheel(0, 400); await page.keyboard.up('Control'); await page.waitForTimeout(600);
  eq(await stuckSteps(page), [], 'a ctrl+wheel (a trackpad pinch) is not judged');
  await page.mouse.wheel(0, 400); await page.waitForTimeout(600);
  eq(await stuckSteps(page), ["stuck: wheel didn't scroll page (page scroll locked)"], 'a wheel on a locked page → the step');
});

const TAPS = `<div id="fx-taps" style="position:fixed;top:0;left:0;z-index:9999;background:#fff;padding:4px">
  <button id="fx-noop">a</button><button id="fx-noop2">b</button><button id="fx-noop3">c</button>
  <button id="fx-count" onclick="this.textContent = +this.textContent + 1">0</button>
  <button id="fx-toggle" onclick="this.classList.toggle('on')">o</button>
  <span id="fx-pair"><button>p</button><button>q</button></span>
  <button id="fx-call" onclick="fetch('https://api.retjghub.com/?action=fx-ping')">r</button>
  <button id="sr-detail-123">s</button>
  <input type="checkbox" id="fx-tick">
  <button id="fx-print" onclick="fetch('http://127.0.0.1:9/print').catch(() => {})">t</button></div>`;
const taps = async (page, sel, n = 5) => { for (let i = 0; i < n; i++) await page.click(sel, { delay: 0 }); await page.waitForTimeout(80); };
await section('20. stuck: rapid taps, masking, and the stuck cap', async () => {
  const { page } = await open('manager');
  await page.evaluate(html => document.body.insertAdjacentHTML('beforeend', html), TAPS);
  await taps(page, '#fx-count');
  for (let i = 0; i < 3; i++) { await page.click('#fx-pair button:nth-of-type(1)'); await page.click('#fx-pair button:nth-of-type(2)'); }
  await taps(page, '#fx-call');
  await taps(page, '#fx-tick'); await taps(page, '#fx-print');
  eq(await stuckSteps(page), [], 'a counter that changes, two different buttons alternating, taps that call the worker or another host, and a checkbox are not stuck');
  // The observer lives no longer than the 4 s window, and stops as soon as something changed.
  await page.evaluate(() => { window.__disc = 0; const d = MutationObserver.prototype.disconnect; MutationObserver.prototype.disconnect = function () { window.__disc++; return d.call(this); }; });
  await page.click('#fx-count'); await page.click('#fx-count'); await page.waitForTimeout(100);
  eq(await page.evaluate(() => window.__disc), 1, 'the observer stops once something changed (text)');
  await page.click('#fx-toggle'); await page.click('#fx-toggle'); await page.waitForTimeout(100);
  eq(await page.evaluate(() => window.__disc), 2, '…or an attribute');
  await page.click('#fx-noop3'); await page.click('#fx-noop3'); await page.waitForTimeout(4300);
  eq(await page.evaluate(() => window.__disc), 3, 'and after 4 s with no further tap');
  await taps(page, '#fx-noop');
  eq(await stuckSteps(page), ['stuck: tapped #fx-noop repeatedly'], 'five taps on one button that change nothing → the step');
  await taps(page, '#sr-detail-123');
  const steps = await page.evaluate(() => window.hubLog.peek().map(s => s.m));
  check(steps.includes('stuck: tapped #sr-detail-# repeatedly') && steps.some(m => /^tap #sr-detail-# ×\d/.test(m)) && !steps.some(m => /123/.test(m)), `digits in ids are masked, in tap steps too (${JSON.stringify(steps.slice(-3))})`);
  await taps(page, '#fx-noop2'); await taps(page, '#fx-noop3');
  for (let i = 0; i < 10; i++) await throwLater(page, 'crash number ' + 'abcdefghij'[i]);
  await flush(page);
  const rs = await reports(page);
  eq(rs.filter(r => /^Stuck: /.test(r.message)).length, 3, 'four stuck cases → 3 stuck reports (their own cap)');
  eq(rs.filter(r => /^Error: crash number/.test(r.message)).length, 10, '…and 10 crashes still go in the same hour');
});

await section('21. stuck: invisible layer', async () => {
  const { page } = await open('manager');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
    '<button id="fx-under" style="position:fixed;top:100px;left:100px;width:200px;height:60px;z-index:8000">under</button>'
    + '<div id="fx-ghost" style="position:fixed;inset:0;z-index:9000;opacity:0"></div>'));
  for (let i = 0; i < 3; i++) { await page.mouse.click(200, 130); await page.waitForTimeout(60); }
  eq(await stuckSteps(page), ['stuck: an invisible layer #fx-ghost is over #fx-under ×3'], 'taps on an invisible layer over a button → steps');
  await flush(page);
  eq(await stuckReports(page), ['Stuck: an invisible layer #fx-ghost is over #fx-under'], '…and a report at 3');
  await page.evaluate(() => { document.getElementById('fx-ghost').remove();
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-ghost-two" style="position:fixed;inset:0;z-index:9000"><span style="position:absolute;bottom:0;left:0">hint</span></div>'); });
  await page.mouse.click(200, 130);
  eq((await stuckSteps(page)).at(-1), 'stuck: an invisible layer #fx-ghost-two is over #fx-under', 'a transparent layer with text somewhere else in it is still invisible where it was tapped');
  await page.evaluate(() => { document.getElementById('fx-ghost-two').remove();
    document.body.insertAdjacentHTML('beforeend', '<canvas id="fx-canvas" width="400" height="400" style="position:fixed;top:0;left:0;z-index:9000"></canvas>'); });
  const n0 = (await stuckSteps(page)).length;
  await page.mouse.click(200, 130);
  eq((await stuckSteps(page)).length, n0, 'a canvas over a button paints (a chart), so it is not an invisible layer');
  await page.evaluate(() => { document.getElementById('fx-canvas').remove();
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-scrim" style="position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,0.4)"></div>'); });
  for (let i = 0; i < 3; i++) await page.mouse.click(200, 130);
  await page.evaluate(() => { document.getElementById('fx-scrim').remove();
    document.body.insertAdjacentHTML('beforeend', '<div id="fx-viewer" style="position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,0.95)"><div id="fx-stage" style="position:absolute;inset:5%"></div></div>'); });
  for (let i = 0; i < 3; i++) await page.mouse.click(200, 130);
  eq((await stuckSteps(page)).length, n0, 'a visible scrim and a transparent stage inside a dark viewer are not invisible layers');
});

await section('21b. stuck: invisible layer, by touch', async () => {
  const { page, ctx } = await open('manager', { phone: true });
  const cdp = await ctx.newCDPSession(page);
  const tap = async (x, y) => { await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(120); };
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend',
    '<button id="fx-under" style="position:fixed;top:100px;left:100px;width:200px;height:60px;z-index:8000">under</button>'
    + '<div id="fx-ghost" style="position:fixed;inset:0;z-index:9000;opacity:0"></div>'));
  for (let i = 0; i < 3; i++) await tap(200, 130);
  eq(await stuckSteps(page), ['stuck: an invisible layer #fx-ghost is over #fx-under ×3'], 'three touch taps → three steps, not six (the click that follows is not counted again)');
  // iOS sends no click for a tap on an element with no handler of its own: the touch alone must be enough.
  await page.evaluate(() => window.addEventListener('touchend', e => e.preventDefault(), { passive: false }));
  for (let i = 0; i < 3; i++) await tap(200, 130);
  eq(await stuckSteps(page), ['stuck: an invisible layer #fx-ghost is over #fx-under ×3', 'stuck: an invisible layer #fx-ghost is over #fx-under ×3'],
    'with no click at all, the touch taps still count (a second run, after the first one\'s report step)');
  await page.evaluate(() => document.getElementById('fx-ghost').remove());
  for (let i = 0; i < 3; i++) await tap(200, 130);
  eq((await stuckSteps(page)).length, 2, 'touch taps on the button itself are not');
});

await section('22. stuck: no style reads while a finger is moving', async () => {
  const { page, ctx } = await open('manager', { phone: true });
  const cdp = await ctx.newCDPSession(page);
  await page.evaluate(html => {
    document.body.insertAdjacentHTML('beforeend', html);
    const orig = window.getComputedStyle; window.__gcs = 0; window.__inTouch = false;
    window.getComputedStyle = function (...a) { if (window.__inTouch) window.__gcs++; return orig.apply(this, a); };
    for (const t of ['touchstart', 'touchmove']) {
      window.addEventListener(t, () => { window.__inTouch = true; }, true);    // window capture: before every handler
      window.addEventListener(t, () => { window.__inTouch = false; }, false);  // window bubble: after them
    }
  }, TALL);
  await swipe(page, cdp, 200, 600, 200, 300);
  eq(await page.evaluate(() => window.__gcs), 0, 'getComputedStyle is never called during touchstart or touchmove');
});

const LIST3 = () => {
  const L = LIST();
  L.reports.unshift({ id: 7, at: new Date().toISOString(), kind: 'error', userId: 'u-m', name: 'Store Manager', email: 'mgr@example.com', role: 'manager', page: 'weekly-summary',
    message: "Stuck: vertical swipe scrolled sideways in #wrs-table", note: null, appVersion: VERSION, count: 2, push: null, muted: false, device: {}, steps: [{ t: Date.now(), m: 'stuck: vertical swipe scrolled sideways in #wrs-table ×2' }] });
  L.mutedHidden = 4;
  L.mutedKinds = [{ fingerprint: 'server|live-sales → no response', kind: 'server', sample: 'live-sales → no response', mutedAt: new Date().toISOString(), lastSeen: new Date().toISOString(), seen: 9 }];
  return L;
};
await section('23. admin: stuck tag, mute, show muted, muted kinds', async () => {
  for (const dark of [false, true]) {
    const theme = dark ? 'dark' : 'light';
    const { page, errs } = await open('superuser', { dark });
    await page.evaluate(l => { window.__list = l; window.__mutes = []; }, LIST3());
    await page.evaluate(() => window.navigateToPage('problem-reports'));
    await page.waitForSelector('#prb-tbl tr[data-id="7"]', { timeout: 5000 });
    check(/Stuck screen/.test(await page.evaluate(() => document.querySelector('#prb-tbl tr[data-id="7"]').textContent)), `[${theme}] a stuck report is tagged Stuck screen`);
    check(await page.evaluate(() => [...document.querySelectorAll('#prb-kind option')].some(o => o.value === 'stuck')), `[${theme}] the kind filter offers Stuck screens`);
    check(/4 reports of muted kinds hidden/.test(await page.evaluate(() => document.getElementById('prb-status').textContent)), `[${theme}] the status says how many muted reports are hidden`);
    await page.click('#prb-tbl tr[data-id="2"]');
    await page.click('#prb-tbl [data-prb-mute="2"]');
    await page.click('[role="dialog"] [data-act="ok"]');
    await page.waitForTimeout(300);
    eq(await page.evaluate(() => window.__mutes), [{ id: 2, mute: true }], `[${theme}] Mute this kind sends the report id (after the confirm)`);
    await page.click('#prb-show-muted');
    await page.waitForTimeout(300);
    check(/muted=show/.test(await page.evaluate(() => window.__lastList)), `[${theme}] Show muted asks with muted=show`);
    await page.click('#prb-muted summary');
    await page.click('#prb-muted [data-prb-unmute]');
    await page.waitForTimeout(300);
    eq(await page.evaluate(() => window.__mutes.at(-1)), { fingerprint: 'server|live-sales → no response', mute: false }, `[${theme}] Unmute in the Muted kinds panel sends the fingerprint`);
    const low = (await page.evaluate(CONTRAST, '#prb-pane')).filter(x => x.r < 4.5);
    eq(low, [], `[${theme}] every text in the pane is at least 4.5:1`);
    eq(errs, [], `[${theme}] no page errors`);
  }
});

await b.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
