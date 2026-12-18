// Hub › Website › Home Slides (website slice 4b), driven in a REAL BROWSER against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-site-slides.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// test-site-slides.mjs proves the worker: who may do what, the window, the feed, the revisions. It
// cannot see that the page sends the revision it showed, types times in the slide's own zone, asks
// before taking a slide off the site, keeps the keyboard on a moved row, hides itself from managers,
// or reads in both themes. That is here. Modelled on browser-bin-preview.mjs.
//
// 🛑 THE APP'S THEME IS A `.dark` CLASS FROM localStorage — set, then ASSERTED before measuring.
// Contrast is computed from getComputedStyle against the real composited ground, never a screenshot.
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
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [];
const check = (c, m) => { results.push([!!c, m]); };

// ── Fixtures: what the worker would answer (shapes from siteSlideView / siteSlideList) ──
const S = (id, phase, extra = {}) => ({
  id, headline: `Slide ${id}`, line: 'Tables, chairs and serveware', price: '$5–$40', buttonLabel: null, buttonUrl: null,
  store: null, photoId: 601, photoStore: 'BL4', photoType: 'retail', sort: id, status: phase === 'draft' || phase === 'pulled' ? phase : 'approved', phase,
  startsAt: '2026-12-01T14:00:00.000Z', endsAt: '2026-12-31T02:00:00.000Z', timezone: 'America/New_York',
  onSite: phase === 'live', offSite: null, revision: 2, createdBy: 'brian@bargainlane.com', createdAt: '2026-11-30T15:00:00.000Z',
  updatedAt: '2026-11-30T15:00:00.000Z', approvedBy: phase === 'draft' || phase === 'pulled' ? null : 'brian@bargainlane.com', approvedAt: null,
  pulledBy: null, pulledAt: null, pullReason: null, ...extra });
const SLIDES = [
  S(71, 'live', { headline: 'Ready to host', buttonLabel: 'Find a store', buttonUrl: '/stores' }),
  // South Bend is on Central and its page is off: inside its window, not on the site.
  S(72, 'live', { headline: 'At South Bend', store: 'BL2', timezone: 'America/Chicago', startsAt: '2026-12-01T15:00:00.000Z', onSite: false, offSite: 'store_not_public' }),
  S(73, 'scheduled', { headline: 'Holiday hours', startsAt: '2026-12-20T14:00:00.000Z', endsAt: '2026-12-27T02:00:00.000Z', revision: 3 }),
  S(74, 'draft', { headline: 'Bins every Friday', line: null, price: '$1–$12', photoId: 501, photoType: 'bins', revision: 1 }),
  S(75, 'expired', { headline: 'Black Friday', startsAt: '2026-11-27T10:00:00.000Z', endsAt: '2026-11-29T02:00:00.000Z' }),
  S(76, 'pulled', { headline: 'Wrong price', pulledBy: 'brian@bargainlane.com', pulledAt: '2026-11-30T18:00:00.000Z', pullReason: 'Price was wrong' }),
];
const STORES = { BL1: { timezone: 'America/New_York', public: true }, BL2: { timezone: 'America/Chicago', public: false },
  BL4: { timezone: 'America/Indiana/Indianapolis', public: true }, BL8: { timezone: 'America/New_York', public: false },
  BL14: { timezone: 'America/Detroit', public: true }, BL16: { timezone: 'America/Indiana/Indianapolis', public: true } };
const PHOTOS = [601, 602, 603].map(id => ({ id, store: 'BL4', type: 'retail' }))
  .concat([501, 502].map(id => ({ id, store: 'BL4', type: 'bins' })))
  .concat([{ id: 611, store: 'BL1', type: 'retail' }, { id: 701, store: 'BL4', type: 'event' }, { id: 702, store: 'BL4', type: 'team' }]);

