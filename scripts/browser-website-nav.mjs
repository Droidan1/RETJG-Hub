// The Hub's "Website" sidebar group (Brian, 2026-12-02): "create a new sidebar option for 'Website' then move
// the pages inside Marketing for the website in to the Website sidebar". Bin Preview and Home Slides leave
// Marketing for a group of their own, right after it; every page keeps its key, deep link and audience.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-website-nav.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//
// The phone Menu's grouping is pinned in browser-mobile-menu.mjs (it is built from this sidebar); this file
// covers the desktop sidebar, the 390 px phone Menu for the people whose access differs, and contrast.
// Contrast is computed from getComputedStyle against the composited ground, never a screenshot, and never
// the local tailwind.css (dist/ is built fresh by build.sh, with its dark: variants).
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
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0].split('#')[0]);
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;

const results = [];
const check = (c, m) => { results.push([!!c, m]); };
const eq = (got, want, m) => { const same = JSON.stringify(got) === JSON.stringify(want); check(same, `${m}${same ? '' : `  (got ${JSON.stringify(got)}, want ${JSON.stringify(want)})`}`); };

const BL = { id: 'bl', name: 'Bargain Lane' }, ECOM = { id: 'ecom', name: 'E-Commerce' };
const WHO = {
  superuser: { role: 'superuser', stores: null, businesses: [BL, ECOM] },
  admin: { role: 'admin', stores: null, businesses: [BL] },
  // Dupont (BL4) is the Bin Preview pilot store: its managers make previews (bpCanOpen).
  pilot: { role: 'manager', stores: ['BL4'], businesses: [BL] },
  // Coliseum (BL1) runs bin tickets but not Bin Preview: Bin Tickets only.
  manager: { role: 'manager', stores: ['BL1'], businesses: [BL] },
  // South Bend (BL2) has neither: no Website pages at all.
  outsider: { role: 'manager', stores: ['BL2'], businesses: [BL] },
};

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
async function open(who, { dark = true, width = 1440, height = 900, mobile = false, biz = 'bl', hash = '' } = {}) {
  const u = WHO[who];
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.route(x => !x.href.startsWith(ORIGIN), r => r.abort());
  await page.addInitScript(({ dark, biz, u }) => {
    try {
      localStorage.setItem('darkMode', String(dark));
      localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1');
      localStorage.setItem('ptrHintShown', '1'); localStorage.setItem('swipeBackHintShown', '1');   // first-run chips, out of the screenshots
      sessionStorage.setItem('retjg.activeBusiness', biz);
    } catch (e) {}
    window.__calls = [];
    window.fetch = async (url) => {
      const s = String(url);
      window.__calls.push((/action=([\w-]+)/.exec(s) || [])[1] || s);
      const J = v => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
      if (s.includes('auth-me')) return J({ authenticated: true, email: 'dana.ruiz@example.com', name: 'Dana Ruiz', role: u.role,
        associate: false, pages: {}, businesses: u.businesses, ...(u.stores && { stores: u.stores }) });
      if (s.includes('action=weekly-summary')) return J({ ok: true, from: '2026-09-14', to: '2026-09-20', stores: {}, totals: {} });
      return J({ ok: true });
    };
  }, { dark, biz, u });
  await page.goto(ORIGIN + '/index.html' + hash, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__calls?.includes('auth-me'), null, { timeout: 10000 });
  await page.waitForTimeout(900);
  return { page, errs };
}
async function section(name, fn) {
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const settle = page => page.waitForTimeout(300);
const SHOTS = process.env.SHOTS;

// What the sidebar shows: top-level order, each group's visible children, and what is hidden.
const sidebar = page => page.evaluate(() => {
  const vis = n => !!n && !n.classList.contains('hidden');
  const groups = [...document.querySelectorAll('#sidebar nav > [id$="-group"]')].map(g => g.id);
  const kids = id => [...document.querySelectorAll(`#${id} .nav-subitem[data-page]`)].map(n => n.dataset.page);
  const shownKids = id => [...document.querySelectorAll(`#${id} .nav-subitem[data-page]`)].filter(vis).map(n => n.dataset.page);
  return {
    groups, websiteAfterMarketing: groups.indexOf('nav-website-group') === groups.indexOf('nav-marketing-group') + 1,
    website: kids('nav-website-sub'), marketing: kids('nav-marketing-sub'),
    websiteShown: vis(document.getElementById('nav-website-group')) && vis(document.getElementById('nav-website')),
    marketingShown: vis(document.getElementById('nav-marketing-group')),
    websiteKids: shownKids('nav-website-sub'), marketingKids: shownKids('nav-marketing-sub'),
  };
});
const visiblePages = page => page.$$eval('[id^="page-"]', ps => ps.filter(p => !p.classList.contains('hidden')).map(p => p.id));
const navState = (page, item) => page.evaluate(id => {
  const sub = document.getElementById('nav-website-sub'), chev = document.getElementById('nav-website-chev');
  return { open: !sub.classList.contains('hidden'), chev: chev.style.transform,
    active: [...document.querySelectorAll('#sidebar .nav-item.active')].map(n => n.id || n.dataset.page), item: document.getElementById(id).classList.contains('active') };
}, item);

// Contrast of each visible text node under sel, against its composited ground.
const CONTRAST = (sel) => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, bb]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(bb);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; };
  const over = (f, g) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + g[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255], st = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue;
      const a = c.length > 3 ? c[3] : 1; if (a === 0) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } }
    for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n;
    while ((n = w.nextNode())) {
      if (!n.textContent.trim()) continue;
      const e = n.parentElement, cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || !e.getClientRects().length) continue;
      const fg = parse(cs.color); if (!fg) continue;
      const g = ground(e); const [l1, l2] = [lum(over(fg, g)), lum(g)].sort((a, c) => c - a);
      const px = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight, 10) >= 700;
      out.push({ text: n.textContent.trim().slice(0, 30), need: (px >= 24 || (bold && px >= 18.66)) ? 3 : 4.5, ratio: Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100 });
    }
  }
  return out;
};
let lowest = Infinity;
async function readable(page, sel, t) {
  const rows = await page.evaluate(CONTRAST, sel);
  const bad = rows.filter(r => r.ratio < r.need);
  if (rows.length) lowest = Math.min(lowest, ...rows.map(r => r.ratio));
  check(rows.length > 0 && bad.length === 0, `[${t}] ${sel} clears AA (${rows.length} nodes, worst ${rows.length ? Math.min(...rows.map(r => r.ratio)) : '—'}:1)`
    + bad.slice(0, 6).map(x => `\n      ✗ ${x.ratio}:1 need ${x.need} "${x.text}"`).join(''));
}

