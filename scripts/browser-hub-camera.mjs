// The Hub's own camera (Brian, 2026-12-29): photo buttons on a phone take the picture inside the page, because an older
// Android closed the Hub each time its camera app opened. In a REAL BROWSER, with Chrome's fake camera.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-hub-camera.mjs [folder for screenshots]
//   ONLY=4,8 runs just those sections.
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// What it can't show: a real phone's focus, light and memory. Those need a try on the phone.
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const shots = process.argv[2] || '';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh first.'); process.exit(2); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  const p = q.url.split('?')[0], f = path.join(root, p === '/' ? 'index.html' : p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
const PHOTO = path.join(repo, 'icon-192.png');

let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

function mocks({ who, theme, deny, caps }) {
  try {
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
    localStorage.setItem('darkMode', String(theme !== 'light')); localStorage.setItem('darkFlavor', theme === 'light' ? 'dark' : theme);
  } catch (e) {}
  window.__calls = []; window.__reports = []; window.__asked = []; window.__streams = []; window.__applied = []; window.__deny = deny || '';
  const md = navigator.mediaDevices, gum = md.getUserMedia.bind(md);
  md.getUserMedia = async c => {
    window.__asked.push(c.video);
    if (window.__deny) throw new DOMException('no', window.__deny);
    if (window.__slow) await new Promise(r => { window.__go = r; });
    const s = await gum(c); window.__streams.push(s); return s;
  };
  if (caps) {
    const T = MediaStreamTrack.prototype;
    T.getCapabilities = () => ({ torch: true, zoom: { min: 1, max: 5, step: 0.1 } });
    T.applyConstraints = async c => { window.__applied.push(c.advanced[0]); };
  }
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith('https://')) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action') || '';
    let body = null; try { body = o.body ? JSON.parse(o.body) : null; } catch (e) {}
    window.__calls.push({ action, body });
    if (action === 'auth-me') return J(who);
    if (action === 'problem-report') { window.__reports.push(body); return J({ ok: true }); }
    if (action === 'mos-list') return J({ ok: true, rows: [], months: [], truncated: false });
    if (action === 'mos-pallets') return J({ ok: true, pallets: [{ id: 1, name: 'PALLET ONE', item_no: '50201', cost_cents: 12550 }] });
    if (action === 'mos-pallet-scan') return J({ ok: true, fields: { barcode: 'PRM-1-2', item_no: '50201', pallet_name: 'PALLET ONE' },
      match: { id: 1, name: 'PALLET ONE', item_no: '50201', cost_cents: 12550 }, match_by: 'item' });
    if (action === 'bin-dump-scan' || action === 'truck-bol-scan' || action === 'truck-pallet-scan') return J({ ok: true, fields: {}, read: 0, of: 10 });
    if (action === 'pallet-home') return J({ ok: true, open: [], types: [], items: [], stores: ['BL1', 'BL4'] });
    return J({ ok: false, error: 'not in this harness' }, 404);
  };
}
const BL = { id: 'bl', name: 'Bargain Lane', unitNoun: 'store', unitCount: 6, connected: true };
const ADMIN = { authenticated: true, email: 'alex@example.com', name: 'Alex M', role: 'admin', stores: [], pages: {}, businesses: [BL] };