function mocks({ who, dark, SLIDES, STORES, PHOTOS }) {
  try {
    localStorage.setItem('darkMode', String(dark));
    localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
  } catch (e) {}
  window.__calls = []; window.__posts = []; window.__stale = new Set(); window.__fail = {};
  // photo-upload goes out for real, to be answered at the route level (open()), so the multipart body the
  // page builds is what gets checked.
  const realFetch = window.fetch.bind(window);
  const st = { slides: JSON.parse(JSON.stringify(SLIDES)), next: 90 };
  window.__st = st;
  const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
  const find = id => st.slides.find(s => s.id === id);
  // The worker's wall time → UTC, for December only (EST −5, CST −6).
  const utc = (wall, tz) => new Date(`${wall}:00${tz === 'America/Chicago' ? '-06:00' : '-05:00'}`).toISOString();
  const list = (extra = {}) => J({ ok: true, ...extra, slides: st.slides.slice().sort((a, b) => a.sort - b.sort || (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : a.id - b.id)),
    stores: STORES, chainTimezone: 'America/New_York', maxOnSite: 5 });
  window.fetch = async (u, o = {}) => {
    const url = new URL(String(u), location.href);
    const action = url.searchParams.get('action');
    window.__calls.push(action + (action === 'site-slide-photos' ? `:${url.searchParams.get('store')}:${url.searchParams.get('type')}` : ''));
    const body = o.body && typeof o.body === 'string' ? JSON.parse(o.body) : null;
    if (body) window.__posts.push({ action, body });
    if (window.__stale.has(action)) { window.__stale.delete(action); return J({ error: 'Someone changed this slide first. Reload and try again.', code: 'STALE' }, 409); }
    if (window.__fail[action]) { const f = window.__fail[action]; delete window.__fail[action]; return J({ error: f.error, code: f.code }, f.status); }
    switch (action) {
      case 'auth-me': return J(who);
      case 'site-slides': return list();
      // The worker's site-slide-photos: retail, bins or event only (a team type is a 400), id and time only.
      case 'site-slide-photos': {
        const type = url.searchParams.get('type');
        if (!['retail', 'bins', 'event'].includes(type)) return J({ error: 'type is retail, bins, event' }, 400);
        return J({ ok: true, photos: PHOTOS.filter(p => p.store === url.searchParams.get('store') && p.type === type).map(p => ({ id: p.id, createdAt: '2026-11-30T12:00:00.000Z' })) });
      }
      case 'site-slide-save': {
        const tz = body.store ? STORES[body.store].timezone : 'America/New_York';
        const v = { headline: body.headline, line: body.line, price: body.price, buttonLabel: body.buttonLabel, buttonUrl: body.buttonUrl, store: body.store,
          photoId: body.photoId, photoStore: (PHOTOS.find(p => p.id === body.photoId) || {}).store || null, photoType: (PHOTOS.find(p => p.id === body.photoId) || {}).type || null, startsAt: utc(body.startsAt, tz), endsAt: utc(body.endsAt, tz), timezone: tz, status: 'draft', phase: 'draft', onSite: false, offSite: null, approvedBy: null };
        let s;
        if (body.id) { s = find(body.id); Object.assign(s, v); s.revision++; }
        else { s = { id: st.next++, sort: Math.max(0, ...st.slides.map(x => x.sort)) + 1, revision: 1, createdBy: who.email, ...v }; st.slides.push(s); }
        return list({ slide: s });
      }
      case 'site-slide-approve': {
        const s = find(body.id);
        const live = s.startsAt <= new Date().toISOString();
        Object.assign(s, { status: 'approved', phase: live ? 'live' : 'scheduled', onSite: live, approvedBy: who.email }); s.revision++;
        return list({ slide: s });
      }
      case 'site-slide-pull': { const s = find(body.id); Object.assign(s, { status: 'pulled', phase: 'pulled', onSite: false, pullReason: body.reason || null, pulledBy: who.email }); s.revision++; return list({ slide: s }); }
      case 'site-slide-order': { body.ids.forEach((id, i) => { find(id).sort = i + 1; }); return list(); }
      case 'photo-upload': return realFetch(u, o);
      default: return J({ error: 'Forbidden' }, 403);
    }
  };
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP438AARAwQCgAt7gX9iz9uhAAAAABJRU5ErkJggg==', 'base64');
const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open(who, { dark, width = 1440, height = 900, mobile = false, slides = SLIDES }) {
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // <img> requests skip the fetch stub: answer photos here, refuse everything else off-origin.
  // photo-upload is stubbed here too, at the route: up.list records each multipart body as the worker
  // would read it; up.reply is the answer; up.gate (a promise) holds the answer back.
  const up = { list: [], reply: { status: 200, body: { ok: true, id: 801, photo_type: 'event' } }, gate: null };
  await page.route(u => !u.href.startsWith(ORIGIN), async r => {
    const rq = r.request();
    if (/[?&]action=photo-upload\b/.test(rq.url())) {
      const fd = await new Response(rq.postDataBuffer(), { headers: { 'content-type': rq.headers()['content-type'] } }).formData();
      const ph = fd.get('photo'), th = fd.get('thumb');
      up.list.push({ store: fd.get('store'), photo_type: fd.get('photo_type'), note: fd.get('note'),
        photoType: ph && ph.type, photoName: ph && ph.name, photoBytes: ph && ph.size, thumbType: th ? th.type : null, keys: [...new Set(fd.keys())].sort() });
      if (up.gate) await up.gate;
      return r.fulfill({ status: up.reply.status, contentType: 'application/json', body: JSON.stringify(up.reply.body),
        headers: { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' } });
    }
    return /[?&]action=photo&/.test(rq.url())
      ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG, headers: { 'access-control-allow-origin': '*' } }) : r.abort();
  });
  await page.addInitScript(mocks, { who, dark, SLIDES: slides, STORES, PHOTOS });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__calls?.includes('auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(900);
  return { page, errs, up };
}
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const shot = (page, name) => process.env.SHOTS
  ? page.screenshot({ path: path.join(process.env.SHOTS, name + '.png'), fullPage: true }) : null;
const shown = (page, sel) => page.evaluate(s => { const e = document.querySelector(s); return !!(e && e.offsetParent); }, sel);
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() || '', sel);
const posts = (page, action) => page.evaluate(a => window.__posts.filter(p => p.action === a).map(p => p.body), action);
const settle = page => page.waitForTimeout(350);
// The app's own dialog (uiConfirm / uiAlert): answer it by its button's text. The LAST match: the app
// has other, hidden role=dialog sheets.
async function answer(page, button) {
  const dlg = page.locator('body > [role="dialog"][aria-modal="true"]').last();
  await dlg.waitFor({ state: 'visible', timeout: 3000 });
  const msg = await dlg.textContent();
  await dlg.locator('button', { hasText: button }).first().click();
  await settle(page);
  return msg;
}
async function openSL(page) {
  await page.evaluate(() => window.navigateToPage('home-slides'));
  await page.waitForTimeout(600);
}
const row = (page, id) => text(page, `#sld-list tr[data-id="${id}"]`);
const rowIds = page => page.evaluate(() => [...document.querySelectorAll('#sld-list tr[data-id]')].map(r => +r.dataset.id));
async function openSlide(page, id) { await page.click(`#sld-list tr[data-id="${id}"] .sld-open`); await settle(page); }

// Contrast against the real composited ground (browser-bin-preview.mjs's measure).
const CONTRAST = (sel) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; };
  const over = (f, b) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255], st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue;
      const a = c.length > 3 ? c[3] : 1; if (a === 0) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const out = [];
  for (const el of document.querySelectorAll(sel + ' *')) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && el.type !== 'checkbox' && el.type !== 'file' && (el.value || el.tagName === 'SELECT');
    if (!own && !field) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) continue;
    if (el.closest('button:disabled') || el.disabled) continue;   // disabled controls are exempt from 1.4.3
    const fg = parse(cs.color); if (!fg) continue;
    const g = ground(el); const [l1, l2] = [lum(over(fg, g)), lum(g)].sort((a, b) => b - a);
    const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
    out.push({ text: (el.value || el.textContent).trim().slice(0, 30), need: (px >= 24 || (bold && px >= 18.66)) ? 3 : 4.5,
               ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 });
  }
  return out;
};
let lowest = Infinity;
async function readable(page, sel, t) {
  const rows = await page.evaluate(CONTRAST, sel);
  const bad = rows.filter(r => r.ratio < r.need);
  if (rows.length) lowest = Math.min(lowest, ...rows.map(r => r.ratio));
  check(rows.length > 0 && bad.length === 0,
    `[${t}] ${sel} clears AA (${rows.length} nodes, worst ${rows.length ? Math.min(...rows.map(r => r.ratio)) : '—'}:1)`
    + bad.slice(0, 6).map(x => `\n      ✗ ${x.ratio}:1 need ${x.need} "${x.text}"`).join(''));
}