for (const dark of [true, false]) {
  const t = dark ? 'dark' : 'light';

  // ── 1. Desktop: the group, after Marketing, with exactly its two pages; the look matches Marketing's ──
  await section(`1 desktop ${t}`, async () => {
    const { page, errs } = await open('superuser', { dark });
    check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === dark, `[${t}] the .dark class matches the theme under test`);
    const s = await sidebar(page);
    check(s.websiteAfterMarketing, `[${t}] Website is a top-level group right after Marketing (${JSON.stringify(s.groups)})`);
    eq(s.website, ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'deals-emails', 'bin-tickets', 'bin-checkin'], `[${t}] 🛑 Website holds exactly Store Preview, Store Settings, Home Slides, then Analytics, Deals Emails, Bin Tickets and Check in`);
    eq(s.marketing, ['marketing', 'flow-calendar', 'comments', 'content', 'submit-photos'], `[${t}] 🛑 Marketing no longer lists them, and keeps the rest in order`);
    check(s.websiteShown && s.marketingShown, `[${t}] a superuser sees both groups`);
    eq(s.websiteKids, ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'deals-emails', 'bin-tickets', 'bin-checkin'], `[${t}] and all eight Website pages`);
    const head = await page.evaluate(() => {
      const w = document.getElementById('nav-website'), m = document.getElementById('nav-marketing');
      const pick = e => { const cs = getComputedStyle(e), r = e.getBoundingClientRect(), svg = e.querySelector('.nav-icon svg').getBoundingClientRect();
        return { color: cs.color, size: cs.fontSize, weight: cs.fontWeight, h: Math.round(r.height), pl: cs.paddingLeft, svg: [Math.round(svg.width), Math.round(svg.height)], chev: !!e.querySelector('.nav-chev svg') }; };
      return { label: w.querySelector('.nav-label').textContent.trim(), globe: !!w.querySelector('.nav-icon svg circle[r="10"]'), w: pick(w), m: pick(m),
        onclick: w.getAttribute('onclick'), cls: w.className === m.className };
    });
    check(head.label === 'Website' && head.globe, `[${t}] the header says "Website", with a globe icon`);
    eq(head.w, head.m, `[${t}] and looks exactly like Marketing's header (colour, size, weight, height, icon, chevron)`);
    check(head.cls && /toggleWebsiteMenu/.test(head.onclick || ''), `[${t}] same classes, its own toggle`);
    // Collapsed as shipped; the header opens and closes it, rotating the chevron like Marketing's.
    eq(await navState(page, 'nav-bin-preview').then(x => [x.open, x.chev]), [false, ''], `[${t}] it starts closed`);
    await page.click('#nav-website'); await settle(page);
    eq(await navState(page, 'nav-bin-preview').then(x => [x.open, x.chev]), [true, 'rotate(90deg)'], `[${t}] a click on the header opens it`);
    await readable(page, '#nav-website-group', `${t} website group`);
    await readable(page, '#nav-marketing', `${t} marketing header`);
    if (SHOTS) {
      await page.click('#nav-marketing'); await settle(page);
      await page.locator('#sidebar').screenshot({ path: path.join(SHOTS, `sidebar-desktop-${t}.png`) });
      await page.click('#nav-marketing'); await settle(page);
    }
    await page.click('#nav-website'); await settle(page);
    eq(await navState(page, 'nav-bin-preview').then(x => [x.open, x.chev]), [false, ''], `[${t}] and a second click closes it`);

    // ── 2. Each item opens its page, with Website expanded and the item active ──
    for (const [id, pg] of [['nav-bin-preview', 'bin-preview'], ['nav-store-settings', 'store-settings'], ['nav-home-slides', 'home-slides'], ['nav-site-jukebox', 'site-jukebox'], ['nav-site-analytics', 'site-analytics'], ['nav-deals-emails', 'deals-emails']]) {
      await page.evaluate(() => window.toggleWebsiteMenu(true));
      await page.click(`#${id}`); await page.waitForTimeout(600);
      eq(await visiblePages(page), [`page-${pg}`], `[${t}] clicking ${pg} opens its page`);
      const st = await navState(page, id);
      check(st.open && st.chev === 'rotate(90deg)' && st.item && st.active.length === 1, `[${t}] with Website open and only ${id} active (${JSON.stringify(st)})`);
      await readable(page, '#nav-website-group', `${t} ${pg} active`);
      // Reached any other way (a menu row, a link), the owning group opens itself.
      await page.evaluate(() => { window.navigateToPage('dashboard'); window.toggleWebsiteMenu(false); });
      await page.evaluate(p => window.navigateToPage(p), pg); await page.waitForTimeout(600);
      const st2 = await navState(page, id);
      check(st2.open && st2.item, `[${t}] navigateToPage('${pg}') with Website closed opens Website and lights the item (${JSON.stringify(st2)})`);
      check(await page.evaluate(() => document.getElementById('nav-marketing-sub').classList.contains('hidden')), `[${t}]   and leaves Marketing shut`);
    }
    check(errs.length === 0, `[${t}] no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });

  // ── 3. Phone (390 px): the Menu has a Website section; nothing scrolls sideways ──
  await section(`3 phone ${t}`, async () => {
    const { page, errs } = await open('superuser', { dark, width: 390, height: 844, mobile: true });
    await page.click('#bn-menu'); await settle(page);
    const secs = await page.evaluate(() => [...document.querySelectorAll('#menu-list [data-menu-sec]')].filter(s => !s.hidden)
      .map(s => [s.querySelector('h2').textContent, [...s.querySelectorAll('.menu-row[data-page]')].map(r => r.dataset.page)]));
    const titles = secs.map(x => x[0]);
    check(titles.indexOf('Website') === titles.indexOf('Marketing') + 1, `[${t}] phone: a Website section right after Marketing (${JSON.stringify(titles)})`);
    eq((secs.find(x => x[0] === 'Website') || [])[1], ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'deals-emails', 'bin-tickets', 'bin-checkin'], `[${t}] phone: with Store Preview, Store Settings, Home Slides, then Analytics, Deals Emails, Bin Tickets and Check in`);
    check(!(secs.find(x => x[0] === 'Marketing') || [, []])[1].some(p => ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'deals-emails', 'bin-tickets', 'bin-checkin'].includes(p)), `[${t}] phone: and not under Marketing`);
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `[${t}] phone: no sideways scroll`);
    await readable(page, '#menu-list', `${t} phone menu`);
    if (SHOTS) {
      // Marketing's heading at the top of the screen, so Marketing and Website are both in view above the bar.
      await page.evaluate(() => { const h = [...document.querySelectorAll('#menu-list [data-menu-sec] h2')].find(x => x.textContent === 'Marketing');
        h.scrollIntoView({ block: 'start' }); document.getElementById('bottom-nav').classList.add('translate-y-full'); });
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(SHOTS, `phone-menu-${t}.png`) });
    }
    await page.click('#menu-list .menu-row[data-page="home-slides"]'); await page.waitForTimeout(600);
    eq(await visiblePages(page), ['page-home-slides'], `[${t}] phone: the Website row opens its page`);
    check(errs.length === 0, `[${t}] phone: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
}