const b = await chromium.launch({ executablePath: CHROME, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=device-count=2'] });
const mine = new AsyncLocalStorage();
async function open(o = {}, ctx) {
  if (!ctx) {
    ctx = await b.newContext({ viewport: o.vp || (o.desktop ? { width: 1280, height: 900 } : { width: 384, height: 748 }), isMobile: !o.desktop, hasTouch: !o.desktop,
      timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
    mine.getStore().push(ctx);
  }
  const page = await ctx.newPage();
  page.errs = []; page.on('pageerror', e => page.errs.push(String(e)));
  page.choosers = 0; page.on('filechooser', () => { page.choosers++; });
  page.setDefaultTimeout(5000);
  await page.route(u => !u.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(mocks, { who: ADMIN, theme: 'light', ...o });
  await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForFunction(() => window.__calls && window.__calls.some(c => c.action === 'auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(700);
  return page;
}
const go = async (page, id) => { await page.evaluate(p => window.navigateToPage(p), id); await page.waitForTimeout(300); };
async function toTag(page) {
  await go(page, 'mos');
  await page.selectOption('#mos-store', 'BL4');
  await page.click('#mos-mode-pallet');
}
const state = page => page.evaluate(() => { const d = document.getElementById('hub-cam'); return d && d.open ? d.dataset.state : 'closed'; });
const until = (page, s) => page.waitForFunction(w => { const d = document.getElementById('hub-cam'); return (d && d.open ? d.dataset.state : 'closed') === w; }, s, { timeout: 5000 });
const live = page => page.evaluate(() => window.__streams.flatMap(s => s.getTracks()).filter(t => t.readyState === 'live').length);
const count = (page, a) => page.evaluate(x => window.__calls.filter(c => c.action === x).length, a);
const shown = page => page.evaluate(() => [...document.querySelectorAll('[id^="page-"]')].filter(n => n.offsetParent && !n.classList.contains('hidden')).map(n => n.id.slice(5))[0]);
const hide = (page, v) => page.evaluate(h => {
  Object.defineProperty(document, 'hidden', { value: h, configurable: true });
  Object.defineProperty(document, 'visibilityState', { value: h ? 'hidden' : 'visible', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, v);
async function take(page) {
  await until(page, 'live'); await page.click('#hc-shoot');
  await until(page, 'shot'); await page.click('#hc-use');
  await until(page, 'closed');
}
const running = [], only = (process.env.ONLY || '').split(',').filter(Boolean);
function section(name, fn) {
  if (only.length && !only.includes(name.split('.')[0])) return;
  const own = [];
  running.push(mine.run(own, async () => {
    try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
    for (const c of own) await c.close().catch(() => {});
  }));
}

section('1. the real buttons, start to finish', async () => {
  const page = await open();
  const sent = async (action, name, min) => {
    await page.waitForFunction(a => window.__calls.some(c => c.action === a), action, { timeout: 5000 });
    const img = await page.evaluate(async a => {
      const s = window.__calls.filter(c => c.action === a), i = new Image();
      i.src = 'data:image/jpeg;base64,' + s[0].body.image_b64; await i.decode();
      return { n: s.length, long: Math.max(i.width, i.height), start: s[0].body.image_b64.slice(0, 4) };
    }, action);
    check(img.n === 1 && img.long >= min && img.start === '/9j/', `🔑 ${name}: the picture reaches the reader, once, as a JPEG of ${min}px or more (${JSON.stringify(img)})`);
  };
  await toTag(page); await page.click('#mos-ptag-btn'); await take(page); await sent('mos-pallet-scan', 'Mark Out of Stock, pallet tag', 1200);
  await page.waitForFunction(() => !document.getElementById('mos-ptag-read').hidden, null, { timeout: 5000 });

  await page.click('#mos-mode-sticker'); await page.click('[onclick="mosPhotoPick()"]'); await take(page);
  await page.waitForFunction(() => /photo/i.test(document.getElementById('mos-status').textContent), null, { timeout: 5000 });

  await go(page, 'bin-dump'); await page.selectOption('#bd-store', 'BL4');
  await page.click('#bd-begin .bd-primary'); await take(page); await sent('bin-dump-scan', 'Bin Dump', 1200);
  await page.waitForFunction(() => document.getElementById('bd-modal').style.display === 'flex');
  await page.click('#bd-m-retake'); await until(page, 'live');
  await page.click('#hc-cancel'); await until(page, 'closed');
  check(await page.evaluate(() => document.getElementById('bd-modal').style.display === 'flex'), 'Retake over the open form, then Cancel: the form is still there');

  await go(page, 'inventory-receiver'); await page.click('#ir-begin .ir-primary'); await take(page); await sent('truck-bol-scan', 'Inventory Receiver, Bill of Lading', 1700);
  await page.evaluate(() => window.irBeginPallet()); await take(page); await sent('truck-pallet-scan', 'Inventory Receiver, pallet tag', 1200);
  const asked = await page.evaluate(() => window.__asked.map(v => v.width.ideal));
  eq([Math.max(...asked), asked.filter(w => w > 1920).length], [3840, 1], 'only the Bill of Lading asks the camera for more than 1080p');

  eq([page.choosers, await live(page), page.errs], [0, 0, []], "🔑 the phone's own camera never opened, no camera is left on, no page errors");
});

section('2. every photo field that opens a camera', async () => {
  const page = await open();
  const ids = ['bd-photo', 'ir-photo', 'pp-file', 'mos-photo', 'mos-ptag', 'ps-photo', 'fn-photo', 'bk-photo-file'];
  const inPage = await page.evaluate(() => [...document.querySelectorAll('input[type=file][capture]')].map(i => i.id));
  eq(inPage.filter(i => !ids.includes(i)), [], 'no photo field is missing from this list');
  for (const id of ids) {
    await page.evaluate(i => {
      const f = document.getElementById(i); f.setAttribute('capture', 'environment');
      f.onchange = null; window.__got = null;
      f.addEventListener('change', e => { e.stopImmediatePropagation(); const x = f.files[0]; window.__got = x ? [x.type, x.size > 5000, f.files.length] : 'none'; f.value = ''; }, { capture: true, once: true });
      f.click();
    }, id);
    await take(page).catch(e => { throw new Error(`#${id}: ${e.message}`); });
    eq(await page.evaluate(() => window.__got), ['image/jpeg', true, 1], `#${id} gets its photo`);
  }
  eq(page.choosers, 0, 'and none opened the camera app');
});

section('3. leaving without a photo', async () => {
  const page = await open(); await toTag(page);
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  eq(await live(page), 1, 'the camera is on');
  await page.click('#hc-cancel'); await until(page, 'closed'); await page.waitForTimeout(100);
  eq([await live(page), await count(page, 'mos-pallet-scan'), await page.evaluate(() => localStorage.getItem('hubBack'))], [0, 0, null], 'Cancel: camera off, nothing sent, no note left');
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await page.keyboard.press('Escape'); await until(page, 'closed'); await page.waitForTimeout(100);
  eq([await live(page), await shown(page), await page.evaluate(() => localStorage.getItem('hubBack'))], [0, 'mos', null], "🔑 the phone's Back (a close request) closes the camera, not the page");
  // The close event arrives a moment after the close: opened again in between, it is not the new camera's.
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await page.evaluate(() => { document.getElementById('hc-cancel').click(); document.getElementById('mos-ptag-btn').click(); });
  await page.waitForTimeout(700);
  eq([await state(page), await live(page)], ['live', 1], 'closed and opened again at once: the camera stays on');
  await page.click('#hc-cancel'); await until(page, 'closed');
  // Cancelled while the camera was still opening: nothing else would ever switch it off.
  await page.evaluate(() => { window.__slow = true; });
  await page.click('#mos-ptag-btn'); await until(page, 'opening');
  await page.click('#hc-cancel'); await until(page, 'closed');
  await page.evaluate(() => { window.__slow = false; window.__go(); }); await page.waitForTimeout(400);
  eq(await live(page), 0, '🛑 cancelled while opening: the camera that opens late is switched off');
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await page.evaluate(() => window.navigateToPage('dashboard')); await page.waitForTimeout(200);
  eq([await state(page), await live(page)], ['closed', 0], 'the page changing under it closes it');
  eq(page.errs, [], 'no page errors');
});

section('4. retake, and a double tap', async () => {
  const page = await open(); await toTag(page);
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await page.click('#hc-shoot'); await until(page, 'shot');
  eq(await live(page), 0, 'the camera is off while the picture is looked at');
  check(await page.evaluate(() => { const c = document.getElementById('hc-shot'); return c.offsetHeight > 100 && c.width >= 1080 && !document.getElementById('hc-video').offsetHeight; }), 'the picture itself is shown');
  await page.click('#hc-again'); await until(page, 'live');
  eq([await live(page), await count(page, 'mos-pallet-scan')], [1, 0], 'Retake: camera back on, nothing sent');
  await page.click('#hc-shoot'); await until(page, 'shot');
  await page.evaluate(() => { const u = document.getElementById('hc-use'); u.click(); u.click(); });
  await until(page, 'closed'); await page.waitForTimeout(600);
  eq(await count(page, 'mos-pallet-scan'), 1, 'two taps on Use photo send it once');
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await page.click('#hc-shoot'); await until(page, 'shot');
  await page.evaluate(() => { document.getElementById('hc-use').click(); document.getElementById('hc-again').click(); });
  await until(page, 'live'); await page.waitForTimeout(400);
  eq([await state(page), await count(page, 'mos-pallet-scan')], ['live', 1], 'Retake straight after Use photo: the old picture is not sent');
});

section('5. the app goes to the background', async () => {
  const page = await open(); await toTag(page);
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  await hide(page, true); await page.waitForTimeout(100);
  eq([await state(page), await live(page)], ['stopped', 0], '🔑 the camera goes off');
  await hide(page, false); await page.waitForTimeout(100);
  check(/background/.test(await page.textContent('#hc-say')), 'it says why');
  await page.click('#hc-again'); await until(page, 'live');
  await page.click('#hc-shoot'); await until(page, 'shot');
  await hide(page, true); await hide(page, false);
  eq(await state(page), 'shot', 'a picture already taken is kept');
  // The note about an open camera ends 15 seconds after the app comes back; the picture on screen still counts.
  check(await page.evaluate(() => { document.getElementById('mos-ptag').dispatchEvent(new Event('cancel', { bubbles: true })); return window.hubLog.cameraOpen(); }), 'and a new version still waits for it');
  await page.click('#hc-use'); await until(page, 'closed'); await page.waitForTimeout(500);
  eq(await count(page, 'mos-pallet-scan'), 1, 'and can still be used');
});

section("6. the phone's camera is still there", async () => {
  let page = await open(); await toTag(page);
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  let [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hc-phone')]);
  eq([await state(page), await live(page)], ['closed', 0], 'the Hub lets go of the camera first');
  await fc.setFiles(PHOTO); await page.waitForTimeout(600);
  eq(await count(page, 'mos-pallet-scan'), 1, 'its photo is read as before');

  for (const [name, says, reports] of [['NotAllowedError', /blocked/i, 0], ['NotReadableError', /did not open/i, 1]]) {
    page = await open({ deny: name }); await toTag(page);
    await page.click('#mos-ptag-btn'); await until(page, 'stopped');
    check(says.test(await page.textContent('#hc-say')), `${name}: it says so`);
    await page.evaluate(() => window.hubLog.flush());
    eq(await page.evaluate(() => window.__reports.filter(r => /camera/i.test(r.message)).map(r => r.message)), reports ? [`The Hub's camera did not open: ${name}`] : [], `${name}: ${reports ? 'reported' : "a person's own choice is not reported"}`);
    [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('#hc-phone')]);
    await fc.setFiles(PHOTO); await page.waitForTimeout(500);
    eq(await count(page, 'mos-pallet-scan'), 1, `${name}: the phone's camera still works`);
    await page.evaluate(() => { window.__deny = ''; });
    await page.click('#mos-ptag-btn'); await until(page, 'live');
    await page.click('#hc-cancel');
  }

  page = await open({ desktop: true }); await toTag(page);
  await Promise.all([page.waitForEvent('filechooser'), page.click('#mos-ptag-btn')]);
  eq(await state(page), 'closed', 'a computer still gets its file window');
});

section('7. the phone closes the Hub anyway', async () => {
  let page = await open(); await toTag(page);
  const ctx = page.context();
  await page.click('#mos-ptag-btn'); await until(page, 'live');
  const cdp = await ctx.newCDPSession(page), gone = page.waitForEvent('crash', { timeout: 8000 });
  cdp.send('Page.crash').catch(() => {}); await gone;
  page = await open({}, ctx);
  eq([await shown(page), await page.evaluate(() => window.__reports.map(r => [r.page, r.message]))],
    ['mos', [['mos', "Page closed while the Hub's own camera was open: #mos-ptag"]]], '🔑 it comes back, and the report says which camera it was');
});

section('8. nothing gets in its way', async () => {
  const page = await open({ caps: true }); await toTag(page);
  await page.click('#mos-mode-sticker');
  await page.click('#mos-scan-btn'); await page.waitForFunction(() => document.getElementById('mos-scan-lbl').textContent === 'Stop');
  await page.click('[onclick="mosPhotoPick()"]'); await until(page, 'live');
  eq(await live(page), 1, 'Scan QR is switched off first: one camera at a time');
  check(await page.evaluate(() => window.hubLog.cameraOpen()), 'a new version waits while it is open');
  // The left-edge swipe goes back a page everywhere else in the Hub.
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 380 }] });
  await touch('touchStart', 5); for (const x of [40, 120, 220, 320]) await touch('touchMove', x); await touch('touchEnd');
  await page.waitForTimeout(500);
  eq([await state(page), await shown(page)], ['live', 'mos'], 'a swipe from the edge does not go back a page behind it');

  await page.click('#hc-cancel'); await go(page, 'merch-scan');
  await page.click('#ps-barcode'); await page.waitForFunction(() => document.getElementById('ps-barcode').textContent === 'Stop');
  await page.click('#ps-camera'); await until(page, 'live');
  eq([await live(page), await page.evaluate(() => /Hold the barcode/.test(document.getElementById('page-merch-scan').innerText))], [1, false], "Price Scan's Photo ends its barcode scan, and its instructions");
  check(await page.isVisible('#hc-torch') && await page.isVisible('#hc-zoom') && await page.isVisible('#hc-lens'), 'light, zoom and lens are offered when the camera has them');
  await page.evaluate(() => { window.__applied.length = 0; });
  await page.click('#hc-torch');
  await page.evaluate(() => { const z = document.getElementById('hc-zoom'); z.value = 2.5; z.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(100);
  eq([await page.evaluate(() => window.__applied), await page.getAttribute('#hc-torch', 'aria-pressed')], [[{ torch: true }, { zoom: 2.5 }], 'true'], 'and they work');
  const id = () => page.evaluate(() => window.__streams.at(-1).getVideoTracks()[0].getSettings().deviceId);
  const first = await id();
  await page.click('#hc-lens'); await page.waitForFunction(n => window.__streams.length > n, await page.evaluate(() => window.__streams.length - 1)); await page.waitForTimeout(500); await until(page, 'live');
  check(await id() !== first && await live(page) === 1, 'Lens switches to the other camera');
  eq(await page.getAttribute('#hc-torch', 'aria-pressed'), 'false', 'and its light starts off');
  eq(page.errs, [], 'no page errors');
});

for (const theme of ['light', 'dark', 'oled', 'halloween']) section(`9. looks [${theme}]`, async () => {
  for (const vp of [{ width: 320, height: 568 }, { width: 384, height: 748 }, { width: 844, height: 390 }]) {
    const at = `[${theme} ${vp.width}×${vp.height}]`, page = await open({ theme, vp, caps: true });
    await toTag(page); await page.click('#mos-ptag-btn'); await until(page, 'live');
    for (const st of ['live', 'shot', 'stopped']) {
      if (st === 'shot') await page.click('#hc-shoot');
      if (st === 'stopped') { await page.click('#hc-again'); await until(page, 'live'); await hide(page, true); await hide(page, false); }
      await until(page, st); await page.waitForTimeout(150);
      if (shots && (theme === 'light' || theme === 'halloween')) await page.screenshot({ path: path.join(shots, `cam-${theme}-${vp.width}-${st}.png`) });
      const r = await page.evaluate(() => {
        const lum = c => { const f = c.map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
        const rgb = s => (s.match(/[\d.]+/g) || []).map(Number);
        const over = (t, u) => { const a = t[3] == null ? 1 : t[3]; return [0, 1, 2].map(i => t[i] * a + u[i] * (1 - a)); };
        const bg = n => { const up = []; for (let e = n; e; e = e.parentElement) up.unshift(rgb(getComputedStyle(e).backgroundColor)); return up.reduce((u, t) => t.length ? over(t, u) : u, [255, 255, 255]); };
        const d = document.getElementById('hub-cam'), box = d.getBoundingClientRect(), out = { low: [], small: [], off: [], n: 0, full: Math.round(box.width) === innerWidth && Math.round(box.height) === innerHeight };
        const rects = [];
        for (const e of d.querySelectorAll('button, input, #hc-say')) {
          if (!e.checkVisibility({ visibilityProperty: true }) || (e.id === 'hc-say' && !e.textContent)) continue;
          const q = e.getBoundingClientRect(); out.n++;
          if (q.left < 0 || q.top < 0 || q.right > innerWidth || q.bottom > innerHeight) out.off.push(e.id);
          if (e.id !== 'hc-say' && (q.height < 44 || q.width < 44)) out.small.push(`${e.id} ${Math.round(q.width)}x${Math.round(q.height)}`);
          for (const [oid, o] of rects) if (q.left < o.right - 1 && q.right > o.left + 1 && q.top < o.bottom - 1 && q.bottom > o.top + 1) out.off.push(`${e.id} over ${oid}`);
          rects.push([e.id, q]);
          if (!e.textContent.trim()) continue;
          const a = lum(over(rgb(getComputedStyle(e).color), bg(e))), z = lum(bg(e)), c = (Math.max(a, z) + .05) / (Math.min(a, z) + .05);
          if (c < 4.5) out.low.push(`${e.id} ${c.toFixed(2)}`);
        }
        return out;
      });
      check(r.full && r.n >= 2, `${at} ${st}: fills the screen (${r.n} controls)`);
      eq([r.low, r.small, r.off], [[], [], []], `${at} ${st}: 4.5:1, 44px to tap, on screen and apart`);
    }
    await page.context().close();
  }
});

await Promise.all(running);
await b.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