const SUPER = { authenticated: true, email: 'brian@bargainlane.com', name: 'Brian', role: 'superuser', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };
const ADMIN = { authenticated: true, email: 'a@bargainlane.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };
const MANAGER = { authenticated: true, email: 'dupont@bargainlane.com', name: 'Dee', role: 'manager', stores: ['BL4'], pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] };

for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';

  // ── 1. Desktop: the list, the legend, each slide's own clock, both themes ────
  await section(`1 ${t}`, async () => {
    const { page, errs } = await open(ADMIN, { dark });
    check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${t}] the .dark class matches the theme under test`);
    check(await page.evaluate(() => { const e = document.getElementById('nav-home-slides'); return !!e && !e.classList.contains('hidden'); }), `[${t}] an admin has Website › Home Slides in the sidebar`);
    // Store Settings sits between them since 2026-12-07 (aea29b0: Bin Preview → Store Preview, settings on their own page).
    check(await page.evaluate(() => document.getElementById('nav-home-slides').previousElementSibling.id === 'nav-store-settings'), `[${t}] next to Store Settings`);
    await openSL(page);
    check(await shown(page, '#page-home-slides'), `[${t}] the page opens`);
    check(JSON.stringify(await rowIds(page)) === '[71,72,73,74]', `[${t}] "Open" lists the slides in play, in the site's order (${JSON.stringify(await rowIds(page))})`);
    check(/On the site/.test(await row(page, 71)) && !/Not showing/.test(await row(page, 71)), `[${t}] a live slide reads "On the site"`);
    check(/On the site\s*Not showing/.test(await row(page, 72)), `[${t}] a live slide the site isn't getting says "Not showing"`);
    check(/Scheduled/.test(await row(page, 73)) && /Draft/.test(await row(page, 74)), `[${t}] scheduled and draft read so`);
    const r71 = await row(page, 71), r72 = await row(page, 72);
    check(/Tue, Dec 1, 9:00 AM → Wed, Dec 30, 9:00 PM/.test(r71), `[${t}] a chain-wide window is in Eastern time (${r71.slice(0, 120)})`);
    check(/Tue, Dec 1, 9:00 AM/.test(r72) && /South Bend only/.test(r72), `[${t}] a one-store window is in that store's time (Central) (${r72.slice(0, 120)})`);
    const legend = await text(page, '#sld-list .sld-legend');
    for (const w of ['Draft', 'Scheduled', 'On the site', 'Ended', 'Pulled', 'Not showing']) check(legend.includes(w), `[${t}] the legend explains "${w}"`);
    check(/1 on the site now \(at most 5\) · 1 scheduled · 1 draft\./.test(await text(page, '#sld-list .sld-status')), `[${t}] the status line counts what the site gets (${await text(page, '#sld-list .sld-status')})`);
    await readable(page, '#page-home-slides', t);
    // Second render: All, then back.
    await page.click('#sld-list [data-filter="all"]'); await settle(page);
    check(JSON.stringify(await rowIds(page)) === '[71,72,73,74,75,76]', `[${t}] "All" adds the ended and the pulled slide`);
    check(/Ended/.test(await row(page, 75)) && /Pulled/.test(await row(page, 76)), `[${t}] which read "Ended" and "Pulled"`);
    check(!(await page.$('#sld-list tr[data-id="75"] [data-move]')), `[${t}] an ended slide has no order arrows`);
    await readable(page, '#sld-list', `${t} all`);
    await page.click('#sld-list [data-filter="open"]'); await settle(page);
    await openSlide(page, 72);
    check(await shown(page, '#sld-detail'), `[${t}] opening a slide shows it`);
    check(/Not on the site: its store's page on the new site is switched off/.test(await text(page, '#sld-detail')), `[${t}] and says why the site isn't getting it`);
    check(/Central time/.test(await text(page, '#sld-detail')), `[${t}] naming the zone its times are in`);
    await readable(page, '#sld-detail', `${t} approved`);
    await openSlide(page, 74);
    check(await shown(page, '#sld-detail #sld-headline'), `[${t}] a draft opens as a form`);
    check(await page.evaluate(() => document.getElementById('sld-pstore').value === 'BL4' && document.querySelector('#sld-detail [data-ptype="bins"]').classList.contains('on')
      && document.querySelector('#sld-photos .sld-pick.on')?.dataset.photo === '501'), `[${t}] its picker opens on the photo's own store and type, with the photo picked`);
    check(await page.evaluate(() => [...document.querySelectorAll('#sld-detail input:not([type="datetime-local"]):not([type="file"])')].every(i => i.getAttribute('type') === 'text')), `[${t}] every text field says type="text" (§4.8 trap 1)`);
    await settle(page);
    await readable(page, '#sld-detail', `${t} form`);
    await shot(page, `sld-desktop-${t}`);
    check(errs.length === 0, `[${t}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });

  // ── 2. Phone: no sideways scroll, the form stacks, still readable ────────────
  await section(`2 ${t}`, async () => {
    const { page, errs } = await open(SUPER, { dark, width: 390, height: 844, mobile: true });
    await openSL(page);
    check(await shown(page, '#sld-list'), `[${t}] phone: the list shows`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    check(wide <= 390, `[${t}] phone: the page does not scroll sideways (${wide}px)`);
    await openSlide(page, 74);
    const wide2 = await page.evaluate(() => document.documentElement.scrollWidth);
    check(wide2 <= 390, `[${t}] phone: still no sideways scroll with the form open (${wide2}px)`);
    const clipped = await page.evaluate(() => {
      const box = document.getElementById('sld-detail').getBoundingClientRect();
      return [...document.querySelectorAll('#sld-detail button, #sld-detail input, #sld-detail select')]
        .filter(e => e.getClientRects().length && (e.getBoundingClientRect().right > box.right + 1 || e.getBoundingClientRect().left < box.left - 1))
        .map(e => (e.textContent || e.id).trim().slice(0, 24));
    });
    check(!clipped.length, `[${t}] phone: no control is cut off at the panel edge ${JSON.stringify(clipped.slice(0, 4))}`);
    const small = await page.evaluate(() => [...document.querySelectorAll('#sld-list [data-move], #sld-detail .sld-btn')]
      .filter(e => e.getClientRects().length && e.getBoundingClientRect().height < 32).map(e => e.textContent.trim()));
    check(!small.length, `[${t}] phone: every button is at least 32px tall ${JSON.stringify(small.slice(0, 4))}`);
    await readable(page, '#sld-list', `${t} phone`);
    await readable(page, '#sld-detail', `${t} phone`);
    await shot(page, `sld-phone-${t}`);
    check(errs.length === 0, `[${t}] phone: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
}

// ── 3. New slide: checks before sending, then a draft with Eastern wall times ──
await section('3 new', async () => {
  const { page, errs } = await open(ADMIN, { dark: true });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  const w = await page.evaluate(() => [document.getElementById('sld-start').value, document.getElementById('sld-end').value]);
  check(/^\d{4}-\d{2}-\d{2}T\d{2}:00$/.test(w[0]) && /T21:00$/.test(w[1]), `the window defaults to the next hour for a week (${JSON.stringify(w)})`);
  check(/Starts \(Eastern time\)/.test(await text(page, '#sld-detail')), 'and says it is Eastern time');
  await page.click('#sld-detail [data-act="save"]'); await settle(page);
  check((await posts(page, 'site-slide-save')).length === 0 && /headline/.test(await text(page, '#sld-detail .sld-msg')), '🛑 no headline: nothing is sent, and it says why');
  await page.fill('#sld-headline', 'Ready to host');
  await page.click('#sld-detail [data-act="save"]'); await settle(page);
  check((await posts(page, 'site-slide-save')).length === 0 && /photo/.test(await text(page, '#sld-detail .sld-msg')), '🛑 no photo: nothing is sent');
  const grid = await page.evaluate(() => [...document.querySelectorAll('#sld-photos .sld-pick')].map(x => +x.dataset.photo));
  check(JSON.stringify(grid) === '[601,602,603]', `the picker shows Dupont's retail photos first (${JSON.stringify(grid)})`);
  await page.click('#sld-detail [data-ptype="bins"]'); await settle(page);
  const bins = await page.evaluate(() => [...document.querySelectorAll('#sld-photos .sld-pick')].map(x => +x.dataset.photo));
  check(JSON.stringify(bins) === '[501,502]', `Bins shows the bin photos (${JSON.stringify(bins)})`);
  check(await page.evaluate(() => window.__calls.includes('site-slide-photos:BL4:bins')), 'asking site-slide-photos for that store and type');
  await page.click('#sld-detail [data-ptype="event"]'); await settle(page);
  const ev = await page.evaluate(() => [...document.querySelectorAll('#sld-photos .sld-pick')].map(x => +x.dataset.photo));
  check(JSON.stringify(ev) === '[701]' && await page.evaluate(() => window.__calls.includes('site-slide-photos:BL4:event')), `Event shows the event photos (${JSON.stringify(ev)})`);
  const segs = await page.evaluate(() => [...document.querySelectorAll('#sld-detail [data-ptype]')].map(x => x.dataset.ptype));
  check(JSON.stringify(segs) === '["retail","bins","event"]', `🛑 the picker offers retail, bins and event only, never team or other (${JSON.stringify(segs)})`);
  check(/team and other photos never go on the website/.test(await text(page, '#sld-detail')), 'and says so');
  await page.click('#sld-detail [data-ptype="bins"]'); await settle(page);
  await page.click('#sld-photos [data-photo="502"]'); await settle(page);
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.photo === '502'), 'the keyboard stays on the picked photo');
  check(await page.evaluate(() => document.querySelector('#sld-detail .sld-card-img').src.includes('id=502')), 'the hero card shows it');
  await page.fill('#sld-line', 'Tables, chairs and more');
  await page.fill('#sld-blabel', 'Find a store');
  await page.click('#sld-detail [data-act="save"]'); await settle(page);
  check((await posts(page, 'site-slide-save')).length === 0 && /both a label and a link/.test(await text(page, '#sld-detail .sld-msg')), '🛑 a label with no link: nothing is sent');
  await page.fill('#sld-burl', '/stores');
  check(/Ready to host/.test(await text(page, '#sld-detail .sld-card')) && /Find a store/.test(await text(page, '#sld-detail .sld-card')), 'the card follows the typing');
  await page.click('#sld-detail [data-act="save"]'); await settle(page); await settle(page);
  const sv = (await posts(page, 'site-slide-save'))[0];
  check(sv && JSON.stringify(Object.keys(sv).sort()) === '["buttonLabel","buttonUrl","endsAt","headline","line","photoId","price","startsAt","store"]'
    && sv.headline === 'Ready to host' && sv.line === 'Tables, chairs and more' && sv.price === null && sv.store === null && sv.photoId === 502
    && sv.buttonLabel === 'Find a store' && sv.buttonUrl === '/stores' && sv.startsAt === w[0] && sv.endsAt === w[1],
    `🛑 save sends the contract's fields, wall times as typed, empties as null, no id (${JSON.stringify(sv)})`);
  check(/Draft/.test(await row(page, 90)), 'the list shows the new draft');
  check(JSON.stringify(await rowIds(page)) === '[71,72,73,74,90]', 'last in the order');
  await page.click('#sld-detail [data-act="approve"]'); await settle(page);
  const ap = (await posts(page, 'site-slide-approve'))[0];
  check(ap && JSON.stringify(ap) === '{"id":90,"revision":1}', `🛑 approve sends exactly the id and the revision saved (${JSON.stringify(ap)})`);
  check(/On the site|Scheduled/.test(await row(page, 90)), 'and the list shows it approved');
  check(/Approved/.test(await text(page, '#sld-detail .sld-msg')), 'saying so');
  check(errs.length === 0, `new: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 4. A draft with unsaved changes is not approved ─────────────────────────
await section('4 dirty approve', async () => {
  const { page } = await open(ADMIN, { dark: false });
  await openSL(page);
  await openSlide(page, 74);
  await page.fill('#sld-headline', 'Bins every Friday!');
  await page.click('#sld-detail [data-act="approve"]'); await settle(page);
  check((await posts(page, 'site-slide-approve')).length === 0, '🛑 approve with unsaved changes sends nothing');
  check(/Save your changes first/.test(await text(page, '#sld-detail .sld-msg')), 'and says to save first');
  check(await page.evaluate(() => document.getElementById('sld-headline').value) === 'Bins every Friday!', 'keeping what was typed');
});

// ── 5. Editing an approved slide asks first, and sends the revision shown ─────
await section('5 edit approved', async () => {
  const { page } = await open(SUPER, { dark: true });
  await openSL(page);
  await openSlide(page, 72);
  await page.click('#sld-detail [data-act="edit"]'); await settle(page);
  const w = await page.evaluate(() => [document.getElementById('sld-start').value, document.getElementById('sld-end').value]);
  check(JSON.stringify(w) === '["2026-12-01T09:00","2026-12-30T20:00"]', `🛑 a South Bend slide's times are typed in Central (${JSON.stringify(w)})`);
  check(/Starts \(Central time\)/.test(await text(page, '#sld-detail')), 'labelled Central');
  check(/South Bend's page on the new site is switched off/.test(await text(page, '#sld-detail')), 'and the form says that store\'s page is off');
  check(/leaves the site until it is approved again/.test(await text(page, '#sld-detail')), 'and that saving takes it off the site');
  await page.fill('#sld-headline', 'At South Bend: new');
  await page.click('#sld-detail [data-act="save"]');
  await answer(page, 'Cancel');
  check((await posts(page, 'site-slide-save')).length === 0, 'cancelling the question sends nothing');
  await page.click('#sld-detail [data-act="save"]');
  const q = await answer(page, 'Save as draft');
  check(/off the home page/.test(q), `saving a live slide asks first (${q.slice(0, 90)})`);
  const sv = (await posts(page, 'site-slide-save'))[0];
  check(sv && sv.id === 72 && sv.revision === 2 && sv.store === 'BL2' && sv.startsAt === '2026-12-01T09:00' && sv.headline === 'At South Bend: new',
    `🛑 the edit carries the id and the revision shown (${JSON.stringify(sv)})`);
  check(/Draft/.test(await row(page, 72)), 'and the list shows it back to draft');
  // Switching to every store: the labels name Eastern.
  await page.selectOption('#sld-store', ''); await settle(page);
  check(/Starts \(Eastern time\)/.test(await text(page, '#sld-detail')), 'switching to every store switches the times to Eastern');
  check(await page.evaluate(() => document.getElementById('sld-headline').value) === 'At South Bend: new', 'without losing what was typed');
});

// ── 6. Pull: asks first, reason optional, then it is off the site ────────────
await section('6 pull', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openSL(page);
  await openSlide(page, 71);
  check(/On the home page now/.test(await text(page, '#sld-detail')), 'a live slide the site gets says so');
  await page.click('#sld-detail [data-act="pull"]');
  await answer(page, 'Cancel');
  check((await posts(page, 'site-slide-pull')).length === 0, 'cancelling the question sends nothing');
  await page.click('#sld-detail [data-act="pull"]');
  const q = await answer(page, 'Pull from site');
  check(/Ready to host/.test(q), `the question names the slide (${q.slice(0, 80)})`);
  check(JSON.stringify((await posts(page, 'site-slide-pull'))[0]) === '{"id":71}', 'a pull with no reason sends none');
  check(/Pulled/.test(await text(page, '#sld-detail')) && !(await page.$('#sld-detail [data-act="edit"]')), 'the detail shows it pulled, with no Edit');
  await page.click('#sld-list [data-filter="all"]'); await settle(page);
  await openSlide(page, 73);
  await page.fill('#sld-reason', 'Hours changed');
  await page.click('#sld-detail [data-act="pull"]');
  await answer(page, 'Pull from site');
  check(JSON.stringify((await posts(page, 'site-slide-pull'))[1]) === '{"id":73,"reason":"Hours changed"}', 'a reason, when given, is sent');
});

// ── 7. Order: ↑ ↓ send the whole order of the slides in play ────────────────
await section('7 order', async () => {
  const { page, errs } = await open(ADMIN, { dark: true });
  await openSL(page);
  check(await page.evaluate(() => document.querySelector('#sld-list [data-move="up"][data-id="71"]').disabled), 'the first slide cannot move up');
  check(await page.evaluate(() => document.querySelector('#sld-list [data-move="down"][data-id="74"]').disabled), 'the last cannot move down');
  await page.focus('#sld-list [data-move="down"][data-id="71"]');
  await page.keyboard.press('Enter'); await settle(page);
  const o = (await posts(page, 'site-slide-order'))[0];
  check(o && JSON.stringify(o) === '{"ids":[72,71,73,74]}', `↓ sends the new order of every slide in play (${JSON.stringify(o)})`);
  check(JSON.stringify(await rowIds(page)) === '[72,71,73,74]', 'the list redraws in the new order');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.id === '71'), 'the keyboard stays on the slide that moved');
  await page.keyboard.press('Enter'); await settle(page);
  check(JSON.stringify((await posts(page, 'site-slide-order'))[1]) === '{"ids":[72,73,71,74]}', 'and can move it again from there');
  await page.evaluate(() => { window.__fail['site-slide-order'] = { status: 400, code: 'UNKNOWN_SLIDE', error: 'Every id must be a slide' }; });
  await page.click('#sld-list [data-move="up"][data-id="74"]');
  const m = await answer(page, 'OK');
  check(/Every id must be a slide/.test(m), `a refused order says why (${m.slice(0, 70)})`);
  check(errs.length === 0, `order: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 8. Refusals: a stale revision reloads; the rest are said in place ───────
await section('8 stale', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openSL(page);
  await openSlide(page, 74);
  const before = await page.evaluate(() => window.__calls.filter(a => a === 'site-slides').length);
  await page.evaluate(() => window.__stale.add('site-slide-approve'));
  await page.click('#sld-detail [data-act="approve"]');
  const msg = await answer(page, 'OK');
  check(/changed/i.test(msg), `a 409 says someone changed it first (${msg.slice(0, 80)})`);
  const after = await page.evaluate(() => window.__calls.filter(a => a === 'site-slides').length);
  check(after > before, 'and reloads the list');
});
await section('8 window ended', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openSL(page);
  await openSlide(page, 74);
  await page.evaluate(() => { window.__fail['site-slide-approve'] = { status: 409, code: 'WINDOW_ENDED', error: "This slide's window has already ended. Change its times, save, then approve it." }; });
  await page.click('#sld-detail [data-act="approve"]'); await settle(page);
  check(/window has already ended/.test(await text(page, '#sld-detail .sld-msg')), "an ended window's refusal says why, in place");
  check(await shown(page, '#sld-detail #sld-start') && /Draft/.test(await row(page, 74)), 'leaving the form open and the slide a draft');
  await readable(page, '#sld-detail', 'dark window ended');
});
await section('8 bad link', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openSL(page);
  await openSlide(page, 74);
  await page.fill('#sld-blabel', 'Shop'); await page.fill('#sld-burl', 'https://evil.example/');
  await page.evaluate(() => { window.__fail['site-slide-save'] = { status: 400, code: 'BAD_BUTTON_URL', error: 'The button can link to a page of the site (like /stores), or to bargainlane.com, Mylty or BidFTA over https' }; });
  await page.click('#sld-detail [data-act="save"]'); await settle(page);
  check(/bargainlane\.com, Mylty or BidFTA/.test(await text(page, '#sld-detail .sld-msg')), "a refused link says the worker's reason in place");
  check(await page.evaluate(() => document.getElementById('sld-burl').value === 'https://evil.example/' && !document.querySelector('#sld-detail [data-act="save"]').disabled),
    'keeping the typing and the buttons');
});
for (const [code, error, want] of [['REVIEWER_ONLY', 'Forbidden', 'Only a Bargain Lane admin can work on home slides.'],
  ['NOT_MIGRATED', "Home slides aren't set up on the server yet: migration-096 has not run.", "isn't set up on the server yet: its database change (migration-096) hasn't run."],
  ['UNCLASSIFIED_ACTION', 'Forbidden', "the server half of this update is missing."]]) {
  await section(`8 ${code}`, async () => {
    const { page } = await open(ADMIN, { dark: false });
    await page.evaluate(([c, e]) => { window.__fail['site-slides'] = { status: c === 'NOT_MIGRATED' ? 503 : 403, code: c, error: e }; }, [code, error]);
    await openSL(page);
    const t = await text(page, '#sld-list');
    check(t.includes(want), `${code} is said plainly on the page (${t.slice(0, 110)})`);
    check(await page.evaluate(() => document.querySelector('#sld-list [data-act="new"]').disabled), `${code}: New slide is off`);
    await readable(page, '#sld-list', `light ${code}`);
  });
}

// ── 9. Stored text with quotes and markup stays text ────────────────────────
await section('9 hostile text', async () => {
  const evil = 'Lane "x" onmouseover="window.__pwned=1" <img src=x onerror="window.__pwned=1">';
  const slides = SLIDES.map(s => s.id === 74 ? { ...s, headline: evil, line: evil, buttonLabel: 'a"b', buttonUrl: '/stores" data-pwned="1' } : s);
  const { page } = await open(SUPER, { dark: true, slides });
  await openSL(page);
  await openSlide(page, 74);
  check(await page.evaluate(() => document.getElementById('sld-headline').value) === evil, '🛑 a headline with quotes and markup shows whole in its field');
  check(await page.evaluate(() => document.getElementById('sld-burl').value) === '/stores" data-pwned="1', '🛑 so does a link');
  await page.hover('#sld-list tr[data-id="74"]'); await page.hover('#sld-detail .sld-card'); await settle(page);
  check(!(await page.evaluate(() => window.__pwned || document.querySelector('[data-pwned], #page-home-slides img[onerror], #page-home-slides [onmouseover]'))), '🛑 and none of it becomes an attribute or runs');
});

// ── 10. Who sees it ─────────────────────────────────────────────────────────
await section('10 manager', async () => {
  const { page } = await open(MANAGER, { dark: false });
  check(await page.evaluate(() => document.getElementById('nav-home-slides').classList.contains('hidden')), '🛑 a store manager has no Home Slides in the sidebar');
  await openSL(page);
  check(!(await shown(page, '#page-home-slides')), '🛑 and the router refuses the page');
  check(!(await page.evaluate(() => window.__calls.includes('site-slides'))), 'so nothing is asked of the worker');
});

// ── 11. Upload from computer (Brian, 2026-12-01) ────────────────────────────
// One photo, Submit Photos' path, always saved as an EVENT photo of the picker's store, then picked.
const imgOf = (page, w, h, type = 'image/png') => page.evaluate(([w, h, type]) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = '#b4533a'; x.fillRect(0, 0, w, h); x.fillStyle = '#2f6f4e'; x.fillRect(0, 0, w / 2, h / 2);
  return c.toDataURL(type).split(',')[1];
}, [w, h, type]).then(b64 => Buffer.from(b64, 'base64'));
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const gridIds = page => page.evaluate(() => [...document.querySelectorAll('#sld-photos .sld-pick')].map(x => +x.dataset.photo));
const pickedIds = page => page.evaluate(() => [...document.querySelectorAll('#sld-photos .sld-pick.on')].map(x => +x.dataset.photo));
const tabOn = page => page.evaluate(() => [...document.querySelectorAll('#sld-detail [data-ptype]')].filter(x => x.classList.contains('on') && x.getAttribute('aria-pressed') === 'true').map(x => x.dataset.ptype));
const msgOf = page => page.evaluate(() => { const m = document.querySelector('#sld-detail .sld-msg'); return m ? [m.textContent.trim(), m.className] : null; });
const upBtn = page => page.evaluate(() => { const b = document.querySelector('#sld-detail [data-act="upload"]'); return b ? [b.textContent.trim(), b.disabled] : null; });
async function upload(page, file) { await page.setInputFiles('#sld-file', file); await settle(page); await settle(page); }

for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';
  for (const [w, h, mobile, label] of [[1440, 900, false, 'desktop'], [390, 844, true, 'phone']]) {
    await section(`11 upload, ${label} ${t}`, async () => {
      const { page, errs, up } = await open(ADMIN, { dark, width: w, height: h, mobile });
      await openSL(page);
      await page.click('#sld-list [data-act="new"]'); await settle(page);
      check(JSON.stringify(await upBtn(page)) === '["Upload from computer",false]', `[${label} ${t}] the form's photo picker has "Upload from computer"`);
      check(await page.evaluate(() => { const b = document.querySelector('#sld-detail [data-act="upload"]'); return b.closest('.sld-photobar') && b.previousElementSibling && !!b.previousElementSibling.querySelector('[data-ptype="event"]'); }),
        `[${label} ${t}] next to the Retail / Bins / Event tabs`);
      check(await page.evaluate(() => { const f = document.getElementById('sld-file'); return f.type === 'file' && f.hidden && !f.multiple && /image\/jpeg/.test(f.accept) && /image\/png/.test(f.accept) && /image\/webp/.test(f.accept) && /heic/.test(f.accept); }),
        `[${label} ${t}] it opens a hidden file input for one JPEG, PNG, WebP or HEIC`);
      check(/Saved to Dupont's Event photos, so it never joins a weekly bins or new-arrivals post\./.test(await text(page, '#sld-upnote')), `[${label} ${t}] the line under it says where the photo goes, and why`);
      // The best size for the site's hero (Brian, 2026-12-04): its box is 16:9 and shows the whole photo; the site's
      // largest copy is 960 px wide; over SP_UPLOAD_MAX px the upload is shrunk and re-saved as a JPEG.
      const size = await text(page, '#sld-sizenote');
      check(/^Best photo: landscape 16:9, 1920 × 1080 px\./.test(size) && /at least 960 px wide/.test(size) && /over 2048 px/.test(size)
        && /white bars/.test(size) && /PNG/.test(size) && /80 px tall/.test(size),
        `[${label} ${t}] the photo field says the best size: 16:9, 1920 × 1080, 960–2048 px wide, PNG for words (${JSON.stringify(size)})`);
      check(await page.evaluate(() => { const n = document.getElementById('sld-sizenote'), bar = document.querySelector('#sld-detail .sld-photobar');
        return !!(n && bar && n.offsetParent && n.parentElement === bar.parentElement && bar.nextElementSibling === n && n.nextElementSibling === document.getElementById('sld-upnote')); }),
        `[${label} ${t}] right under the Upload from computer row, above the Event-photos line`);
      check(await page.evaluate(() => String(SP_UPLOAD_MAX) === '2048'), `[${label} ${t}] (the 2048 it names is the upload's own cap, SP_UPLOAD_MAX)`);
      await readable(page, '#sld-detail', `${label} ${t} upload, before`);
      if (process.env.SHOTS) await page.locator('#sld-detail .sld-photobar').locator('xpath=..').screenshot({ path: path.join(process.env.SHOTS, `sld-upload-picker-${label}-${t}.png`) });
      check(JSON.stringify(await tabOn(page)) === '["retail"]', `[${label} ${t}] (the Retail tab is showing)`);
      await upload(page, { name: 'Holiday table.png', mimeType: 'image/png', buffer: await imgOf(page, 640, 480) });
      const p = up.list[0] || {};
      check(up.list.length === 1 && p.store === 'BL4' && p.photo_type === 'event' && p.note === 'Home slide',
        `[${label} ${t}] 🛑 one POST: the picker's store, photo_type=event although Retail was showing, the note (${JSON.stringify(p)})`);
      check(p.photoType === 'image/png' && p.thumbType === 'image/jpeg' && JSON.stringify(p.keys) === '["note","photo","photo_type","store","thumb"]',
        `[${label} ${t}] the photo as it is (already small), with a JPEG thumb (${p.photoType}, ${p.thumbType}, ${JSON.stringify(p.keys)})`);
      check(JSON.stringify(await tabOn(page)) === '["event"]', `[${label} ${t}] afterwards the Event tab is active (${JSON.stringify(await tabOn(page))})`);
      check(await page.evaluate(() => document.getElementById('sld-pstore').value) === 'BL4', `[${label} ${t}] for that store`);
      const g = await gridIds(page);
      check(g[0] === 801 && JSON.stringify(await pickedIds(page)) === '[801]', `[${label} ${t}] the new photo is first and picked (${JSON.stringify(g)})`);
      check(await page.evaluate(() => /[?&]id=801(&|$)/.test(document.querySelector('#sld-detail .sld-card-img')?.src || '')), `[${label} ${t}] and the card shows it`);
      const m = await msgOf(page);
      check(m && m[0] === 'Uploaded and picked.' && /sld-msg-good/.test(m[1]), `[${label} ${t}] "Uploaded and picked." in the page's message style (${JSON.stringify(m)})`);
      check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.photo === '801'), `[${label} ${t}] the keyboard lands on the picked photo`);
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${label} ${t}] no sideways scroll`);
      await readable(page, '#sld-detail', `${label} ${t} upload, after`);
      if (process.env.SHOTS) await page.locator('#sld-detail .sld-photobar').locator('xpath=..').screenshot({ path: path.join(process.env.SHOTS, `sld-upload-done-${label}-${t}.png`) });
      check(errs.length === 0, `[${label} ${t}] upload: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
    });
  }
}
await section('11 upload from Bins, list cached', async () => {
  const { page, up } = await open(ADMIN, { dark: true });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  await page.click('#sld-detail [data-ptype="event"]'); await settle(page);   // Dupont's event list, loaded: [701]
  await page.click('#sld-detail [data-ptype="bins"]'); await settle(page);
  const loads = () => page.evaluate(() => window.__calls.filter(c => c === 'site-slide-photos:BL4:event').length);
  const before = await loads();
  await upload(page, { name: 'big.png', mimeType: 'image/png', buffer: await imgOf(page, 2400, 1600) });
  const p = up.list[0] || {};
  check(p.photo_type === 'event' && p.store === 'BL4', `🛑 from the Bins tab it is still saved as event (${p.photo_type})`);
  check(p.photoType === 'image/jpeg' && /^big\.jpg$/.test(p.photoName) && p.thumbType === 'image/jpeg', `a large photo is downscaled to a JPEG first (${p.photoType} ${p.photoName})`);
  check(JSON.stringify(await gridIds(page)) === '[801,701]' && await loads() === before, `the cached Event list gets it first, without a reload (${JSON.stringify(await gridIds(page))})`);
});
await section('11 upload to another store', async () => {
  const { page, up } = await open(SUPER, { dark: false });
  await openSL(page);
  await openSlide(page, 74);
  await page.selectOption('#sld-pstore', 'BL1'); await settle(page);
  check(/Saved to Coliseum's Event photos/.test(await text(page, '#sld-upnote')), 'the line names the store picked');
  up.reply = { status: 200, body: { ok: true, id: 812, photo_type: 'event' } };
  await upload(page, { name: 'sign.jpg', mimeType: 'image/jpeg', buffer: await imgOf(page, 800, 600, 'image/jpeg') });
  check((up.list[0] || {}).store === 'BL1', `🛑 the POST carries the picker's store (${(up.list[0] || {}).store})`);
  check(await page.evaluate(() => document.getElementById('sld-pstore').value) === 'BL1' && JSON.stringify(await tabOn(page)) === '["event"]', "the picker shows Coliseum's Event photos");
  check(JSON.stringify(await pickedIds(page)) === '[812]', 'with the new photo picked, in place of the slide\'s old one');
  await page.click('#sld-detail [data-act="save"]'); await settle(page);
  const sv = (await posts(page, 'site-slide-save'))[0];
  check(sv && sv.id === 74 && sv.photoId === 812, `saving the slide sends the uploaded photo (${JSON.stringify(sv && { id: sv.id, photoId: sv.photoId })})`);
});
await section('11 refused before upload', async () => {
  const { page, up } = await open(ADMIN, { dark: true });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  const WANT = "This photo can't be shown on the website. Save it as a JPEG or PNG and try again.";
  await upload(page, { name: 'IMG_0412.HEIC', mimeType: 'image/heic', buffer: Buffer.from('ftypheic but not really a picture') });
  let m = await msgOf(page);
  check(up.list.length === 0 && m && m[0] === WANT && /sld-msg-bad/.test(m[1]), `🛑 a file the browser can't decode (HEIC) is refused, and nothing is sent (${up.list.length} POSTs, ${JSON.stringify(m)})`);
  check(JSON.stringify(await upBtn(page)) === '["Upload from computer",false]', 'and the button is back');
  await upload(page, { name: 'dance.gif', mimeType: 'image/gif', buffer: GIF });
  m = await msgOf(page);
  check(up.list.length === 0 && m && m[0] === WANT, `🛑 a GIF, passed through unchanged, is refused too (${up.list.length} POSTs)`);
  check(JSON.stringify(await pickedIds(page)) === '[]' && /No photo picked yet/.test(await text(page, '#sld-detail .sld-card')), 'nothing is picked');
  await readable(page, '#sld-detail', 'dark refused');
});
await section('11 worker refuses', async () => {
  const { page, up } = await open(ADMIN, { dark: false });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  up.reply = { status: 400, body: { error: 'Image too large (max 15MB)' } };
  await upload(page, { name: 'huge.png', mimeType: 'image/png', buffer: await imgOf(page, 640, 480) });
  const m = await msgOf(page);
  check(up.list.length === 1 && m && m[0] === 'Image too large (max 15MB)' && /sld-msg-bad/.test(m[1]), `🛑 a 400 shows the worker's own words (${JSON.stringify(m)})`);
  check(JSON.stringify(await pickedIds(page)) === '[]' && JSON.stringify(await tabOn(page)) === '["retail"]' && /No photo picked yet/.test(await text(page, '#sld-detail .sld-card')),
    'and picks nothing, leaving the picker as it was');
  await readable(page, '#sld-detail', 'light worker refused');
});
await section('11 keyboard', async () => {
  const { page, up } = await open(ADMIN, { dark: true });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  await page.focus('#sld-detail [data-ptype="event"]');
  await page.keyboard.press('Tab');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.act === 'upload'), 'Tab from the Event tab reaches "Upload from computer"');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.keyboard.press('Enter')]);
  check(!!chooser && !chooser.isMultiple(), 'Enter opens the file chooser, for one file');
  await chooser.setFiles({ name: 'k.png', mimeType: 'image/png', buffer: await imgOf(page, 640, 480) }); await settle(page); await settle(page);
  check(up.list.length === 1 && JSON.stringify(await pickedIds(page)) === '[801]', 'and the photo chosen that way is uploaded and picked');
});
await section('11 in flight', async () => {
  const { page, up } = await open(ADMIN, { dark: true });
  await openSL(page);
  await page.click('#sld-list [data-act="new"]'); await settle(page);
  let release; up.gate = new Promise(r => { release = r; });
  await page.setInputFiles('#sld-file', { name: 'slow.png', mimeType: 'image/png', buffer: await imgOf(page, 640, 480) }); await settle(page);
  check(JSON.stringify(await upBtn(page)) === '["Uploading…",true]', `while it uploads the button says "Uploading…" and is off (${JSON.stringify(await upBtn(page))})`);
  // Another slide opened mid-upload: the photo must not land in its form.
  await openSlide(page, 74);
  release(); await settle(page); await settle(page);
  check(up.list.length === 1, 'the upload still finished');
  check(JSON.stringify(await pickedIds(page)) === '[501]', `🛑 and was not attached to the slide opened meanwhile (${JSON.stringify(await pickedIds(page))})`);
  check(!/Uploaded and picked/.test(await text(page, '#sld-detail')), 'which is not told it was');
  check(JSON.stringify(await upBtn(page)) === '["Upload from computer",false]', 'and the button is back');
});
await section('11 only in the form', async () => {
  const { page } = await open(ADMIN, { dark: true });
  await openSL(page);
  await openSlide(page, 71);   // a live slide, shown read-only
  check(!(await page.$('#sld-detail [data-act="upload"]')) && !(await page.$('#sld-file')), 'a slide shown read-only has no upload');
  await page.click('#sld-detail [data-act="edit"]'); await settle(page);
  check(!!(await page.$('#sld-detail [data-act="upload"]')), 'editing it brings the picker, and the upload with it');
});

await b.close(); srv.close();
const failed = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  ✗  '} ${m}`);
console.log(`\nlowest contrast measured: ${lowest === Infinity ? '—' : lowest + ':1'}`);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
