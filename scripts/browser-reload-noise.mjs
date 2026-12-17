// The update reload no longer files "no response" Problem Reports for the calls it cuts off. A REAL BROWSER, with a
// REAL service-worker update driving the reload (controllerchange), both themes.
//
// 🛑 NOT PART OF `scripts/test.sh` — needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh && node scripts/browser-reload-noise.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// Problem Reports triage (2026-12-17): 85 of the 97 "no response" reports of Dec 14–17 came from a build one behind
// the live one and were sent the instant the page went away. On the first launch after a deploy the new service
// worker takes over and the page reloads itself (controllerchange) while its boot calls are still running; Safari
// cuts those calls off as the reload starts, with the page still visible, and the reporter filed each as the server
// not answering. Now every reload the page does itself goes through hubReload(), which marks the page as leaving.
//
// 🔑 Chromium only cuts the calls off later, at unload, so the page's fake worker does what Safari does: it fails the
// calls still running as the reload starts (beforeunload), before pagehide sends what the reporter has queued.
// What the reporter sends goes to this server's /__report, which survives the reload.
//   1. control, no reload: a call that fails while the page stays IS reported ("announcement → no response");
//   2. a real update (sw.js changes, registration.update()) reloads the page through controllerchange;
//   3. the boot call that reload cut off is NOT reported.
let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n');
  process.exit(2);
}
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';

import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) {
  console.error('\ndist/ is not built. Run: bash scripts/build.sh\n'); process.exit(2);
}
const types = { '.html':'text/html','.css':'text/css','.js':'text/javascript','.json':'application/json','.png':'image/png',
  '.svg':'image/svg+xml','.woff2':'font/woff2','.ttf':'font/ttf' };
let nextBuild = false;          // true: sw.js answers as the next deploy (a new CACHE_NAME)
let reports = [];               // what the reporter sent
const srv = http.createServer((q, s) => {
  if (q.method === 'POST' && q.url.startsWith('/__report')) {
    let body = ''; q.on('data', c => body += c);
    q.on('end', () => { try { reports.push(JSON.parse(body)); } catch (_) {} s.writeHead(200, { 'Content-Type': 'application/json' }); s.end('{"ok":true}'); });
    return;
  }
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  if (q.url.split('?')[0] === '/sw.js') {
    let src = fs.readFileSync(f, 'utf8');
    if (nextBuild) src = src.replace(/const CACHE_NAME = '([^']+)'/, "const CACHE_NAME = '$1-next'");
    s.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' });
    return s.end(src);
  }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(8098, r));
const URL_ = 'http://localhost:8098/';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };

const b = await chromium.launch({ executablePath: CHROME });

async function context(theme, serviceWorkers) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers });
  await ctx.addInitScript((theme) => {
    try { localStorage.setItem('darkMode', String(theme !== 'light')); localStorage.setItem('bioPromptDismissed', '1'); } catch (e) {}
    const real = window.fetch.bind(window);
    const J = (v) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
    // Calls held open until the page fails them: the boot's announcement read.
    window.__held = [];
    window.__failHeld = () => window.__held.splice(0).forEach(f => f());
    // What Safari does to the calls still running as a reload starts.
    window.addEventListener('beforeunload', () => window.__failHeld());
    window.fetch = async (u, o) => {
      const s = String(u);
      if (!s.includes('api.retjghub.com')) return real(u, o);
      if (s.includes('action=problem-report')) {
        return real('/__report', { method: 'POST', body: o && o.body, keepalive: true, headers: { 'content-type': 'application/json' } });
      }
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'm@example.com', name: 'M', role: 'manager', stores: ['BL1'], pages: {},
        businesses: [{ id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true }] });
      if (s.includes('action=announcement')) return new Promise((_, rej) => window.__held.push(() => rej(new TypeError('Load failed'))));
      return J({ ok: true });
    };
  }, theme);
  return ctx;
}
const ready = (page) => page.waitForFunction(() => window.__held && window.__held.length > 0, { timeout: 20000 });
const noResponse = () => reports.filter(r => r && r.kind === 'server' && /announcement → no response/.test(r.message || ''));

for (const theme of ['light', 'dark']) {
  console.log(`\n── ${theme} ──`);

  // 1. Control: the same failure with no reload is still a report.
  {
    reports = [];
    const ctx = await context(theme, 'block');
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(String(e)));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await ready(page);
    await page.evaluate(() => window.__failHeld());
    await page.waitForTimeout(300);
    await page.evaluate(() => window.hubLog.flush());
    await page.waitForTimeout(500);
    ok(noResponse().length === 1, `control: a call that fails while the page stays is reported (${noResponse().length})`);
    ok(errs.length === 0, `control: no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }

  // 2–3. A real update reload.
  {
    reports = []; nextBuild = false;
    const ctx = await context(theme, 'allow');
    const page = await ctx.newPage();
    const errs = []; page.on('pageerror', e => errs.push(String(e)));
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 30000 });
    // The update reload is wired only on a page that LOADED controlled, as an installed app's launch is.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page);
    const before = await page.evaluate(() => performance.timeOrigin);
    reports = [];

    nextBuild = true;
    const navigated = page.waitForNavigation({ timeout: 30000 }).then(() => true, () => false);
    await page.evaluate(() => navigator.serviceWorker.getRegistration().then(r => r.update()));
    const didReload = await navigated;
    await page.waitForLoadState('domcontentloaded');
    const after = await page.evaluate(() => performance.timeOrigin);
    const caches = await page.evaluate(() => caches.keys());
    ok(didReload && after !== before && caches.some(k => /-next$/.test(k)),
      `a new sw.js reloads the page through controllerchange (${caches.join(', ')})`);
    await page.waitForTimeout(1500);   // the reporter's keepalive send from the old page
    ok(noResponse().length === 0, `the boot call the update reload cut off is not reported (${noResponse().length})`
      + (noResponse().length ? ': ' + noResponse().map(r => r.message).join(' | ') : ''));
    ok(errs.length === 0, `no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`);
    await ctx.close();
  }
}

await b.close();
srv.close();
console.log(fail ? `\n${fail} FAILED` : `\nall ${pass} checks passed`);
process.exit(fail ? 1 : 0);
