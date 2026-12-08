// A finger swipe on the app's own content scrolls the page on a phone, driven in a REAL BROWSER.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately — it needs playwright-core and a Chromium,
// like every browser-*.mjs. Run it by hand after touching #main-scroll, #app's layout or any
// overscroll-behavior rule:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-main-scroll-swipe.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// 🔑 WHY IT EXISTS. #app is `min-h-screen flex`, so #main-scroll (`flex-1 overflow-y-auto`) grows
// with its content and never scrolls: the DOCUMENT does. On a phone #main-scroll also carried
// `max-lg:overscroll-contain` (May 2026, against swipe-down refreshing the page). That was inert
// while browsers ignored overscroll-behavior on a box with nothing to scroll. Chrome now honours it
// (blink-dev PSA "Respect overscroll-behavior on non-scrollable scroll containers", Sept 2025), so
// the scroll chain ended at #main-scroll and a swipe that started on any page's content never moved
// the page. Measured in Chrome 158 on 2026-12-08: scrollY stayed 0. Native pull-to-refresh is off
// through `html, body { overscroll-behavior-y: none }`, which this check also pins.
//
// Emulated touch is not a phone: CDP touch events are trusted and really scroll, but a device's
// gesture handling (direction lock, momentum) is not reproduced here.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error(
    '\nThis check needs playwright-core, which is not a dependency of this repo.\n\n' +
    '  npm install --no-save playwright-core\n' +
    '  bash scripts/build.sh < /dev/null\n' +
    '  node scripts/browser-main-scroll-swipe.mjs\n\n' +
    'A Chromium is also needed: PLAYWRIGHT_CHROMIUM=<path>, or `npx playwright install chromium`.\n');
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
const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };

// A signed-in manager; every other worker call answers an empty ok.
function mocks({ dark }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  const J = x => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } });
  const real = window.fetch;
  window.fetch = async (u, o) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith('https://')) return real(u, o);
    if (new URL(s).searchParams.get('action') === 'auth-me') {
      window.__authed = true;
      return J({ authenticated: true, email: 'manager@example.com', name: 'Alex M', role: 'manager', stores: ['BL1', 'BL4'], pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] });
    }
    return J({ ok: true });
  };
}

const b = await chromium.launch({ executablePath: CHROME });
async function open({ phone, dark = false }) {
  const ctx = await b.newContext(Object.assign({ serviceWorkers: 'block' },
    phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 900 } }));
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { dark });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__authed && typeof window.navigateToPage === 'function'
    && !document.getElementById('app').classList.contains('hidden'), null, { timeout: 10000 });
  await page.waitForTimeout(700);
  // A long page: content inside #main-scroll, as every real page's is.
  await page.evaluate(() => {
    document.getElementById('main-scroll').insertAdjacentHTML('beforeend', '<div id="fx-long" style="height:3000px"></div>');
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(100);
  return { ctx, page, errs };
}

// Touch goes through the DevTools protocol, so the events are trusted and really scroll.
async function touch(cdp, page, x0, y0, x1, y1, { end = true, n = 10 } = {}) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= n; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + (x1 - x0) * i / n, y: y0 + (y1 - y0) * i / n }] });
    await page.waitForTimeout(16);
  }
  if (end) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await page.waitForTimeout(450); }
}

for (const dark of [false, true]) {
  const T = dark ? '[phone, dark]' : '[phone, light]';
  const { ctx, page, errs } = await open({ phone: true, dark });
  const cdp = await ctx.newCDPSession(page);
  const g = await page.evaluate(() => {
    const ms = document.getElementById('main-scroll'), at = document.elementFromPoint(200, 600);
    return {
      docRoom: document.scrollingElement.scrollHeight - window.innerHeight,
      msRoom: ms.scrollHeight - ms.clientHeight,
      onContent: !!at && ms.contains(at),
      msOB: getComputedStyle(ms).overscrollBehaviorY,
      htmlOB: getComputedStyle(document.documentElement).overscrollBehaviorY,
      bodyOB: getComputedStyle(document.body).overscrollBehaviorY,
    };
  });
  // Preconditions: the shape this check is about, or it proves nothing.
  check(g.docRoom > 1000, `${T} precondition: the document has room to scroll (${g.docRoom}px)`);
  check(g.msRoom <= 1, `${T} precondition: #main-scroll has nothing to scroll itself — the document is the scroller (${g.msRoom}px)`);
  check(g.onContent, `${T} precondition: the swipe starts on #main-scroll's content`);

  // The bug: a swipe up on the content must move the page.
  await touch(cdp, page, 200, 600, 200, 300);
  const y = await page.evaluate(() => window.scrollY);
  check(y > 100, `${T} a swipe up on the app's content scrolls the page (scrollY ${y})`);
  check(g.msOB === 'auto', `${T} #main-scroll does not end the scroll chain (overscroll-behavior-y ${g.msOB})`);

  // What the contain was for stays done: native pull-to-refresh is off at the root…
  check(g.htmlOB === 'none' && g.bodyOB === 'none', `${T} html and body keep overscroll-behavior-y none (native pull-to-refresh off): ${g.htmlOB} / ${g.bodyOB}`);
  // …and the app's own pull-to-refresh still answers a pull at the top.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);
  await touch(cdp, page, 200, 250, 200, 450, { end: false });
  const ptr = await page.evaluate(() => document.getElementById('ptr-indicator').classList.contains('ptr-visible'));
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  check(ptr, `${T} a pull down at the top still shows the app's own pull-to-refresh`);

  check(errs.length === 0, `${T} no page errors: ${errs.join(' | ')}`);
  await ctx.close();
}

// Desktop: the window is the scroller there too, and the wheel must reach it (the May 2026 desktop lock).
{
  const { ctx, page, errs } = await open({ phone: false });
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(400);
  const y = await page.evaluate(() => window.scrollY);
  check(y > 100, `[desktop] the wheel over the content scrolls the page (scrollY ${y})`);
  check(errs.length === 0, `[desktop] no page errors: ${errs.join(' | ')}`);
  await ctx.close();
}

await b.close();
srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