// ── 4. Who sees what: same audience as before the move ─────────────────────
for (const [who, web, kids, label] of [
  ['admin', true, ['bin-preview', 'store-settings', 'home-slides', 'site-jukebox', 'site-analytics', 'bin-tickets', 'bin-checkin'], '🛑 an admin sees Website with every page but Deals Emails (superusers only)'],
  ['pilot', true, ['bin-preview', 'bin-tickets', 'bin-checkin'], 'a Dupont (pilot) manager sees Website with Store Preview, Bin Tickets and Check in'],
  ['manager', true, ['bin-tickets', 'bin-checkin'], 'a Coliseum manager sees Website with Bin Tickets and Check in only'],
  ['outsider', false, [], 'a South Bend manager sees no Website header at all'],
]) {
  await section(`4 ${who}`, async () => {
    const { page, errs } = await open(who, { dark: who !== 'pilot' });
    const s = await sidebar(page);
    check(s.websiteShown === web && JSON.stringify(s.websiteKids) === JSON.stringify(kids), `🛑 ${label} (${JSON.stringify({ shown: s.websiteShown, kids: s.websiteKids })})`);
    check(s.marketingShown && s.marketingKids.includes('submit-photos'), `${who}: Marketing still shows, with Submit Photos`);
    check(!['bin-preview', 'home-slides', 'bin-tickets'].some(p => s.marketingKids.includes(p)), `${who}: and without the website pages`);
    if (who === 'pilot') {
      await page.click('#nav-website'); await settle(page);
      await page.click('#nav-bin-preview'); await page.waitForTimeout(600);
      eq(await visiblePages(page), ['page-bin-preview'], '🛑 the pilot manager still reaches Store Preview, from Website');
      await page.evaluate(() => window.navigateToPage('store-settings')); await page.waitForTimeout(400);
      check(!(await visiblePages(page)).includes('page-store-settings'), '🛑 but the router refuses them Store Settings');
      await page.evaluate(() => window.navigateToPage('home-slides')); await page.waitForTimeout(400);
      check(!(await visiblePages(page)).includes('page-home-slides'), '🛑 but the router still refuses them Home Slides');
      await page.evaluate(() => window.navigateToPage('site-analytics')); await page.waitForTimeout(400);
      check(!(await visiblePages(page)).includes('page-site-analytics'), '🛑 and Analytics');
      await readable(page, '#nav-website-group', 'light pilot');
    }
    if (who === 'manager' || who === 'outsider') {
      await page.evaluate(() => window.navigateToPage('bin-preview')); await page.waitForTimeout(400);
      check(!(await visiblePages(page)).includes('page-bin-preview'), '🛑 and the router still refuses them Bin Preview');
    }
    check(errs.length === 0, `${who}: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
  });
}
await section('4 pilot phone', async () => {
  const { page } = await open('pilot', { dark: false, width: 390, height: 844, mobile: true });
  await page.click('#bn-menu'); await settle(page);
  const web = await page.evaluate(() => [...document.querySelectorAll('#menu-list [data-menu-sec]')].filter(s => !s.hidden && s.querySelector('h2').textContent === 'Website')
    .map(s => [...s.querySelectorAll('.menu-row[data-page]')].map(r => r.dataset.page))[0] || null);
  eq(web, ['bin-preview', 'bin-tickets', 'bin-checkin'], "the pilot manager's phone Menu has Website › Bin Preview, Bin Tickets, Check in");
});
await section('4 outsider phone', async () => {
  const { page } = await open('outsider', { dark: true, width: 390, height: 844, mobile: true });
  await page.click('#bn-menu'); await settle(page);
  check(!(await page.evaluate(() => [...document.querySelectorAll('#menu-list [data-menu-sec] h2')].some(h => h.textContent === 'Website'))), "a manager with neither page has no Website section on the phone");
});

// ── 5. Another business never shows Website ─────────────────────────────────
await section('5 business', async () => {
  const { page, errs } = await open('superuser', { dark: true, biz: 'ecom' });
  check(await page.evaluate(() => ['nav-website-group', 'nav-website', 'nav-bin-preview', 'nav-home-slides', 'nav-bin-tickets'].every(id => document.getElementById(id).classList.contains('hidden'))),
    '🛑 inside E-Commerce the Website group and its pages are hidden');
  check(await page.evaluate(() => window.navBusinessAudit().length === 0), 'every nav id, Website\'s included, is classified for the business switch');
  // And back to Bargain Lane without a reload: the group comes back (applyBusinessNav puts back what it hid).
  await page.evaluate(() => { sessionStorage.setItem('retjg.activeBusiness', 'bl'); window.applyBusinessNav && window.applyBusinessNav('bl'); });
  const back = await page.evaluate(() => typeof window.applyBusinessNav === 'function');
  if (back) {
    check(await page.evaluate(() => !document.getElementById('nav-website-group').classList.contains('hidden')), 'switching back to Bargain Lane shows it again');
  } else {
    // applyBusinessNav is not on window: switch the way the app does.
    await page.evaluate(() => window.enterBusiness && window.enterBusiness('bl')); await page.waitForTimeout(600);
    check(await page.evaluate(() => !document.getElementById('nav-website-group').classList.contains('hidden')), 'switching back to Bargain Lane shows it again');
  }
  check(errs.length === 0, `business: no page errors ${JSON.stringify(errs.slice(0, 2))}`);
});

// ── 6. Deep links keep working: the page key and the hash are unchanged ─────
for (const pg of ['bin-preview', 'home-slides', 'site-jukebox', 'site-analytics']) {
  await section(`6 #${pg}`, async () => {
    const { page } = await open('admin', { dark: false, hash: '#' + pg });
    await page.waitForTimeout(800);
    eq(await visiblePages(page), [`page-${pg}`], `#${pg} still opens ${pg}`);
    const st = await navState(page, `nav-${pg}`);
    check(st.open && st.item, `with Website open and the item lit (${JSON.stringify(st)})`);
  });
}

await b.close(); srv.close();
const failed = results.filter(r => !r[0]);
for (const [ok, m] of results) console.log(`${ok ? '  ok ' : '  ✗  '} ${m}`);
console.log(`\nlowest contrast measured: ${lowest === Infinity ? '—' : lowest + ':1'}`);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
