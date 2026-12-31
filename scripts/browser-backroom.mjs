// Backroom Inventory (Phase 1) — driven in a REAL BROWSER against the real app shell, with the
// worker faked inside the page in the shapes docs/plans/backroom-inventory.md fixes.
//
// 🛑 NOT PART OF `scripts/test.sh`, deliberately: the runner globs `test-*` and this needs
// playwright-core and a Chromium, neither of which is a repo dependency. Run it by hand
// after a change to the page:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-backroom.mjs
//
// (PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core/index.mjs loads it from elsewhere, and
// PLAYWRIGHT_CHROMIUM names the browser; the default is /opt/pw-browsers/chromium.)
//
// What it holds the page to (CLAUDE.md "UI work", DESIGN.md §4.8):
//   1. contrast ≥ 4.5:1 for every piece of text on every tab, computed from what the browser
//      paints over the real composited ground — light, dark and pure black, phone and desktop;
//   2. no sideways scroll on a 390px phone;
//   3. the steppers, the group subtotals that wait for every child, the total;
//   4. a draft that survives a reload, and is gone after a submit;
//   5. submit, the "changed since submitted" state, and a refusal read back to the person;
//   6. the SECOND render (trap 8): tabs, stores, weeks and views switched back and forth;
//   7. who sees what: an executive has no Submit and no Setup, an associate This week + Log;
//   8. loading, failed + Retry, and the not-set-up-yet answer;
//   9. photos (Phase 2): the grid and the camera column, an upload fed a generated photo (shrunk to
//      1280px with a 320px thumbnail made from that copy), its uploading state, a refusal read back,
//      Retry, every object URL revoked exactly once, the lightbox (open / next / re-tag / delete with
//      a confirm), the Log's gallery, All stores › Photos, Setup's Optional / Required switch, the
//      required-photo Submit, executives and view-only grants read-only, and NOT_MIGRATED;
//  10. locations (Phase 3a): FW2 in the Store box of those who may see it and nobody else's, Setup ›
//      Locations (switch off behind a uiConfirm, on without one, disabled while saving, a refusal said
//      beside the switch), a switched-off This week, "Off" in All stores › By week, FW2 in every view.
//  11. the weekly summary email (PR 2): Setup › Weekly summary email for a superuser only (an admin sees
//      nothing and asks for nothing); the recipient checklist pre-checked from the saved list, the
//      fallback time, Save off until something changes and then posting exactly {recipients, fallbackTime},
//      a refusal that keeps the edits; Preview in an accessible dialog whose iframe has an EMPTY sandbox;
//      Send now behind a uiConfirm (Cancel sends nothing), its result, NO_RECIPIENTS; the status line's
//      three ways, Recent sends, NOT_MIGRATED, and contrast + 390px in all three themes.
//  12. Admin › Page reminders (Phase 3): a superuser and an admin see it in the Bargain Lane group (an admin sees
//      nothing else there); defaults drawn; every control edits, Save posts exactly the form, a refusal keeps
//      the edits; not set up yet; a failed load + Try again; the test push and no device; Recent reminders;
//      contrast + 390px in all three themes; Settings › Notifications' "Backroom count" switch, hidden before
//      migration-101 and for executives.
//  13. the count's total + Submit footer (`.bk-foot`, sticky bottom) stays in reach on a long scroll: above the
//      phone's floating bar, at the window's bottom on a desktop, and below the page's app bar. It was inert
//      until 2026-12-09, when #main-scroll stopped being every page's (never-scrolling) sticky container.
//
// BK_SHOTS=<dir> also saves a full-page screenshot of every tab, theme and width there.
//
// 🛑 THE APP'S THEME IS localStorage, NOT prefers-color-scheme (see browser-bin-dump.mjs).
let chromium;
try {
  ({ chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core'));
} catch (e) {
  console.error(
    '\nThis check needs playwright-core, which is not a dependency of this repo.\n\n' +
    '  npm install --no-save playwright-core\n' +
    '  bash scripts/build.sh < /dev/null\n' +
    '  node scripts/browser-backroom.mjs\n\n' +
    'A Chromium is also needed: /opt/pw-browsers/chromium, or PLAYWRIGHT_CHROMIUM.\n');
  process.exit(2);
}
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// A real photo-sized PNG, made here, so the upload path decodes and shrinks something a phone could
// send (2400 × 1800, wider than the 1280 the page shrinks to). Sample pixels, nobody's backroom.
function makePng(w, h) {
  const crcT = [...Array(256).keys()].map(n => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3;
    raw[o] = (x * 255 / w) | 0; raw[o + 1] = (y * 255 / h) | 0; raw[o + 2] = ((x >> 6) + (y >> 6)) % 2 ? 160 : 60; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PHOTO = { name: 'backroom.png', mimeType: 'image/png', buffer: makePng(2400, 1800) };
// What the gated photo action serves in this harness: a drawn stand-in, its size by the query.
const photoSvg = thumb => { const [w, h] = thumb ? [320, 240] : [1280, 960];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 240 180"><rect width="240" height="180" fill="#9aa3ad"/><rect y="118" width="240" height="62" fill="#2f3136"/><rect x="30" y="70" width="80" height="60" fill="#c8a165"/><rect x="130" y="80" width="70" height="50" fill="#d9d4c7"/></svg>`; };

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('No dist/ — run bash scripts/build.sh < /dev/null first.'); process.exit(2); }
if (fs.readFileSync(path.join(root, 'index.html'), 'utf8') !== fs.readFileSync(path.join(repo, 'index.html'), 'utf8')) {
  console.error('dist/index.html is older than index.html — rebuild first.'); process.exit(2);
}
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PORT = Number(process.env.BK_PORT) || 8097;
const srv = http.createServer((q, s) => {
  const f = path.join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end('no'); }
  s.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(PORT, r));

const results = [], measured = [];
const check = (c, m) => { results.push([!!c, m]); };

// ── The fake worker, run inside the page ──────────────────────────────────
// Sample numbers only (the repo is public). "Now" is fixed at Monday 7 Dec 2026, 2:00 PM Eastern,
// the day the count is due. Every call is recorded, so a check can say what was SENT.
function pageMocks({ who, theme, opts }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    localStorage.setItem('darkFlavor', theme === 'oled' ? 'oled' : 'dark');
    // A Mac's Chrome reports Touch ID, so the app offers a passkey a beat after boot and its modal
    // swallows every click (as in browser-mobile-menu.mjs). Dismissed as a user would.
    localStorage.setItem('bioPromptDismissed', '1');
    localStorage.setItem('coachTipsDisabled', '1');
    // Inside a business already, as the landing picker leaves it (13: Live Sales).
    if (opts.biz) sessionStorage.setItem('retjg.activeBusiness', opts.biz);
  } catch (e) {}
  // Settings › Notifications on a browser without push (12h): no PushManager; or iPhone Safari, not installed.
  if (opts.noPush) { try { delete window.PushManager; } catch (e) {} }
  if (opts.iosSafari) { try { Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }); } catch (e) {} }
  const CATS = [
    { id: 1, name: 'Food & Beverage', group: 'Consumables' }, { id: 2, name: 'HBA / Cosmetics', group: 'Consumables' },
    { id: 3, name: 'Pet', group: 'Consumables' }, { id: 4, name: 'Kitchen', group: 'Home' },
    { id: 5, name: 'Soft Home / Bedding', group: 'Home' }, { id: 6, name: 'Furniture', group: null },
    { id: 7, name: 'TV 55" & up', group: null }, { id: 8, name: 'Coats', group: 'Softlines' },
    { id: 9, name: 'Shoes', group: 'Softlines' }, { id: 10, name: 'x" data-pwned="1', group: null },
    { id: 11, name: 'Other pallets', group: null },
  ];
  const LABEL = { BL1: 'Coliseum', BL2: 'South Bend', BL4: 'Dupont', BL14: 'Battle Creek', BL16: 'Indy East' };
  const DUE = '2026-12-07', PREV = '2026-11-30';
  // Phase 3a: FW2, the warehouse, after the stores. Its first expected count is Dec 7; before it, a week
  // with nothing entered is "none". `off` is the per-location switch: store → the due date it went off.
  // Live Sales (LIVE, 2026-12-08) after FW2: its first expected count is Dec 14, so on Dec 7 it is "none".
  const STORES = Object.keys(LABEL), LOCS = STORES.concat('FW2', 'LIVE'), FW2_FROM = '2026-12-07', LIVE_FROM = '2026-12-14';
  const labelOf = st => LABEL[st] || (st === 'FW2' ? 'FW2' : st === 'LIVE' ? 'Live Sales' : st);
  const isLoc = st => st === 'FW2' || st === 'LIVE';
  const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const sample = (store, due, id) => { let h = 7; for (const ch of store + due + id) h = (h * 31 + ch.charCodeAt(0)) % 997; return h % 9; };
  const fullCounts = (store, due, skip) => Object.fromEntries(CATS.filter(c => !(skip && c.id === 11)).map(c => [String(c.id), sample(store, due, c.id)]));
  const sum = c => c ? Object.values(c).reduce((a, b) => a + b, 0) : null;
  const M = window.__bk = {
    calls: [], who, state: opts.state || 'open', notMigrated: !!opts.notMigrated, failCount: opts.failCount || 0,
    submitFail: null, delay: 0,
    subs: {},   // store → {submission, counts, notes}
    cats: CATS.map(c => ({ ...c, addedFrom: '2000-01-01', retiredFrom: null }))
      .concat([{ id: 12, name: 'Rugs', group: null, addedFrom: '2026-12-14', retiredFrom: null }])
      .map(c => c.id === 9 ? { ...c, retiredFrom: '2026-12-14' } : c),
  };
  Object.assign(M, { off: { ...(opts.off || {}) }, locFail: null, locDelay: 0 });
  const isOff = (st, due) => !!M.off[st] && due >= M.off[st];
  // The weekly summary email (PR 2): who can be picked (active, with an email), the saved list, the auto
  // send for this count (if any) and the last sends. One name carries markup, to prove it is drawn as text.
  const SUM_SUBJ = 'Weekly Backroom Inventory Summary — Wk49';
  const SUM_PEOPLE = [
    { id: 'u1', name: 'Avery Q', email: 'avery@example.com', role: 'superuser' },
    { id: 'u2', name: null, email: 'ops@example.com', role: 'admin' },
    { id: 'u3', name: 'Casey M', email: 'casey@example.com', role: 'manager' },
    { id: 'u4', name: 'Drew <b>K</b>', email: 'drew@example.com', role: 'executive' },
  ];
  Object.assign(M, { sum: { recipients: (opts.sumRecipients || ['u1', 'u3']).slice(), fallbackTime: '08:00', sent: opts.sumSent || null,
      sends: (opts.sumSends || []).slice() },
    sumNotMigrated: !!opts.sumNotMigrated, sumLoadFail: null, sumSaveFail: null, sumPvFail: null, sumSendFail: null, sumSendFailed: 0, sumSendDelay: 0,
    sumLastSend: null, sumNext: 50,
    // A whole email document, wider than a phone, with a script that must never run (sandbox="").
    pvHtml: '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Summary</title></head><body style="margin:0;background:#f4f5f7;font-family:Arial,sans-serif">'
      + '<div style="width:640px;margin:0 auto;background:#ffffff;padding:20px"><h1 id="bk-email-mark" style="font-size:20px;color:#14110a">Weekly Backroom Inventory Summary</h1>'
      + '<table style="width:640px;border-collapse:collapse"><tr><td>Coliseum</td><td>12</td><td>Dupont</td><td>9</td></tr></table>'
      + '<p><a href="https://www.retjghub.com/">Open Backroom Inventory</a></p></div>'
      + '<script>document.title = "ran"; try { window.top.__bkPvRan = 1 } catch (e) {}</script></body></html>' });
  // `changed`: who last switched each location (the worker's location_log, 2026-12-08). opts.locChanged seeds one.
  M.changed = { ...(opts.locChanged || {}) };
  const locations = () => LOCS.map(st => ({ store: st, label: labelOf(st), on: !M.off[st], offFrom: M.off[st] || null, changed: M.changed[st] || null }));
  // Admin › Page reminders (Phase 3): what is saved, who FW2's reminder can go to (one name carries markup), recent sends.
  const REM_PEOPLE = [
    { id: 'u1', name: 'Avery Q', email: 'avery@example.com', role: 'superuser' },
    { id: 'u2', name: null, email: 'ops@example.com', role: 'admin' },
    { id: 'u5', name: 'Morgan <b>R</b>', email: 'morgan@example.com', role: 'admin' },
  ];
  Object.assign(M, { rem: JSON.parse(JSON.stringify(opts.rem || { enabled: false, times: [{ day: 0, time: '10:00' }, { day: 0, time: '18:00' }],
      overdueTime: '10:00', emailMode: 'nopush', skips: [], fw2Recipients: [] })),
    remSends: (opts.remSends || []).slice(), remNotMigrated: !!opts.remNotMigrated, remLoadFail: null, remSaveFail: null, remNoDevice: !!opts.remNoDevice,
    brAlerts: true, prefsPosts: [] });
  if (opts.submitted) for (const st of ['BL1', 'BL4']) M.subs[st] = { submission: { by: 'jordan@example.com', role: 'manager', at: '2026-12-07T16:40:00.000Z', late: false, editedBy: null, editedAt: null },
    counts: fullCounts(st, DUE), notes: { 8: 'Three are gaylords' } };

  // ── Photos (Phase 2), in the contract's shapes ──
  // photoNotMigrated: every photo action answers 503 and every other answer carries photos: [] / 0.
  Object.assign(M, { ph: {}, phNext: 1, photoReq: !!opts.photoReq, photoLimit: opts.photoLimit || 30,
    phNotMigrated: !!opts.phNotMigrated, uploadFail: null, upDelay: 0, settingsFail: null,
    // readyFlag: the count says photosReady up front (the current worker); without it, an older worker.
    readyFlag: !!opts.readyFlag });
  const daysOld = due => (Date.parse(DUE + 'T12:00:00Z') - Date.parse(due + 'T12:00:00Z')) / 864e5;
  const goneFor = due => daysOld(due) > 56;
  const mkPhoto = (id, categoryId, by, role, at) => ({ id: String(id), categoryId, by, role, at,
    url: `?action=backroom-photo&id=${id}`, thumbUrl: `?action=backroom-photo&id=${id}&thumb=1` });
  // A count's live photos, seeded on first sight when opts.photos asks for them.
  const phList = (store, due) => {
    const k = store + '|' + due;
    if (!M.ph[k]) {
      let seed = [];
      if (opts.photos && !goneFor(due) && store !== 'FW2') {
        if (due === DUE && store === 'BL4') seed = [[4, 'Kitchen first'], [null, 'whole'], [10, 'the quoted one']];
        else if (due === DUE && store === 'BL1') seed = [[6, 'a'], [null, 'b']];
        else if (due === PREV) seed = [[1, 'a'], [8, 'b']];
        else if (due !== DUE && sample(store, due, 0) % 2) seed = [[null, 'a']];
      }
      M.ph[k] = seed.map(([c]) => mkPhoto('s' + (M.phNext++), c, 'casey@example.com', 'manager', addDays(due, -1) + 'T18:30:00.000Z'));
    }
    return M.ph[k];
  };
  const phAllLists = () => Object.values(M.ph);
  // The upload is recorded without its megabytes: lengths, and the JPEG's own width × height.
  const jpegDims = b64 => { try { const s = atob(b64); for (let i = 2; i < s.length - 9; i++) {
    if (s.charCodeAt(i) === 0xff && [0xc0, 0xc1, 0xc2].includes(s.charCodeAt(i + 1))) return [(s.charCodeAt(i + 7) << 8) + s.charCodeAt(i + 8), (s.charCodeAt(i + 5) << 8) + s.charCodeAt(i + 6)]; } } catch (e) {} return null; };
  // Every object URL the page mints, and how often each is revoked (decode-memory rule).
  const mint = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
  M.urls = {};
  URL.createObjectURL = o => { const u = mint(o); M.urls[u] = 0; return u; };
  URL.revokeObjectURL = u => { if (u in M.urls) M.urls[u]++; return revoke(u); };
  const J = (x, st = 200) => new Response(JSON.stringify(x), { status: st, headers: { 'content-type': 'application/json' } });
  const role = who.role, admin = role === 'admin' || role === 'superuser';
  const level = (who.pages || {}).backroom;
  const canEditFor = (state, sub) => {
    if (role === 'executive' || (who.associate && level !== 'edit')) return 'read_only';
    if (state === 'closed') return 'closed';
    if (admin) return null;
    if (state === 'open') return null;
    if (state === 'late') return sub ? 'submitted_late_admin_only' : null;
    return 'locked';
  };
  const API = 'https://api.retjghub.com/';
  const real = window.fetch;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u);
    if (!s.startsWith(API)) return real(u, o);
    const url = new URL(s), action = url.searchParams.get('action'), q = k => url.searchParams.get(k);
    let body = null; try { body = o.body ? JSON.parse(o.body) : null; } catch (e) {}
    if (action === 'backroom-photo-upload' && body) body = { ...body, image_b64: undefined, thumb_b64: undefined,
      imgLen: (body.image_b64 || '').length, thumbLen: (body.thumb_b64 || '').length,
      imgDims: jpegDims(body.image_b64 || ''), thumbDims: jpegDims(body.thumb_b64 || '') };
    M.calls.push({ action, url: s, body, method: o.method || 'GET' });
    if (action === 'auth-me') return J(M.who);
    // Settings › Notifications (only what section 12h reads): backroomAlerts is null before migration-101.
    if (action === 'push-subscription-status') return J({ ok: true, deviceCount: 1, maxDevices: 5, dailySummary: true, weeklyDigest: true, intervalSummary: 'off',
      supplyNotifications: true, uploadAlerts: true, ebayAlerts: true, backroomAlerts: opts.remNotMigrated ? null : M.brAlerts });
    if (action === 'update-notif-prefs') { M.prefsPosts.push(body); if (typeof (body || {}).backroom_alerts === 'boolean') M.brAlerts = body.backroom_alerts; return J({ ok: true }); }
    if (!String(action).startsWith('backroom-')) return J({ ok: false, error: 'not in this harness' }, 404);
    if (M.delay) await new Promise(r => setTimeout(r, M.delay));
    if (M.notMigrated) return J({ error: "Backroom Inventory isn't set up yet", code: 'NOT_MIGRATED' }, 503);
    if (M.failCount > 0) { M.failCount--; return J({ error: 'D1 is having a moment' }, 500); }
    if (opts.bare) return J({ ok: true });   // a 200 with nothing in it
    // FW2 and Live Sales for admins and superusers, and for an executive who holds every open store
    // (backroomSeesWarehouse); Live Sales also for anyone holding the Live Sales business, who sees no store
    // unless they hold Bargain Lane too (backroomStoreGuard).
    const holds = biz => (who.businesses || []).some(x => x.id === biz);
    // 🛑 Live Sales alone, whatever the role or a leftover store list, for an account without Bargain Lane.
    const liveOnly = holds('live') && !holds('bl') && role !== 'superuser';
    const seesFW2 = admin || (role === 'executive' && STORES.every(st => (who.stores || []).includes(st)));
    const mine = liveOnly ? ['LIVE'] : (admin ? STORES : (who.stores || []))
      .concat(seesFW2 ? ['FW2', 'LIVE'] : holds('live') ? ['LIVE'] : []);
    const livePh = (store, due) => M.phNotMigrated || goneFor(due) ? [] : phList(store, due);
    if (action === 'backroom-settings') {
      if (!admin) return J({ error: 'Only admins and superusers change this', code: 'ADMIN_ONLY' }, 403);
      if (M.settingsFail) { const f = M.settingsFail; M.settingsFail = null; return J({ error: f.error, code: f.code }, f.status); }
      if (body.photoRequired && M.phNotMigrated) return J({ error: "Photos aren't set up yet", code: 'NOT_MIGRATED' }, 503);
      M.photoReq = !!body.photoRequired;
      return J({ ok: true, photoRequired: M.photoReq });
    }
    if (['backroom-photo-upload', 'backroom-photo-update', 'backroom-photo-delete', 'backroom-photos'].includes(action)) {
      if (M.phNotMigrated) return J({ error: "Photos aren't set up yet", code: 'NOT_MIGRATED' }, 503);
      if (action === 'backroom-photos') {
        const store = q('store'), due = q('due');
        if (!mine.includes(store)) return J({ error: 'Forbidden for this store', code: 'NO_STORE_ACCESS' }, 403);
        return J({ ok: true, store, due, photos: livePh(store, due), gone: goneFor(due) });
      }
      if (role === 'executive') return J({ error: 'Executives can see counts but not change them', code: 'READ_ONLY' }, 403);
      const okCat = c => c === null || (typeof c === 'number' && CATS.some(x => x.id === c));
      if (action === 'backroom-photo-upload') {
        if (M.upDelay) await new Promise(r => setTimeout(r, M.upDelay));
        if (M.uploadFail) { const f = M.uploadFail; M.uploadFail = null; return J({ error: f.error, code: f.code }, f.status); }
        if (!mine.includes(body.store)) return J({ error: 'Forbidden for this store', code: 'NO_STORE_ACCESS' }, 403);
        if (!okCat(body.categoryId)) return J({ error: 'That category is not on this count', code: 'UNKNOWN_CATEGORY' }, 400);
        if (!body.imgLen || !body.thumbLen || body.thumbLen > 700000 || body.media_type !== 'image/jpeg') return J({ error: 'That photo could not be read', code: 'BAD_PHOTO' }, 400);
        const list = phList(body.store, body.due);
        if (list.length >= M.photoLimit) return J({ error: `A count holds at most ${M.photoLimit} photos`, code: 'TOO_MANY_PHOTOS' }, 409);
        const ph = mkPhoto('n' + (M.phNext++), body.categoryId, who.associate ? who.name : who.email, who.associate ? 'associate' : role, '2026-12-07T19:05:00.000Z');
        list.push(ph);
        return J({ ok: true, photo: ph });
      }
      let l = null, i = -1;
      for (const x of phAllLists()) { const k = x.findIndex(ph => ph.id === String(body.id)); if (k >= 0) { l = x; i = k; break; } }
      if (!l) return J({ error: 'No such photo', code: 'NOT_FOUND' }, 404);
      if (action === 'backroom-photo-update') {
        if (!okCat(body.categoryId)) return J({ error: 'That category is not on this count', code: 'UNKNOWN_CATEGORY' }, 400);
        l[i] = { ...l[i], categoryId: body.categoryId };
        return J({ ok: true, photo: l[i] });
      }
      l.splice(i, 1);
      return J({ ok: true });
    }
    if (action === 'backroom-location') {
      if (!admin) return J({ error: 'Only admins and superusers change this', code: 'ADMIN_ONLY' }, 403);
      if (M.locDelay) await new Promise(r => setTimeout(r, M.locDelay));
      if (M.locFail) { const f = M.locFail; M.locFail = null; return J({ error: f.error, code: f.code }, f.status); }
      if (!body || typeof body.on !== 'boolean') return J({ error: 'on is true or false', code: 'BAD_BODY' }, 400);
      if (!LOCS.includes(body.store)) return J({ error: 'Not a location this page counts', code: 'BAD_STORE' }, 400);
      const undo = body.on && !!M.off[body.store];
      if (body.on) delete M.off[body.store]; else if (!M.off[body.store]) M.off[body.store] = DUE;   // from the current count
      M.changed[body.store] = { on: body.on, from: DUE, undo, by: who.name || who.email, role, at: '2026-12-07T19:00:00.000Z' };
      return J({ ok: true, locations: locations() });
    }
    if (action === 'backroom-count') {
      const store = q('store');
      if (!mine.includes(store)) return J({ error: 'Forbidden for this store', code: 'NO_STORE_ACCESS' }, 403);
      const sub = M.subs[store], state = M.state, off = isOff(store, DUE);
      const why = off ? 'off' : canEditFor(state, sub);
      return J({ ok: true, store, storeLabel: labelOf(store), due: DUE, state, off,
        opensAt: '2026-12-06T05:00:00.000Z', dueAt: '2026-12-08T04:59:59.999Z', nextOpensAt: '2026-12-13T05:00:00.000Z',
        categories: CATS, counts: sub ? sub.counts : null, notes: sub ? sub.notes : {}, submission: sub ? sub.submission : null,
        last: isLoc(store) ? null : { due: PREV, counts: fullCounts(store, PREV, true), total: sum(fullCounts(store, PREV, true)) },
        canEdit: !why, editReason: why,
        photos: livePh(store, DUE).slice(), photoRequired: M.phNotMigrated ? false : M.photoReq, photoLimit: M.photoLimit,
        ...(M.readyFlag ? { photosReady: !M.phNotMigrated } : {}) });
    }
    if (action === 'backroom-submit') {
      if (role === 'executive') return J({ error: 'Executives can see counts but not change them', code: 'READ_ONLY' }, 403);
      if (M.submitFail) { const f = M.submitFail; M.submitFail = null; if (f.then) f.then(); return J({ error: f.error, code: f.code }, f.status); }
      if (isOff(body.store, body.due)) return J({ error: `Backroom Inventory is switched off for ${labelOf(body.store)} this week`, code: 'LOCATION_OFF' }, 409);
      if (M.photoReq && !goneFor(body.due) && !livePh(body.store, body.due).length) return J({ error: 'Add at least one photo of the backroom before submitting', code: 'PHOTO_REQUIRED' }, 409);
      const counts = {};
      for (const c of CATS) { const v = body.counts[String(c.id)]; counts[String(c.id)] = v == null ? 0 : v; }
      const prev = M.subs[body.store];
      const at = '2026-12-07T19:00:00.000Z', by = who.associate ? who.name : who.email;
      M.subs[body.store] = { counts, notes: body.notes || {}, submission: prev
        ? { ...prev.submission, editedBy: by, editedAt: at }
        : { by, role: who.associate ? 'associate' : role, at, late: M.state === 'late', editedBy: null, editedAt: null } };
      return J({ ok: true, total: sum(counts), submission: M.subs[body.store].submission });
    }
    if (action === 'backroom-log') {
      const store = q('store'), n = Number(q('weeks')) === 13 ? 13 : 8;
      if (!mine.includes(store)) return J({ error: 'Forbidden for this store', code: 'NO_STORE_ACCESS' }, 403);
      const end = M.subs[store] ? DUE : PREV;
      const weeks = [...Array(n).keys()].map(i => {
        const due = addDays(end, -7 * i);
        if (due === DUE) { const s = M.subs[store]; return { due, status: s.submission.late ? 'late' : 'ok', by: s.submission.by, role: s.submission.role, at: s.submission.at, total: sum(s.counts), counts: s.counts }; }
        if ((store === 'FW2' && due < FW2_FROM) || (store === 'LIVE' && due < LIVE_FROM)) return { due, status: 'none', by: null, role: null, at: null, total: null, counts: null };
        if (i === 3) return { due, status: 'missed', by: null, role: null, at: null, total: null, counts: null };
        const c = fullCounts(store, due, i >= 2);
        return { due, status: i === 5 ? 'late' : 'ok', by: i === 4 ? 'Taylor S' : 'jordan@example.com', role: i === 4 ? 'associate' : 'manager',
          at: addDays(due, -1) + 'T20:15:00.000Z', total: sum(c), counts: c };
      });
      // A week the location was switched off for is left out, as the worker does.
      return J({ ok: true, store, storeLabel: labelOf(store), upcoming: DUE,
        weeks: weeks.filter(w => !isOff(store, w.due)).map(w => ({ ...w, photos: livePh(store, w.due).length, photosGone: goneFor(w.due) })),
        categories: CATS.map(c => ({ ...c, addedFrom: c.id === 11 ? '2026-11-23' : '2000-01-01', retiredFrom: null })) });
    }
    if (action === 'backroom-all') {
      if (!(admin || role === 'executive')) return J({ error: 'All stores is for admins, superusers and executives', code: 'NOT_ALLOWED' }, 403);
      const stores = LOCS.filter(st => mine.includes(st));
      const dues = [...Array(9).keys()].map(i => addDays(DUE, -7 * i));
      if (q('view') === 'weeks') {
        const ds = dues.slice(0, Number(q('weeks')) || 8);
        const cell = (st, d, i) => {
          if (i === 0) return M.subs[st] || st === 'BL1' ? { due: d, status: 'ok', total: sum(M.subs[st] ? M.subs[st].counts : fullCounts(st, d)) } : { due: d, status: st === 'LIVE' ? 'none' : 'due', total: null };
          if (isLoc(st)) return { due: d, status: 'none', total: null };
          if (st === 'BL2' && i === 2) return { due: d, status: 'missed', total: null };
          if (st === 'BL16' && i === 7) return { due: d, status: 'none', total: null };
          return { due: d, status: st === 'BL14' && i === 1 ? 'late' : 'ok', total: sum(fullCounts(st, d)) };
        };
        // A week switched off with nothing counted reads "off"; a location off for every week shown is left out.
        const wk = st => ds.map((d, i) => { const x = cell(st, d, i); return x.total == null && isOff(st, d) ? { due: d, status: 'off', total: null } : x; });
        return J({ ok: true, view: 'weeks', dues: ds, stores: stores.filter(st => wk(st).some(x => x.status !== 'off'))
          .map(st => ({ store: st, label: labelOf(st), weeks: wk(st) })) });
      }
      const due = q('due') || DUE, prevDue = addDays(due, -7), cur = due === DUE;
      return J({ ok: true, due, prevDue, state: cur ? M.state : 'locked', dueAt: addDays(due, 1) + 'T04:59:59.999Z', dues,
        categories: M.cats.filter(c => c.addedFrom <= due).map(c => ({ ...c, retiredFrom: null })),
        // A location switched off for this count is not expected, so it is not listed.
        stores: stores.filter(st => !isOff(st, due)).map(st => {
          let status = 'ok', c = fullCounts(st, due);
          if (cur && st !== 'BL1' && st !== 'BL14' && !M.subs[st]) { status = 'due'; c = null; }
          if (cur && M.subs[st]) c = M.subs[st].counts;
          if (st === 'BL14') status = cur ? 'late' : 'ok';
          if (!cur && st === 'BL2') { status = 'missed'; c = null; }
          if (!cur && st === 'BL16' && due === dues[8]) { status = 'none'; c = null; }
          if (!cur && st === 'FW2') { status = 'none'; c = null; }   // before its first count, Dec 7
          if (st === 'LIVE' && due < LIVE_FROM && !(cur && M.subs[st])) { status = 'none'; c = null; }   // before Dec 14
          const pc = isLoc(st) ? null : fullCounts(st, prevDue);
          return { store: st, label: labelOf(st), status, photos: livePh(st, due).length, by: c ? 'casey@example.com' : null, role: c ? 'manager' : null,
            at: c ? addDays(due, -1) + 'T21:05:00.000Z' : null, total: sum(c), prevTotal: sum(pc), counts: c, prevCounts: pc };
        }) });
    }
    // ── The weekly summary email (PR 2, migration-100): superusers only, methods as the worker matches them ──
    if (String(action).startsWith('backroom-summary')) {
      const method = o.method || 'GET', want = { 'backroom-summary': 'GET', 'backroom-summary-settings': 'POST', 'backroom-summary-preview': 'GET', 'backroom-summary-send': 'POST' }[action];
      if (!want || method !== want) return J({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 404);
      if (role !== 'superuser') return J({ error: 'Only superusers manage the weekly summary email', code: 'SUPERUSER_ONLY' }, 403);
      if (M.sumNotMigrated) return J({ error: "The weekly summary email isn't set up yet (migration-100)", code: 'NOT_MIGRATED' }, 503);
      const fail = k => { const f = M[k]; M[k] = null; return J({ error: f.error, code: f.code }, f.status); };
      const isDue = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T12:00:00Z').getUTCDay() === 1;
      const expected = LOCS.filter(st => !isOff(st, DUE) && !(st === 'LIVE' && DUE < LIVE_FROM)).map(st => ({ store: st, label: labelOf(st), counted: !!M.subs[st] }));
      if (action === 'backroom-summary') {
        if (M.sumLoadFail) return fail('sumLoadFail');
        return J({ ok: true, recipients: M.sum.recipients.slice(), fallbackTime: M.sum.fallbackTime, people: SUM_PEOPLE, due: DUE,
          fallbackAt: '2026-12-08T13:00:00.000Z', expected, sent: M.sum.sent, sends: M.sum.sends.slice(0, 5) });
      }
      if (action === 'backroom-summary-settings') {
        if (M.sumSaveFail) return fail('sumSaveFail');
        if (!body || !Array.isArray(body.recipients) || body.recipients.some(x => typeof x !== 'string' || !x.trim())) return J({ error: 'recipients is a list of user ids', code: 'BAD_BODY' }, 400);
        if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.fallbackTime))) return J({ error: 'fallbackTime is HH:MM', code: 'BAD_BODY' }, 400);
        if (body.recipients.some(id => !SUM_PEOPLE.some(p => p.id === id))) return J({ error: 'Every recipient must be an active person with an email address', code: 'BAD_RECIPIENT' }, 400);
        M.sum.recipients = [...new Set(body.recipients)]; M.sum.fallbackTime = body.fallbackTime;
        return J({ ok: true, recipients: M.sum.recipients, fallbackTime: M.sum.fallbackTime });
      }
      if (action === 'backroom-summary-preview') {
        if (M.sumPvFail) return fail('sumPvFail');
        if (q('due') && !isDue(q('due'))) return J({ error: 'That is not a due date', code: 'BAD_DUE' }, 400);
        return J({ ok: true, due: q('due') || DUE, subject: SUM_SUBJ, html: M.pvHtml });
      }
      // backroom-summary-send
      const due = body && body.due ? body.due : DUE;
      if (!isDue(due)) return J({ error: 'That is not a due date', code: 'BAD_DUE' }, 400);
      if (!M.sum.recipients.length) return J({ error: 'Pick at least one person to send it to, and save, first', code: 'NO_RECIPIENTS' }, 409);
      // A second Send now for the same count inside 60 s is refused (409 TOO_SOON), by the page's own clock.
      const now = Date.now(), last = M.sumLastSend;
      if (last && last.due === due && now - last.t < 60000) return J({ error: 'It was sent less than a minute ago. Wait a minute before sending it again.', code: 'TOO_SOON' }, 409);
      if (M.sumSendDelay) await new Promise(r => setTimeout(r, M.sumSendDelay));
      if (M.sumSendFail) return fail('sumSendFail');
      M.sumLastSend = { due, t: now };
      const n = M.sum.recipients.length, failed = Math.min(n, M.sumSendFailed || 0);
      const subject = SUM_SUBJ + (M.sum.sends.some(x => x.due === due && x.sent > 0) || (M.sum.sent && M.sum.sent.sent > 0) ? ' (Updated)' : '');
      const at = new Date(now).toISOString();
      M.sum.sends.unshift({ id: M.sumNext++, due, kind: 'manual', reason: 'manual', subject, at, finishedAt: at, recipients: n, sent: n - failed, failed });
      // Nothing went (every recipient failed): 502 NOT_SENT, never a 200 that reads "Sent to 0".
      if (failed === n) return J({ ok: false, code: 'NOT_SENT', error: `None of the ${n} emails went out; Resend refused them all`, sent: 0, failed: n, recipients: n, subject }, 502);
      return J({ ok: true, subject, recipients: n, sent: n - failed, failed, missing: expected.filter(x => !x.counted).map(x => x.label),
        ...(failed ? { error: `${failed} of ${n} summary email(s) failed` } : {}) });
    }
    // ── Admin › Page reminders (Phase 3, migration-101): admins and superusers, methods as the worker matches them ──
    if (String(action).startsWith('backroom-reminders')) {
      const method = o.method || 'GET', want = { 'backroom-reminders': 'GET', 'backroom-reminders-save': 'POST', 'backroom-reminders-test': 'POST' }[action];
      if (!want || method !== want) return J({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 404);
      if (!admin) return J({ error: 'Only admins and superusers manage reminders', code: 'ADMIN_ONLY' }, 403);
      const fail = k => { const f = M[k]; M[k] = null; return J({ error: f.error, code: f.code }, f.status); };
      if (action === 'backroom-reminders') {
        if (M.remLoadFail) return fail('remLoadFail');
        return J({ ok: true, page: 'backroom', label: 'Backroom Inventory', migrated: !M.remNotMigrated, ...JSON.parse(JSON.stringify(M.rem)),
          deadline: { dow: 1, time: '23:59' }, opensDaysBefore: 1, due: DUE, dues: [...Array(8).keys()].map(i => addDays(DUE, 7 * i)),
          inPlay: { due: DUE, state: M.state, missing: LOCS.filter(st => !isOff(st, DUE) && !(st === 'LIVE' && DUE < LIVE_FROM) && !M.subs[st]).map(st => ({ store: st, label: labelOf(st) })) },
          people: REM_PEOPLE, sends: M.remSends.slice() });
      }
      if (action === 'backroom-reminders-save') {
        if (M.remSaveFail) return fail('remSaveFail');
        const hhmm = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v));
        const okBody = body && typeof body.enabled === 'boolean' && Array.isArray(body.times) && body.times.length <= 4
          && body.times.every(t => t && Number.isInteger(t.day) && t.day >= -1 && t.day <= 0 && hhmm(t.time))
          && (body.overdueTime === null || hhmm(body.overdueTime)) && ['nopush', 'all', 'off'].includes(body.emailMode)
          && Array.isArray(body.skips) && Array.isArray(body.fw2Recipients) && body.fw2Recipients.every(id => REM_PEOPLE.some(p => p.id === id));
        if (!okBody) return J({ error: 'That is not a reminder schedule', code: 'BAD_BODY' }, 400);
        if (body.enabled && M.remNotMigrated) return J({ error: "Reminders aren't set up yet (migration-101)", code: 'NOT_MIGRATED' }, 503);
        M.rem = { enabled: body.enabled, times: body.times.slice().sort((a, c) => a.day - c.day || a.time.localeCompare(c.time)), overdueTime: body.overdueTime,
          emailMode: body.emailMode, skips: body.skips.slice().sort(), fw2Recipients: body.fw2Recipients.slice() };
        return J({ ok: true, ...JSON.parse(JSON.stringify(M.rem)) });
      }
      if (M.remNoDevice) return J({ error: 'You have no device with notifications on. Turn them on in Settings › Notifications first.', code: 'NO_DEVICE' }, 409);
      return J({ ok: true, pushed: 1, devices: 1 });
    }
    if (action === 'backroom-categories') {
      const eff = '2026-12-14';
      if ((o.method || 'GET') === 'POST') {
        if (!admin) return J({ error: 'Only admins and superusers change the categories', code: 'ADMIN_ONLY' }, 403);
        for (const id of body.retire || []) { const c = M.cats.find(x => x.id === id); if (c.addedFrom === eff) M.cats = M.cats.filter(x => x !== c); else c.retiredFrom = eff; }
        for (const id of body.restore || []) { const c = M.cats.find(x => x.id === id); c.retiredFrom = null; }
        let next = 100;
        for (const a of body.add || []) M.cats.push({ id: next++, name: a.name, group: a.group, addedFrom: eff, retiredFrom: null });
      }
      return J({ ok: true, effectiveFrom: eff, canEdit: admin, photoRequired: M.photoReq, categories: M.cats.filter(c => !c.retiredFrom || c.retiredFrom >= eff),
        ...(admin ? { locations: locations() } : {}) });
    }
    return J({ error: 'Unknown action', code: 'UNKNOWN_ACTION' }, 404);
  };
}

const b = await chromium.launch({ executablePath: CHROME });
const live = new Set();
// BK_ONLY=<text> runs only the sections whose name contains it.
async function section(name, fn) {
  if (process.env.BK_ONLY && !name.includes(process.env.BK_ONLY)) return;
  try { await fn(); }
  catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
const BL = [{ id: 'bl', name: 'Bargain Lane' }];
const MANAGER = { authenticated: true, email: 'jordan@example.com', name: 'Jordan P', role: 'manager', stores: ['BL4'], pages: {}, businesses: BL };
const ADMIN = { authenticated: true, email: 'admin@example.com', name: 'Admin', role: 'admin', stores: null, pages: {}, businesses: BL };
const EXEC = { authenticated: true, email: 'exec@example.com', name: 'Exec', role: 'executive', stores: ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'], pages: {}, businesses: BL };
const ASSOC = { authenticated: true, email: 'assoc_usr_0000000000000002@associate.invalid', role: 'staff', name: 'Taylor S',
  associate: true, pages: { backroom: 'edit' }, stores: ['BL4'], businesses: BL };
const SUPER = { ...ADMIN, email: 'su@example.com', name: 'Su', role: 'superuser' };
const PHONE = { width: 390, height: 844 }, DESK = { width: 1280, height: 900 };

async function open({ who = MANAGER, theme = 'light', vp = PHONE, opts = {}, ctx: reuse } = {}) {
  const ctx = reuse || await b.newContext({ viewport: vp, isMobile: vp === PHONE, hasTouch: vp === PHONE,
    deviceScaleFactor: 2, timezoneId: 'America/New_York', locale: 'en-US', serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // 🛑 Everything that is not this server is refused, so nothing reaches a real worker.
  await page.route(u => !u.href.startsWith(`http://127.0.0.1:${PORT}`), r => r.abort());
  // …except the gated photo action, answered with a drawn stand-in (registered later, so it runs first).
  const imgs = [];
  await page.route(u => u.href.startsWith('https://api.retjghub.com/?action=backroom-photo&'), r => {
    imgs.push(r.request().url());
    return r.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'cache-control': 'private' }, body: photoSvg(/[?&]thumb=1(&|$)/.test(r.request().url())) });
  });
  await page.clock.setFixedTime(new Date('2026-12-07T19:00:00.000Z'));
  await page.addInitScript(pageMocks, { who, theme, opts });
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__bk.calls.some(c => c.action === 'auth-me'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.addStyleTag({ content: '#error-banner,#swipe-label,#ptr-hint{display:none !important}' });
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForFunction(() => !document.getElementById('page-backroom').classList.contains('hidden'), null, { timeout: 5000 });
  await settle(page);
  const got = await page.evaluate(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light')
    + (document.documentElement.classList.contains('oled') ? '+oled' : ''));
  check(got === { light: 'light', dark: 'dark', oled: 'dark+oled' }[theme], `[${theme}] the app is ACTUALLY in ${theme} (${got})`);
  return { ctx, page, errs, imgs };
}
// Past the 150ms colour transitions (lessons: getComputedStyle mid-transition reads the old colour).
const settle = page => page.waitForTimeout(450);
const calls = (page, action) => page.evaluate(a => window.__bk.calls.filter(c => c.action === a), action);
const text = (page, sel) => page.evaluate(s => { const n = document.querySelector(s); return n ? n.textContent.replace(/\s+/g, ' ').trim() : null; }, sel);
const visibleTabs = page => page.evaluate(() => [...document.querySelectorAll('#bk-tabs .bk-tab')].filter(t => !t.hidden).map(t => t.id.replace('bk-tab-', '')));
const tab = async (page, t) => { await page.click('#bk-tab-' + t); await settle(page); };
const dialogText = page => page.evaluate(() => { const d = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(x => x.style.zIndex === '99999'); return d ? d.textContent : null; });
async function answer(page, yes) {
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some(x => x.style.zIndex === '99999'), null, { timeout: 4000 });
  const t = await dialogText(page);
  await page.evaluate(y => { const d = [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].find(x => x.style.zIndex === '99999');
    const bs = [...d.querySelectorAll('button')]; (y ? bs[bs.length - 1] : bs[0]).click(); }, yes);
  await settle(page);
  return t;
}

// Every visible text node in the page: its painted colour against the ground composited under it
// from <html> down. A wash painted as a gradient over a colour (.bk-strip) counts as a layer.
async function contrast(page, label, rootSel = '#page-backroom', min = 11) {
  const rows = await page.evaluate(rootSel => {
    const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
    const over = (t, b) => [0, 1, 2].map(i => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const ground = elm => {
      const chain = []; for (let n = elm; n; n = n.parentElement) chain.unshift(n);
      let g = [255, 255, 255, 1];
      for (const n of chain) {
        const cs = getComputedStyle(n), bg = rgba(cs.backgroundColor);
        if (bg[3] > 0) g = over(bg, g);
        const im = cs.backgroundImage.match(/linear-gradient\((rgba?\([^)]+\))/);
        if (im) g = over(rgba(im[1]), g);
      }
      return g;
    };
    const out = [], seen = new Set();
    const root = document.querySelector(rootSel);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t; (t = walker.nextNode());) {
      if (!t.textContent.trim()) continue;
      const elm = t.parentElement;
      if (seen.has(elm) || elm.closest('style,script,[hidden],.hidden,.skel')) continue;
      seen.add(elm);
      const r = elm.getBoundingClientRect();
      if (!r.width || !r.height || elm.closest(':disabled')) continue;
      let op = 1; for (let n = elm; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
      if (op < 1) continue;
      if (getComputedStyle(elm).visibility === 'hidden') continue;
      const g = ground(elm), fg = over(rgba(getComputedStyle(elm).color), g);
      out.push({ t: t.textContent.trim().slice(0, 40), cls: elm.className && String(elm.className).slice(0, 30), r: ratio(fg, g) });
    }
    // Placeholders paint too.
    for (const inp of root.querySelectorAll('input[placeholder]')) {
      if (inp.value || inp.disabled || !inp.getBoundingClientRect().width || inp.closest('[hidden]')) continue;
      const g = ground(inp), fg = over(rgba(getComputedStyle(inp, '::placeholder').color), g);
      out.push({ t: 'placeholder ' + inp.placeholder, cls: 'input', r: ratio(fg, g) });
    }
    return out;
  }, rootSel);
  const worst = rows.reduce((a, x) => (!a || x.r < a.r ? x : a), null);
  const bad = rows.filter(x => x.r < 4.5);
  check(rows.length >= min && !bad.length, `${label}: ${rows.length} texts ≥ 4.5:1${bad.length ? ' — FAILING ' + JSON.stringify(bad.slice(0, 4)) : ''}`);
  if (worst) measured.push(`${label.padEnd(36)} lowest ${worst.r.toFixed(2)}:1 (${worst.t})`);
}
// The camera opens a file chooser; the generated photo is handed to it, as a person would pick one.
async function pickPhoto(page, sel) {
  const phone = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);   // there, through the Hub's own camera
  if (phone) { await page.click(sel); sel = '#hc-phone'; }
  const [fc] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.click(sel)]);
  await fc.setFiles([PHOTO]);
}
const waitUploads = page => page.waitForFunction(() => !document.querySelector('#bk-pane-count .bk-ph.up:not(.err)'), null, { timeout: 15000 });
const lbState = page => page.evaluate(() => { const b = document.getElementById('bk-lb');
  if (b.hidden) return null;
  const r = b.getBoundingClientRect(), img = b.querySelector('.bk-lb-img img');
  return { cap: b.querySelector('.bk-lb-cap').textContent.replace(/\s+/g, ' ').trim(), n: b.querySelector('.bk-lb-n').textContent, src: img && img.getAttribute('src'),
    cover: r.left === 0 && r.top === 0 && Math.round(r.width) === innerWidth && Math.round(r.height) === innerHeight,
    sel: !!b.querySelector('[data-bk-lbcat]'), del: !!b.querySelector('[data-bk-lbx="del"]'),
    prevOff: b.querySelector('[data-bk-lbx="prev"]').disabled, nextOff: b.querySelector('[data-bk-lbx="next"]').disabled }; });
const tags = (page, sel) => page.evaluate(s => [...document.querySelectorAll(s + ' .bk-ph[data-bk-lb] .bk-ptag')].map(t => t.textContent), sel);
async function noSideways(page, label) {
  const o = await page.evaluate(() => {
    const se = document.scrollingElement, ms = document.getElementById('main-scroll');
    const wide = [...document.querySelectorAll('#page-backroom *')].filter(n => {
      if (n.closest('.bk-tscroll,.bk-tabs,.bk-ps-strip,[hidden]')) return false;   // each scrolls sideways on its own
      const r = n.getBoundingClientRect(); return r.width && r.right > innerWidth + 1;
    }).slice(0, 3).map(n => n.className || n.tagName);
    return { doc: se.scrollWidth - se.clientWidth, ms: ms ? ms.scrollWidth - ms.clientWidth : 0, wide };
  });
  check(o.doc <= 1 && o.ms <= 1 && !o.wide.length, `${label}: no sideways scroll at 390px (${JSON.stringify(o)})`);
}

// ── 1. Paint: every tab, three themes, phone and desktop ─────────────────
for (const theme of ['light', 'dark', 'oled']) for (const vp of [PHONE, DESK]) {
  const w = vp.width;
  await section(`1. paint [${theme} ${w}]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme, vp, opts: { submitted: true, photos: true } });
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    await page.waitForSelector('#bk-pane-count .bk-ph img');
    // A refused upload's tile and sentence are on screen for the measure too.
    await page.evaluate(() => { window.__bk.uploadFail = { status: 409, code: 'LOCKED', error: 'This count closed when the next one opened' }; });
    await pickPhoto(page, '#bk-pane-count .bk-ph-add');
    await page.waitForSelector('#bk-pane-count .bk-ph.up.err', { timeout: 10000 });
    // The hard cells: an amber (changed) one with its placeholder, a note open, the strip.
    const id = await page.evaluate(() => Object.entries(window.__bk.subs.BL1.counts).find(([, v]) => v > 0)[0]);
    await page.fill(`#bk-pane-count [data-bk-in="${id}"]`, '');
    await page.locator('#bk-pane-count [data-bk-note="2"]:visible').first().click();
    await settle(page);
    check(await page.evaluate(i => document.querySelector(`#bk-pane-count [data-bk-row="${i}"] .bk-stp`).classList.contains('edit'), id),
      `[${theme} ${w}] a cleared cell on a submitted count is amber (changed)`);
    await contrast(page, `[${theme} ${w}] This week`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-count.png`), fullPage: true });
    if (vp === PHONE) await noSideways(page, `[${theme}] This week`);
    // The lightbox: fixed dark in every theme, its edit controls on.
    await page.click('#bk-pane-count .bk-ph[data-bk-lb]');
    await page.waitForSelector('#bk-lb:not([hidden]) [data-bk-lbcat]');
    await settle(page);
    await contrast(page, `[${theme} ${w}] lightbox`, '#bk-lb', 7);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-lightbox.png`) });
    await page.click('#bk-lb [data-bk-lbx="close"]');
    for (const t of ['log', 'all', 'setup']) {
      await tab(page, t);
      await page.waitForSelector(`#bk-pane-${t} .bk-panel .bk-bar`);
      if (t === 'all') await page.waitForSelector('#bk-pane-all .bk-st');
      if (t === 'log') await page.waitForSelector('#bk-pane-log table');
      if (t === 'setup') {
        // Every Setup state on screen at once: added (amber + New), removing (struck), putting back.
        await page.click('[data-bk-ed="add"]'); await page.fill('[data-bk-edname]', 'Electronics'); await page.click('[data-bk-ed="addgo"]');
        await page.click('[data-bk-ed="add"]'); await page.click('[data-bk-edrm="c6"]'); await page.click('[data-bk-edrestore="c9"]');
        await settle(page);
      }
      await contrast(page, `[${theme} ${w}] ${t}`);
      if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-${t}.png`), fullPage: true });
      if (vp === PHONE) await noSideways(page, `[${theme}] ${t}`);
    }
    await tab(page, 'all');
    await page.click('[data-bk-view="weeks"]');
    await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
    await contrast(page, `[${theme} ${w}] all › by week`);
    if (vp === PHONE) await noSideways(page, `[${theme}] all › by week`);
    await page.click('[data-bk-view="photos"]');
    await page.waitForSelector('#bk-pane-all .bk-ps-row .bk-ph img');
    await settle(page);
    await contrast(page, `[${theme} ${w}] all › photos`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-${w}-all-photos.png`), fullPage: true });
    if (vp === PHONE) await noSideways(page, `[${theme}] all › photos`);
    // The tab strip lives on the app bar (a Tailwind ground), measured too.
    const tabs = await page.evaluate(() => {
      const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
      const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
      const bar = document.querySelector('#page-backroom > .sticky');
      const g = rgba(getComputedStyle(bar).backgroundColor);
      return [...document.querySelectorAll('#bk-tabs .bk-tab:not([hidden])')].map(t => { const c = rgba(getComputedStyle(t).color);
        const [x, y] = [lum(c), lum(g)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); });
    });
    check(tabs.length === 4 && tabs.every(r => r >= 4.5), `[${theme} ${w}] the four tabs read ≥ 4.5:1 on the app bar (${tabs.map(r => r.toFixed(2))})`);
    check(!errs.length, `[${theme} ${w}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

// ── 2-4. The count form: steppers, groups, draft, submit, edit after submit ──
await section('2-4. count form (manager, phone)', async () => {
  const { ctx, page, errs } = await open({ who: MANAGER });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log"]', 'a manager has This week and Log, nothing else');
  check(await page.isVisible('#bk-store-one') && !(await page.isVisible('#bk-store')), 'one store: its name, no picker');
  check(/^Due today/.test(await text(page, '#bk-tab-count-n')), `the tab says "Due today" (${await text(page, '#bk-tab-count-n')})`);
  check(/Due today by 11:59 PM/.test(await text(page, '#bk-pane-count .bk-strip')), 'the strip says when it is due, in Eastern');
  const plus = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-step="1"]`);
  const minus = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-step="-1"]`);
  const val = id => page.inputValue(`#bk-pane-count [data-bk-in="${id}"]`);
  const tot = () => text(page, '[data-bk-tot]');
  await plus(1); await plus(1);
  check(await val('1') === '2' && await tot() === '2', 'two taps on + make 2, and the total follows');
  await minus(1);
  check(await val('1') === '1' && await tot() === '1', '− takes one off');
  await minus(3);
  check(await val('3') === '0', '− on a blank enters 0 (counted, none there)');
  check(await page.evaluate(() => document.querySelector('[data-bk-row="1"] .bk-stp').className) === 'bk-stp set', 'an entered cell is "set"');
  check(await page.evaluate(() => document.querySelector('[data-bk-row="4"] .bk-stp').className) === 'bk-stp blank', 'a blank one is "blank"');
  // 🔑 The group waits for all of its categories.
  const grp = () => page.evaluate(() => { const g = document.querySelector('[data-bk-grp="1,2,3"]');
    return { sub: g.querySelector('[data-bk-gsub]').textContent, chg: g.querySelector('[data-bk-gchg]').textContent }; });
  let g = await grp();
  check(g.sub === '—' && g.chg === '2 of 3', `half a group shows no subtotal, only "2 of 3" (${JSON.stringify(g)})`);
  await page.fill('#bk-pane-count [data-bk-in="2"]', '7');
  g = await grp();
  check(g.sub === '8' && /^([+−]\d+|0)$/.test(g.chg), `the whole group shows its subtotal and change (${JSON.stringify(g)})`);
  await page.fill('#bk-pane-count [data-bk-in="5"]', '4a2');
  check(await val('5') === '42', 'only digits get in');
  check(await tot() === '50', `the total is every entered cell (${await tot()})`);
  // Draft: survives a reload, keyed by store and due date.
  const draft = await page.evaluate(() => JSON.parse(localStorage.getItem('bk-draft:BL4:2026-12-07') || 'null'));
  check(draft && draft.vals['5'] === '42' && draft.vals['1'] === '1', 'the draft is in localStorage as bk-draft:BL4:2026-12-07');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__bk.calls.some(c => c.action === 'auth-me'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await val('5') === '42' && await val('2') === '7' && await tot() === '50', '🔑 after a reload every typed number is back');
  // Second render: away to the Log and back keeps them.
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  await tab(page, 'count');
  check(await val('5') === '42' && await tot() === '50', 'Log and back: still there (second render)');
  await page.locator('#bk-pane-count [data-bk-note="8"]:visible').first().click();
  await page.fill('#bk-n-8', 'Three are "gaylords"');
  // The row's label follows the note as it is typed, not only on the next redraw (found 2026-12-04, SOP shots).
  const noteLabel = () => page.evaluate(() => (document.querySelector('#bk-pane-count [data-bk-row="8"] .bk-link[data-bk-note]') || {}).textContent);
  const noteTitle = () => page.evaluate(() => (document.querySelector('#bk-pane-count [data-bk-row="8"] .bk-nbtn[data-bk-note]') || {}).title);
  let nl = await noteLabel(), nt = await noteTitle();
  check(nl === 'Note' && nt === 'Note', `typing a note turns "Add note" into "Note" at once (${nl} / ${nt})`);
  await page.fill('#bk-n-8', '   ');
  nl = await noteLabel(); nt = await noteTitle();
  check(nl === 'Add note' && nt === 'Add a note', `clearing it (spaces only) turns it back to "Add note" (${nl} / ${nt})`);
  await page.fill('#bk-n-8', 'Three are "gaylords"');
  // Submit: the sheet says the total and the blanks.
  await page.click('[data-bk-act="submit"]');
  const sheet = await answer(page, true);
  check(/50 pallets for Monday, Dec 7, with 0 photos\. 7 categories are blank and will be saved as 0\./.test(sheet || ''), `the Submit sheet states the total and the blanks (${(sheet || '').slice(0, 140)})`);
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  const sent = (await calls(page, 'backroom-submit')).pop();
  check(sent && sent.body.store === 'BL4' && sent.body.due === '2026-12-07' && sent.body.counts['5'] === 42 && !('4' in sent.body.counts)
    && sent.body.notes['8'] === 'Three are "gaylords"', `the POST carries the numbers, blanks left out, and the note whole (${JSON.stringify(sent && sent.body).slice(0, 160)})`);
  check(await page.evaluate(() => localStorage.getItem('bk-draft:BL4:2026-12-07')) === null, 'the draft is gone once it is sent');
  check((await calls(page, 'backroom-count')).length >= 2, 'the count is read back after the submit');
  check(!(await page.isVisible('#bk-tab-count-n')), 'a submitted count takes the "Due today" badge away');
  const save = '[data-bk-act="submit"]';
  check(await text(page, save) === 'Save changes' && await page.isDisabled(save), 'after it is sent: "Save changes", off until something changes');
  await plus(6);
  check(await page.evaluate(() => document.querySelector('[data-bk-row="6"] .bk-stp').classList.contains('edit')) && !(await page.isDisabled(save))
    && await page.isVisible('[data-bk-dirtynote]'), 'a change after submitting turns amber, says so, and switches Save on');
  await minus(6);
  check(await page.isDisabled(save) && !(await page.isVisible('[data-bk-dirtynote]')), 'taking it back to what was sent switches Save off again');
  // A refusal reads back the worker's own sentence, and keeps the numbers.
  await plus(6);
  await page.evaluate(() => { window.__bk.submitFail = { status: 409, code: 'SUBMITTED_LATE_ADMIN_ONLY',
    error: 'This count was submitted and the deadline has passed. An admin can still change it.' }; });
  await page.click(save); await answer(page, true);
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Not sent\. This count was submitted and the deadline has passed\. An admin can still change it\./.test(await text(page, '#bk-pane-count .bk-strip.bad')),
    "a refusal shows the worker's own sentence");
  check(await page.evaluate(() => document.querySelector('[data-bk-row="6"] .bk-stp').classList.contains('edit')), '...and the change is still on screen');
  // ALREADY_SUBMITTED: the error, then their count read back, our numbers still marked changed.
  const before = (await calls(page, 'backroom-count')).length;
  await page.evaluate(() => { window.__bk.submitFail = { status: 409, code: 'ALREADY_SUBMITTED', error: 'Someone submitted this count a moment ago. Reload to see it.' }; });
  await page.click(save); await answer(page, true);
  await page.waitForFunction(n => window.__bk.calls.filter(c => c.action === 'backroom-count').length > n, before, { timeout: 4000 });
  await settle(page);
  check(/Someone submitted this count a moment ago/.test(await text(page, '#bk-pane-count .bk-strip.bad') || ''), 'ALREADY_SUBMITTED shows the worker\'s sentence…');
  check(true, '…and reads the count back');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 5. States: closed, late, read-only, not set up, failed + Retry ────────
await section('5. states', async () => {
  let { ctx, page } = await open({ who: MANAGER, opts: { state: 'closed' } });
  await page.waitForSelector('#bk-pane-count .bk-empty');
  check(/Opens Sunday, Dec 6\./.test(await text(page, '#bk-pane-count .bk-strip')), `closed: "Opens Sunday, Dec 6." (${await text(page, '#bk-pane-count .bk-strip')})`);
  check(/Not open yet/.test(await text(page, '#bk-pane-count .bk-empty')) && !(await page.$('[data-bk-act="submit"]')), '...an empty state and no form');
  check(/^Opens Sun$/.test(await text(page, '#bk-tab-count-n')), 'the tab says "Opens Sun"');
  await page.click('[data-bk-go="log"]'); await settle(page);
  check(await page.getAttribute('#bk-tab-log', 'aria-selected') === 'true', 'its button goes to the Log');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { state: 'late' } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(/Overdue\./.test(await text(page, '#bk-pane-count .bk-strip.bad')) && await text(page, '[data-bk-act="submit"]') === 'Submit late count',
    'late: the bad strip, and "Submit late count"');
  check(await text(page, '#bk-tab-count-n') === 'Overdue', 'the tab says Overdue');
  await page.click('[data-bk-act="submit"]');
  check(/It will show as Late in the log\./.test(await answer(page, false) || ''), 'the sheet warns it will show as Late');
  await ctx.close();
  ({ ctx, page } = await open({ who: { ...ASSOC, pages: { backroom: 'view' } } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  const ro = await page.evaluate(() => ({ inputs: [...document.querySelectorAll('#bk-pane-count input')].every(i => i.disabled),
    steps: [...document.querySelectorAll('#bk-pane-count [data-bk-step]')].every(b => b.disabled), submit: !!document.querySelector('[data-bk-act="submit"]') }));
  check(ro.inputs && ro.steps && !ro.submit, `a view-only grant: every input and stepper disabled, no Submit (${JSON.stringify(ro)})`);
  check(/Read only\. Your account can see this count but not change it\./.test(await text(page, '#bk-pane-count') || ''), '...with the reason');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { notMigrated: true } }));
  await page.waitForSelector('#bk-pane-count .bk-strip');
  check(/Backroom Inventory isn't set up yet/.test(await text(page, '#bk-pane-count .bk-strip')), '503 NOT_MIGRATED: "isn\'t set up yet", not an error');
  await ctx.close();
  ({ ctx, page } = await open({ who: MANAGER, opts: { failCount: 1 } }));
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Couldn't load this week's count\. D1 is having a moment/.test(await text(page, '#bk-pane-count .bk-strip.bad')), 'a failed load says so, with the reason');
  await page.click('[data-bk-retry="count"]');
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(true, 'Retry loads it');
  // A 200 that lacks the count is a fault, said as one, never a crash.
  const { ctx: c3, page: p3, errs: e3 } = await open({ who: ADMIN, opts: { bare: true } });
  await p3.waitForSelector('#bk-pane-count .bk-strip.bad');
  for (const t of ['log', 'all', 'setup']) { await tab(p3, t); await p3.waitForSelector(`#bk-pane-${t} .bk-strip.bad`); }
  check(/not in the shape this page expects/.test(await text(p3, '#bk-pane-setup .bk-strip.bad')) && !e3.length,
    `an empty 200 on every tab reads as a fault, with no page error (${e3.slice(0, 1)})`);
  await c3.close();
  // Loading: a slow answer shows a placeholder, then the form.
  await page.evaluate(() => { window.__bk.delay = 800; });
  await tab(page, 'log');
  check(/Loading…/.test(await text(page, '#bk-pane-log') || ''), 'a slow answer reads "Loading…"');
  await page.waitForSelector('#bk-pane-log table', { timeout: 4000 });
  await ctx.close();
});

// ── 6. Second render: stores, tabs, weeks, views, Setup (admin, desktop) ──
await section('6. second render (admin)', async () => {
  const { ctx, page, errs } = await open({ who: ADMIN, vp: DESK });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log","all","setup"]', 'an admin has This week, Log, All stores, Setup — in that order');
  check(await page.isVisible('#bk-store'), 'and a store picker');
  check(/You're counting for Coliseum; the log will say an admin did\./.test(await text(page, '#bk-pane-count .bk-strip')), 'counting for a store says so');
  await page.selectOption('#bk-store', 'BL4');
  await page.waitForFunction(() => /Dupont/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  check(/Backroom count · Dupont/.test(await text(page, '#bk-pane-count .bk-ttl')), 'switching store redraws the form for that store');
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.selectOption('#bk-store', 'BL1'); await page.waitForFunction(() => /Coliseum/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  await page.selectOption('#bk-store', 'BL4'); await page.waitForFunction(() => /Dupont/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  check(await page.inputValue('#bk-pane-count [data-bk-in="1"]') === '1', 'and back again: the draft for that store is still there');
  // Log, both lengths, and a table that is aligned the way it reads.
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(/Week by week · Dupont/.test(await text(page, '#bk-pane-log .bk-ttl')), 'the Log follows the picked store');
  const heads = () => page.evaluate(() => document.querySelectorAll('#bk-pane-log thead th').length);
  check(await heads() === 10, `8 weeks: category + 8 + change columns (${await heads()})`);
  await page.click('[data-bk-weeks="13"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 15);
  check((await calls(page, 'backroom-log')).pop().url.includes('weeks=13'), '13 weeks asks for 13');
  await page.click('[data-bk-weeks="8"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 10);
  check(true, '...and back to 8 (second render)');
  const al = await page.evaluate(() => { const r = document.querySelector('#bk-pane-log tbody tr:not(.grp)');
    return { first: getComputedStyle(r.cells[0]).textAlign, num: getComputedStyle(r.cells[1]).textAlign, pos: getComputedStyle(r.cells[0]).position,
      bg: getComputedStyle(r.cells[0]).backgroundColor }; });
  check(al.first === 'left' && al.num === 'right' && al.pos === 'sticky' && !/rgba\(.*, 0\)$/.test(al.bg) && al.bg !== 'transparent',
    `first column left, sticky and opaque; figures right (${JSON.stringify(al)})`);
  const logTxt = await text(page, '#bk-pane-log');
  check(/no count/.test(logTxt) && /Missed/.test(logTxt) && /Late/.test(logTxt), 'a missed week says "no count" and Missed, never 0');
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-log tbody td.bk-nc[title="Not on the list that week"]')].length > 0),
    'a category not on an older week\'s list shows —');
  // All stores: a past week, the weeks view, back again; a tile opens that store's log.
  await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
  check(!(await page.isVisible('#bk-acts')), 'All stores has no store picker');
  // Five stores and FW2, whose first count is this one (Phase 3a).
  check(/^\d of 6$/.test(await text(page, '#bk-tab-all-n') || ''), `the All stores tab counts this week's locations (${await text(page, '#bk-tab-all-n')})`);
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-11-30');
  await page.waitForFunction(() => /Monday, Nov 30/.test(document.querySelector('#bk-pane-all .bk-status')?.textContent || ''));
  check((await calls(page, 'backroom-all')).pop().url.includes('due=2026-11-30'), 'a past due date is asked for by date');
  check(/no count/.test(await text(page, '#bk-pane-all table')) && /Missed/.test(await text(page, '#bk-pane-all .bk-stores')), 'a store that missed it reads Missed, and its column "no count"');
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-10-12');
  await page.waitForFunction(() => /Oct 12/.test(document.querySelector('#bk-pane-all .bk-status')?.textContent || ''));
  const indy = await text(page, '#bk-pane-all .bk-st[data-bk-store="BL16"]');
  check(/Not started/.test(indy) && !/Missed|\b0\b/.test(indy), `a week before Backroom Inventory started reads "Not started", never Missed or 0 (${indy})`);
  await page.click('[data-bk-view="weeks"]'); await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
  check(/of 5 stores/.test(await text(page, '#bk-pane-all tfoot')), 'by week: a partial week says how many stores it adds up');
  await page.click('[data-bk-view="cat"]'); await page.waitForSelector('#bk-pane-all thead th.bk-edge');
  check(/Every store, by category/.test(await text(page, '#bk-pane-all')), '...and back to by category (second render)');
  await page.click('#bk-pane-all .bk-st[data-bk-store="BL14"]');
  await page.waitForFunction(() => /Battle Creek/.test(document.querySelector('#bk-pane-log .bk-ttl')?.textContent || ''), null, { timeout: 4000 });
  check(await page.inputValue('#bk-store') === 'BL14', 'a store tile opens its log, and the picker follows');
  // Setup: add (own row, into a group, a new group), remove, put back, restore, save.
  await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup .bk-ed-row');
  check(/it opens Sunday, Dec 13/.test(await text(page, '#bk-pane-setup .bk-status')), `Setup names when the next count opens (${(await text(page, '#bk-pane-setup .bk-status')).slice(0, 120)})`);
  check(/Removed from Dec 14/.test(await text(page, '#bk-pane-setup')) && /From Dec 14/.test(await text(page, '#bk-pane-setup')), 'saved changes waiting for the next count are marked');
  await page.click('[data-bk-ed="add"]');
  await page.fill('[data-bk-edname]', 'Pet');
  await page.click('[data-bk-ed="addgo"]');
  check(/There is already a category called Pet/.test(await text(page, '[data-bk-ederr]')), 'a name already in use is refused before saving');
  await page.fill('[data-bk-edname]', 'Electronics');
  await page.selectOption('[data-bk-edgrp]', '__new');
  check(await page.isVisible('[data-bk-ednewf]'), '"A new group…" asks for its name');
  await page.fill('[data-bk-ednewgrp]', 'Hardlines');
  await page.press('[data-bk-ednewgrp]', 'Enter'); await settle(page);
  await page.click('[data-bk-ed="add"]'); await page.fill('[data-bk-edname]', 'Toys'); await page.selectOption('[data-bk-edgrp]', 'Home');
  await page.click('[data-bk-ed="addgo"]'); await settle(page);
  await page.click('[data-bk-edrm="c6"]'); await page.click('[data-bk-edrm="c7"]'); await page.click('[data-bk-edback="c7"]');
  await page.click('[data-bk-edrestore="c9"]'); await settle(page);
  const foot = await text(page, '#bk-pane-setup .bk-foot-acts .bk-tot-d');
  check(foot === '2 categories added, 1 removed, 1 put back. Not saved yet.', `the draft counts itself (${foot})`);
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-setup .bk-ed-row.rm .bk-ed-nm')].map(n => n.textContent).join('|')) === 'Furniture',
    'Removing is struck through, Put back un-strikes');
  await page.click('[data-bk-ed="save"]');
  const sheet = await answer(page, true);
  check(/2 categories added, 1 removed, 1 put back\. The new list is used from the next count, due Monday, Dec 14, which opens Sunday, Dec 13\. This week's count and every past week keep the list they were counted with\./.test(sheet || ''),
    `the Save sheet says when it applies and that past weeks keep theirs (${(sheet || '').slice(0, 200)})`);
  await page.waitForFunction(() => /Saved\./.test(document.querySelector('#bk-pane-setup .bk-strip')?.textContent || ''));
  const post = (await calls(page, 'backroom-categories')).filter(c => c.method === 'POST').pop();
  check(post && JSON.stringify(post.body) === JSON.stringify({ add: [{ name: 'Electronics', group: 'Hardlines' }, { name: 'Toys', group: 'Home' }], retire: [6], restore: [9] }),
    `the POST is the diff (${JSON.stringify(post && post.body)})`);
  check(await text(page, '#bk-pane-setup .bk-foot-acts .bk-tot-d') === 'No changes.', 'after saving, the list is the server\'s and nothing is pending');
  await tab(page, 'count'); await tab(page, 'setup');
  check(/Saved\./.test(await text(page, '#bk-pane-setup .bk-strip') || '') && /Electronics/.test(await text(page, '#bk-pane-setup')), 'Setup survives a tab switch');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 7. Executive and associate ───────────────────────────────────────────
await section('7. executive (read-only)', async () => {
  const { ctx, page, errs } = await open({ who: EXEC, vp: DESK });
  await page.waitForSelector('#bk-pane-all .bk-st');
  check(JSON.stringify(await visibleTabs(page)) === '["all","log"]', 'an executive has All stores and Log only');
  check(await page.getAttribute('#bk-tab-all', 'aria-selected') === 'true', '...and opens on All stores');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(await page.isVisible('#bk-store'), 'the Log has a picker over their stores');
  await page.evaluate(() => window.bkSetTab('count')); await settle(page);
  await page.evaluate(() => window.bkSetTab('setup')); await settle(page);
  const none = await page.evaluate(() => ({ submit: !!document.querySelector('[data-bk-act="submit"]'), setup: !document.getElementById('bk-pane-setup').hidden,
    count: !document.getElementById('bk-pane-count').hidden, inputs: document.querySelectorAll('#page-backroom input:not([disabled]):not(#bk-photo-file)').length }));
  check(!none.submit && !none.setup && !none.count && none.inputs === 0, `🛑 no Submit, no Setup, no count form, even asked for directly (${JSON.stringify(none)})`);
  check(!(await calls(page, 'backroom-count')).length && !(await calls(page, 'backroom-categories')).length, '...and it never asks for them');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});
await section('7. associate', async () => {
  const { ctx, page, errs } = await open({ who: ASSOC });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await visibleTabs(page)) === '["count","log"]', 'an associate with the page has This week and Log');
  const nav = await page.evaluate(() => ({ side: !document.getElementById('nav-backroom').classList.contains('hidden'),
    group: !document.getElementById('nav-inventory-group').classList.contains('hidden'),
    bar: !document.getElementById('bn-backroom').classList.contains('hidden'),
    lit: document.getElementById('bn-backroom').classList.contains('text-accent-green') }));
  check(nav.side && nav.group && nav.bar && nav.lit, `...in the sidebar, and on the phone bar, lit (${JSON.stringify(nav)})`);
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.click('[data-bk-act="submit"]'); await answer(page, true);
  await page.waitForFunction(() => /Submitted by Taylor S \(associate\)/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  check(true, 'an associate submits, and the strip says an associate did');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  // No grant: no page, and the router refuses it.
  const { ctx: c2, page: p2 } = await open({ who: { ...ASSOC, pages: { 'bin-dump': 'edit' } } }).catch(() => ({}));
  if (p2) { check(false, 'an associate without the grant reached the page'); await c2.close(); }
  else check(true, '🛑 an associate without the grant cannot open the page');
});

// ── 8. Quotes: shown whole, no attribute injected ────────────────────────
await section('8. quotes', async () => {
  const { ctx, page } = await open({ who: MANAGER, vp: DESK });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await page.evaluate(() => !document.querySelector('[data-pwned]')), '🛑 a category named x" data-pwned="1 adds no attribute');
  check(/TV 55" & up/.test(await text(page, '#bk-pane-count .bk-cnt')) && /x" data-pwned="1/.test(await text(page, '#bk-pane-count .bk-cnt')), '...and both names show whole');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(await page.evaluate(() => !document.querySelector('[data-pwned]')), '...in the Log too');
  await ctx.close();
});

// ── 9. Photos (Phase 2) ──────────────────────────────────────────────────
await section('9a. photos: grid, upload, refusal, retry, object URLs (manager, phone)', async () => {
  const { page, errs } = await open({ who: MANAGER, opts: { photos: true } });
  await page.waitForSelector('#bk-pane-count .bk-ph-sec .bk-ph img');
  const head = () => text(page, '#bk-pane-count .bk-ph-head');
  check(/^Photos ?Optional · 3 photos$/.test(await head()), `the photos head says "Optional · 3 photos" (${await head()})`);
  const srcs = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-count .bk-ph[data-bk-lb] img')].map(i => i.getAttribute('src')));
  check(srcs.length === 3 && srcs.every(s => /^https:\/\/api\.retjghub\.com\/\?action=backroom-photo&id=\w+&thumb=1$/.test(s)),
    `🛑 tiles paint the gated 320px thumbnail, never the full photo (${srcs[0]})`);
  check(JSON.stringify(await tags(page, '#bk-pane-count')) === JSON.stringify(['Kitchen', 'Whole backroom', 'x" data-pwned="1']) && await page.evaluate(() => !document.querySelector('[data-pwned]')),
    `each tile is tagged with its category, quotes and all, and no attribute is injected (${JSON.stringify(await tags(page, '#bk-pane-count'))})`);
  const cam = await page.evaluate(() => { const b = document.querySelector('#bk-pane-count .bk-cam[data-bk-photo="4"]'), r = b.getBoundingClientRect();
    return { w: r.width, h: r.height, n: b.querySelector('.bk-n').textContent, shown: getComputedStyle(b).display !== 'none', note: getComputedStyle(document.querySelector('#bk-pane-count [data-bk-row="4"] .bk-nbtn:not(.bk-cam)')).display }; });
  check(cam.shown && cam.w >= 40 && cam.h >= 40 && cam.n === '1' && cam.note === 'none',
    `on a phone the camera is the row's 40px second control, badged with its count; the note button steps aside (${JSON.stringify(cam)})`);
  check(/· 3 photos$/.test(await text(page, '[data-bk-totd]')), 'the footer counts the photos too');
  // An upload, held up: its tile says so and paints the 320px copy made on the phone.
  await page.evaluate(() => { window.__bk.upDelay = 1500; });
  await pickPhoto(page, '#bk-pane-count .bk-cam[data-bk-photo="5"]');
  await page.waitForFunction(() => /Uploading…/.test(document.querySelector('#bk-pane-count .bk-ph.up')?.textContent || ''), null, { timeout: 10000 });
  await page.waitForFunction(() => { const i = document.querySelector('#bk-pane-count .bk-ph.up img'); return i && i.complete && i.naturalWidth > 0; });
  const upImg = await page.evaluate(() => { const i = document.querySelector('#bk-pane-count .bk-ph.up img'); return i && { blob: i.src.startsWith('blob:'), w: i.naturalWidth, h: i.naturalHeight }; });
  check(upImg && upImg.blob && Math.max(upImg.w, upImg.h) === 320, `🛑 an uploading tile paints the 320px thumbnail, never the 2400px original (${JSON.stringify(upImg)})`);
  check(await page.evaluate(() => document.querySelector('#bk-pane-count .bk-cam[data-bk-photo="5"] .bk-n').textContent) === '1', "…and the category's camera counts it already");
  await waitUploads(page);
  const up = (await calls(page, 'backroom-photo-upload')).pop().body;
  check(up.store === 'BL4' && up.due === '2026-12-07' && up.categoryId === 5 && up.media_type === 'image/jpeg'
    && up.imgDims && Math.max(...up.imgDims) === 1280 && up.thumbDims && Math.max(...up.thumbDims) === 320 && up.thumbLen < 700000,
    `the POST: store, due, a NUMBER categoryId, a 1280px JPEG and a 320px one (${JSON.stringify(up)})`);
  check(/Optional · 4 photos/.test(await head()) && (await tags(page, '#bk-pane-count')).includes('Soft Home / Bedding'), 'it lands as a tile with its tag');
  check(await page.evaluate(() => /thumb=1$/.test([...document.querySelectorAll('#bk-pane-count .bk-ph[data-bk-lb] img')].pop().getAttribute('src'))), "…drawn from the worker's thumbnail once it is in");
  // A refusal: the worker's sentence under the grid, no Retry (nothing would change), × lets it go.
  await page.evaluate(() => { window.__bk.upDelay = 0; window.__bk.uploadFail = { status: 409, code: 'TOO_MANY_PHOTOS', error: 'A count holds at most 30 photos' }; });
  await pickPhoto(page, '#bk-pane-count .bk-ph-add');
  await page.waitForSelector('#bk-pane-count .bk-ph.up.err', { timeout: 10000 });
  check(/Not uploaded\. A count holds at most 30 photos/.test(await text(page, '#bk-pane-count .bk-ph-err')) && !(await page.$('[data-bk-upretry]'))
    && /Not uploaded/.test(await text(page, '#bk-pane-count .bk-ph.up.err')), "a refused upload: the tile says Not uploaded, the worker's sentence is under the grid, no Retry");
  await noSideways(page, 'This week with photos and a failed one');
  await page.click('[data-bk-updrop]');
  check(!(await page.$('#bk-pane-count .bk-ph.up')) && !(await page.$('#bk-pane-count .bk-ph-err')), '× lets the failed one go');
  // A server fault: Retry sends the same shrunk photo again.
  await page.evaluate(() => { window.__bk.uploadFail = { status: 500, code: 'D1', error: 'D1 is having a moment' }; });
  await pickPhoto(page, '#bk-pane-count .bk-ph-add');
  await page.waitForSelector('[data-bk-upretry]', { timeout: 10000 });
  await page.click('[data-bk-upretry]');
  await waitUploads(page);
  const last = (await calls(page, 'backroom-photo-upload')).pop().body;
  check(/Optional · 5 photos/.test(await head()) && last.categoryId === null && Math.max(...last.imgDims) === 1280, `a 500 offers Retry, and Retry lands it as "Whole backroom" (${await head()})`);
  const urls = await page.evaluate(() => Object.values(window.__bk.urls));
  check(urls.length >= 9 && urls.every(n => n === 1), `🛑 every object URL minted was revoked exactly once (${urls.length} minted: ${JSON.stringify(urls)})`);
  // Second render: away to the Log and back.
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  await tab(page, 'count'); await page.waitForSelector('#bk-pane-count .bk-ph img');
  check(/Optional · 5 photos/.test(await head()) && (await tags(page, '#bk-pane-count')).length === 5, 'Log and back: the five photos are still there (second render)');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('9b. lightbox: open, next, re-tag, delete with a confirm (manager, desktop)', async () => {
  const { page, errs, imgs } = await open({ who: MANAGER, vp: DESK, opts: { photos: true } });
  await page.waitForSelector('#bk-pane-count .bk-ph[data-bk-lb] img');
  const cam = await page.evaluate(() => { const r = document.querySelector('#bk-pane-count .bk-cam[data-bk-photo="4"]').getBoundingClientRect(),
    n = document.querySelector('#bk-pane-count [data-bk-row="4"] .bk-nbtn:not(.bk-cam)').getBoundingClientRect(); return { right: Math.round(r.left - n.right), top: Math.round(r.top - n.top) }; });
  check(cam.right >= 0 && cam.right <= 14 && Math.abs(cam.top) <= 2, `on a desktop the camera is its own column, next to the note button (${JSON.stringify(cam)})`);
  await page.click('#bk-pane-count .bk-ph[data-bk-lb]');
  await page.waitForSelector('#bk-lb:not([hidden]) .bk-lb-img img');
  let lb = await lbState(page);
  check(lb && /^Kitchen · Dupont/.test(lb.cap) && /casey@example\.com · Sun, Dec 6 · 1:30 PM/.test(lb.cap) && lb.n === '1 of 3',
    `the lightbox: category · store, then who · when, and where it is (${JSON.stringify(lb)})`);
  check(/^https:\/\/api\.retjghub\.com\/\?action=backroom-photo&id=\w+$/.test(lb.src), `…the full photo, through the gated action (${lb.src})`);
  check(lb.cover && lb.prevOff && !lb.nextOff && lb.sel && lb.del, 'it covers the screen; Previous is off on the first; the category and Delete are offered');
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.bkLbx) === 'close', 'focus starts on Close');
  await page.click('#bk-lb [data-bk-lbx="next"]');
  lb = await lbState(page);
  check(/^Whole backroom · Dupont/.test(lb.cap) && lb.n === '2 of 3', `Next (${lb.n}: ${lb.cap.slice(0, 30)})`);
  await page.keyboard.press('ArrowRight');
  lb = await lbState(page);
  check(lb.n === '3 of 3' && lb.nextOff && /^x" data-pwned="1 · Dupont/.test(lb.cap), 'the arrow key steps too, and Next is off on the last');
  await page.keyboard.press('ArrowLeft');
  // Re-tag the whole-backroom photo to Kitchen.
  await page.selectOption('#bk-lb [data-bk-lbcat]', '4');
  await page.waitForFunction(() => window.__bk.calls.some(c => c.action === 'backroom-photo-update'));
  await settle(page);
  const upd = (await calls(page, 'backroom-photo-update')).pop().body;
  lb = await lbState(page);
  check(upd && upd.categoryId === 4 && typeof upd.id === 'string' && /^Kitchen · Dupont/.test(lb.cap) && lb.n === '2 of 3',
    `re-tag posts {id, categoryId: 4} as a number, and the caption follows (${JSON.stringify(upd)})`);
  check(JSON.stringify(await tags(page, '#bk-pane-count')) === JSON.stringify(['Kitchen', 'Kitchen', 'x" data-pwned="1'])
    && await page.evaluate(() => document.querySelector('#bk-pane-count .bk-cam[data-bk-photo="4"] .bk-n').textContent) === '2',
    'the grid behind it and the camera badge follow too');
  // Delete: Cancel sends nothing; Escape on the confirm leaves the photo open; Delete deletes.
  await page.click('#bk-lb [data-bk-lbx="del"]');
  const sheet = await answer(page, false);
  check(/Delete this photo\?/.test(sheet || '') && /The photo of Kitchen comes off Dupont's count for Monday, Dec 7\. This can't be undone\./.test(sheet || ''),
    `Delete asks first, naming the photo and the count, and says there is no undo (${(sheet || '').slice(0, 120)})`);
  check(!(await calls(page, 'backroom-photo-delete')).length && (await lbState(page)).n === '2 of 3', 'Cancel sends nothing and leaves the photo open');
  await page.click('#bk-lb [data-bk-lbx="del"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].some(x => x.style.zIndex === '99999'));
  await page.keyboard.press('Escape'); await settle(page);
  check(!(await dialogText(page)) && (await lbState(page)) && !(await calls(page, 'backroom-photo-delete')).length, "🔑 Escape answers the confirm, not the lightbox under it");
  await page.click('#bk-lb [data-bk-lbx="del"]');
  await answer(page, true);
  await page.waitForFunction(() => document.getElementById('bk-lb').hidden);
  const del = (await calls(page, 'backroom-photo-delete')).pop();
  check(del && del.method === 'POST' && del.body && typeof del.body.id === 'string' && (await tags(page, '#bk-pane-count')).length === 2
    && /Optional · 2 photos/.test(await text(page, '#bk-pane-count .bk-ph-head')), 'Delete posts the id, closes the photo, and the grid has two');
  // Escape closes; focus goes back to the tile that opened it.
  await page.click('#bk-pane-count .bk-ph[data-bk-lb]');
  await page.waitForSelector('#bk-lb:not([hidden])');
  await page.keyboard.press('Escape');
  check(await page.evaluate(() => document.getElementById('bk-lb').hidden && document.activeElement && document.activeElement.matches('.bk-ph[data-bk-lb]')), 'Escape closes it, and focus returns to its tile');
  // Left with it open (a back gesture): it hides with the page, and its keys stay behind.
  await page.click('#bk-pane-count .bk-ph[data-bk-lb]');
  await page.waitForSelector('#bk-lb:not([hidden])');
  await page.evaluate(() => window.navigateToPage('dashboard')); await settle(page);
  const away = await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    document.body.dispatchEvent(e); return { prevented: e.defaultPrevented, shown: document.getElementById('bk-lb').getBoundingClientRect().width > 0 }; });
  check(!away.prevented && !away.shown, `🛑 on another page the lightbox is not on screen and does not take the arrow keys (${JSON.stringify(away)})`);
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForSelector('#bk-pane-count .bk-ph[data-bk-lb] img');
  check(await page.evaluate(() => document.getElementById('bk-lb').hidden), '…and coming back, it is closed');
  // The tile's × asks first too.
  await page.click('#bk-pane-count [data-bk-phdel]');
  check(/Delete this photo\?/.test(await answer(page, true) || ''), "the tile's × asks first too");
  await page.waitForFunction(() => document.querySelectorAll('#bk-pane-count .bk-ph[data-bk-lb]').length === 1);
  check(imgs.every(u => /thumb=1$/.test(u) || !/thumb/.test(u)) && imgs.some(u => !/thumb=1/.test(u)), 'only the lightbox asks for a full-size photo');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('9c. Log gallery and All stores › Photos, with second renders (admin, phone)', async () => {
  const { page, errs } = await open({ who: ADMIN, opts: { photos: true, submitted: true } });
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  const phRow = await page.evaluate(() => { const r = [...document.querySelectorAll('#bk-pane-log tbody tr')].find(x => x.cells[0].textContent === 'Photos');
    return r ? [...r.cells].slice(1, -1).map(c => c.textContent.trim()) : null; });
  check(phRow && phRow[0] === '2 ›' && phRow[1] === '2 ›' && /^(—|\d+ ›)$/.test(phRow[3]), `the Log has a Photos row: counts that open them, — for a week with no count and none (${JSON.stringify(phRow)})`);
  await page.waitForSelector('#bk-pane-log [data-bk-gal] .bk-ph img');
  check((await calls(page, 'backroom-photos')).pop().url.includes('store=BL1&due=2026-12-07') && (await tags(page, '#bk-pane-log [data-bk-gal]')).length === 2
    && !(await page.$('#bk-pane-log [data-bk-phdel]')), 'the gallery opens on the newest count: its photos, read-only');
  await page.click('#bk-pane-log [data-bk-logph="2026-11-30"]');
  await page.waitForFunction(() => /due=2026-11-30/.test(window.__bk.calls.filter(c => c.action === 'backroom-photos').pop().url));
  await page.waitForSelector('#bk-pane-log [data-bk-gal] .bk-ph img');
  check(await page.inputValue('#bk-pane-log [data-bk-galdue]') === '2026-11-30' && /with the count for Monday, Nov 30/.test(await text(page, '#bk-pane-log [data-bk-gal]')),
    "a week's link opens that week's photos, and the picker follows");
  await page.click('#bk-pane-log [data-bk-gal] .bk-ph');
  await page.waitForSelector('#bk-lb:not([hidden])');
  let lb = await lbState(page);
  check(lb && !lb.sel && !lb.del && /· Coliseum/.test(lb.cap), `from the Log the lightbox is for looking: no category, no Delete (${lb && lb.cap})`);
  await page.click('#bk-lb [data-bk-lbx="close"]');
  await page.click('[data-bk-weeks="13"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 15);
  check(/deleted/.test(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-log tbody tr')].find(x => x.cells[0].textContent === 'Photos').textContent)),
    'past 8 weeks the Photos row says deleted');
  const goneDue = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-log [data-bk-galdue] option')].find(o => /deleted/.test(o.textContent)).value);
  await page.selectOption('#bk-pane-log [data-bk-galdue]', goneDue);
  check(/Photos are deleted after 8 weeks\. The count for .* itself is kept\./.test(await text(page, '#bk-pane-log [data-bk-gal]')), 'a week past 8 says its photos were deleted and the count is kept');
  await page.click('[data-bk-weeks="8"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 10);
  await page.click('[data-bk-weeks="13"]'); await page.waitForFunction(() => document.querySelectorAll('#bk-pane-log thead th').length === 15);
  check(await page.inputValue('#bk-pane-log [data-bk-galdue]') === goneDue, '8 weeks and back to 13: the picked week is still picked (second render)');
  await noSideways(page, 'Log with its gallery');
  // All stores › Photos.
  await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
  check(/3 photos/.test(await text(page, '#bk-pane-all .bk-st[data-bk-store="BL4"]')) && !/photo/.test(await text(page, '#bk-pane-all .bk-st[data-bk-store="BL2"]')),
    'a store tile says how many photos came with its count; one with no count and none says nothing');
  const before = (await calls(page, 'backroom-photos')).length;
  await page.click('[data-bk-view="photos"]');
  await page.waitForSelector('#bk-pane-all .bk-ps-row .bk-ph img');
  await page.waitForFunction(() => !/Loading…/.test(document.querySelector('#bk-pane-all [data-bk-allph]').textContent));
  const rows = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-all .bk-ps-row')].map(r => ({ n: r.querySelector('.bk-st-name').textContent,
    k: r.querySelectorAll('.bk-ph').length, t: r.querySelector('.bk-ps-strip').textContent.trim() })));
  check(rows.length === 7 && rows.find(r => r.n === 'Dupont').k === 3 && rows.find(r => r.n === 'Coliseum').k === 2
    && rows.find(r => r.n === 'South Bend').t === 'Nothing yet.' && rows.find(r => r.n === 'Battle Creek').t === 'Counted without photos.'
    && rows[5].n === 'FW2' && rows[5].t === 'Nothing yet.' && rows[6].n === 'Live Sales' && rows[6].k === 0,
    `every store a row: its photos in a strip, or why there are none (${JSON.stringify(rows)})`);
  const asked = (await calls(page, 'backroom-photos')).slice(before).map(c => new URL(c.url).searchParams.get('store')).sort();
  check(JSON.stringify(asked) === JSON.stringify(['BL1', 'BL4']), `only the stores with photos are asked for theirs (${JSON.stringify(asked)})`);
  await noSideways(page, 'All stores › Photos');
  await page.click('#bk-pane-all .bk-ps-row .bk-ph');
  await page.waitForSelector('#bk-lb:not([hidden])');
  lb = await lbState(page);
  check(lb && !lb.sel && !lb.del && /· Coliseum/.test(lb.cap) && lb.n === '1 of 2', `All stores' lightbox is read-only, captioned with the store (${lb && lb.cap})`);
  await page.click('#bk-lb [data-bk-lbx="close"]');
  // Second render: a past week, a different view and back.
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-11-30');
  await page.waitForFunction(() => /Monday, Nov 30/.test(document.querySelector('#bk-pane-all .bk-panel:last-child .bk-status')?.textContent || ''));
  await page.waitForFunction(() => document.querySelectorAll('#bk-pane-all .bk-ps-row .bk-ph').length >= 6, null, { timeout: 5000 });
  check(true, 'a past due date reads its own photos');
  await page.click('[data-bk-view="cat"]'); await page.waitForSelector('#bk-pane-all thead th.bk-edge');
  await page.click('[data-bk-view="photos"]'); await page.waitForSelector('#bk-pane-all .bk-ps-row .bk-ph img');
  check(await page.getAttribute('[data-bk-view="photos"]', 'aria-pressed') === 'true', 'by category and back to Photos (second render)');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('9d. Setup › Photos and a required photo (admin, desktop)', async () => {
  const { page, errs } = await open({ who: ADMIN, vp: DESK });
  await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup [data-bk-phreq]');
  check(await page.getAttribute('[data-bk-phreq="0"]', 'aria-pressed') === 'true', 'Setup has a Photos switch, on Optional');
  await page.click('[data-bk-phreq="1"]');
  await page.waitForFunction(() => /Saved\./.test(document.querySelector('#bk-pane-setup .bk-strip')?.textContent || ''));
  check(JSON.stringify((await calls(page, 'backroom-settings')).pop().body) === '{"photoRequired":true}' && await page.getAttribute('[data-bk-phreq="1"]', 'aria-pressed') === 'true',
    'Required posts {photoRequired: true} and the switch says so');
  await tab(page, 'count'); await page.waitForSelector('#bk-pane-count .bk-ph-head');
  check(/At least one needed · 0 photos/.test(await text(page, '#bk-pane-count .bk-ph-head')) && !!(await page.$('#bk-pane-count .bk-ph-head .bk-lbl.need')),
    'This week now says a photo is needed');
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.click('[data-bk-act="submit"]');
  const alert = await answer(page, true);
  check(/Add a photo first/.test(alert || '') && !(await calls(page, 'backroom-submit')).length, `with none, Submit explains instead of sending (${(alert || '').slice(0, 90)})`);
  // The worker refuses on its own too (a page that missed the switch): its sentence, read back.
  await tab(page, 'setup'); await page.click('[data-bk-phreq="0"]');
  await page.waitForFunction(() => /optional again/.test(document.querySelector('#bk-pane-setup .bk-strip')?.textContent || ''));
  await page.evaluate(() => { window.__bk.photoReq = true; });
  await tab(page, 'count');
  await page.click('[data-bk-act="submit"]'); await answer(page, true);
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Not sent\. Add at least one photo of the backroom before submitting/.test(await text(page, '#bk-pane-count .bk-strip.bad')), "409 PHOTO_REQUIRED reads the worker's sentence back");
  // With a photo, it goes.
  await pickPhoto(page, '#bk-pane-count .bk-ph-add'); await waitUploads(page);
  await page.click('[data-bk-act="submit"]');
  check(/, with 1 photo\./.test(await answer(page, true) || ''), 'the Submit sheet says how many photos go with it');
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  check(true, '…and it is sent');
  // Turning it on before migration-098: the worker's own sentence, and the switch stays Optional.
  await page.evaluate(() => { window.__bk.photoReq = false; window.__bk.phNotMigrated = true; });
  await tab(page, 'setup');
  await page.evaluate(() => window.bkLoadSetup()); await settle(page);
  await page.click('[data-bk-phreq="1"]');
  await page.waitForFunction(() => /Not saved\./.test(document.querySelector('#bk-pane-setup .bk-strip')?.textContent || ''));
  check(/Not saved\. Photos aren't set up yet\./.test(await text(page, '#bk-pane-setup .bk-strip')) && await page.getAttribute('[data-bk-phreq="0"]', 'aria-pressed') === 'true',
    `503 NOT_MIGRATED on the switch: the worker's sentence, and it stays Optional (${await text(page, '#bk-pane-setup .bk-strip')})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('9e. read-only, and photos not set up', async () => {
  // An executive: All stores › Photos and the Log's gallery, nothing to change them with.
  let { ctx, page, errs } = await open({ who: EXEC, vp: DESK, opts: { photos: true, submitted: true } });
  await page.waitForSelector('#bk-pane-all .bk-st');
  await page.click('[data-bk-view="photos"]'); await page.waitForSelector('#bk-pane-all .bk-ps-row .bk-ph img');
  await page.click('#bk-pane-all .bk-ps-row .bk-ph');
  let lb = await lbState(page);
  check(lb && !lb.sel && !lb.del, 'an executive opens a photo, with no category and no Delete');
  await page.click('#bk-lb [data-bk-lbx="close"]');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log [data-bk-gal] .bk-ph img');
  check(await page.evaluate(() => !document.querySelector('#page-backroom [data-bk-photo],#page-backroom [data-bk-phdel],#page-backroom .bk-cam')),
    '🛑 an executive is offered no camera and no ×, anywhere');
  check(!(await calls(page, 'backroom-photo-upload')).length && !errs.length, `…and sends nothing (${errs.slice(0, 1)})`);
  await ctx.close();
  // A view-only grant on This week: the grid, and nothing to change it with.
  ({ ctx, page, errs } = await open({ who: { ...ASSOC, pages: { backroom: 'view' } }, opts: { photos: true } }));
  await page.waitForSelector('#bk-pane-count .bk-ph img');
  const ro = await page.evaluate(() => ({ tiles: document.querySelectorAll('#bk-pane-count .bk-ph[data-bk-lb]').length,
    cam: !!document.querySelector('#bk-pane-count .bk-cam'), add: !!document.querySelector('#bk-pane-count .bk-ph-add'), del: !!document.querySelector('#bk-pane-count [data-bk-phdel]'),
    hint: !!document.querySelector('#bk-pane-count .bk-ph-hint') }));
  check(ro.tiles === 3 && !ro.cam && !ro.add && !ro.del && !ro.hint, `view-only: three photos to look at, no camera, no Take photo, no × (${JSON.stringify(ro)})`);
  await page.click('#bk-pane-count .bk-ph[data-bk-lb]');
  lb = await lbState(page);
  check(lb && !lb.sel && !lb.del, '…and the lightbox has no category or Delete');
  await page.click('#bk-lb [data-bk-lbx="close"]');
  await noSideways(page, 'This week, view-only with photos');
  await ctx.close();
  // migration-098 not run: the first upload finds out, the section says so, and the count still goes.
  ({ ctx, page, errs } = await open({ who: MANAGER, opts: { phNotMigrated: true } }));
  await page.waitForSelector('#bk-pane-count .bk-ph-head');
  check(/Optional · 0 photos/.test(await text(page, '#bk-pane-count .bk-ph-head')), 'without migration-098 the count carries photos: [] and reads "0 photos"');
  await pickPhoto(page, '#bk-pane-count .bk-cam[data-bk-photo="3"]');
  await page.waitForFunction(() => /Photos aren't set up yet/.test(document.querySelector('#bk-pane-count [data-bk-photos]')?.textContent || ''), null, { timeout: 10000 });
  check(/migration-098/.test(await text(page, '#bk-pane-count [data-bk-photos]')) && !(await page.$('#bk-pane-count .bk-ph.up'))
    && await page.evaluate(() => [...document.querySelectorAll('#bk-pane-count .bk-cam')].every(b => b.disabled)),
    "503 NOT_MIGRATED: the section says photos aren't set up yet, the waiting photo goes, the cameras switch off");
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.click('[data-bk-act="submit"]'); await answer(page, true);
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  check(true, '…and the count itself still submits');
  await ctx.close();
  // The current worker says photosReady: false up front, so the camera is never offered at all.
  ({ ctx, page, errs } = await open({ who: MANAGER, opts: { phNotMigrated: true, readyFlag: true } }));
  await page.waitForSelector('#bk-pane-count .bk-ph-head');
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-count .bk-cam')].every(b => b.disabled))
    && !(await page.$('#bk-pane-count .bk-ph-add:not([disabled])')),
    'photosReady: false from the count: every camera is off before anyone tries an upload');
  const urls = await page.evaluate(() => Object.values(window.__bk.urls));
  check(urls.every(n => n === 1), `every object URL revoked exactly once (${JSON.stringify(urls)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

await section('9f. an upload lands on its own store, whatever is on screen (admin)', async () => {
  const { page, errs } = await open({ who: ADMIN, vp: DESK, opts: { photos: true } });
  await page.waitForSelector('#bk-pane-count .bk-ph img');
  check(/Backroom count · Coliseum/.test(await text(page, '#bk-pane-count .bk-ttl')), 'an admin starts on Coliseum');
  await page.evaluate(() => { window.__bk.upDelay = 1500; });
  await pickPhoto(page, '#bk-pane-count .bk-ph-add');
  await page.waitForSelector('#bk-pane-count .bk-ph.up');
  await page.selectOption('#bk-store', 'BL4');
  await page.waitForFunction(() => /Dupont/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  await page.waitForSelector('#bk-pane-count .bk-ph img');
  check(!(await page.$('#bk-pane-count .bk-ph.up')) && (await tags(page, '#bk-pane-count')).length === 3, "Dupont's count does not show Coliseum's upload");
  await page.waitForFunction(() => window.__bk.ph['BL1|2026-12-07'] && window.__bk.ph['BL1|2026-12-07'].length === 3, null, { timeout: 15000 });
  const up = (await calls(page, 'backroom-photo-upload')).pop().body;
  check(up.store === 'BL1' && up.due === '2026-12-07', `it was sent to Coliseum, where it was taken (${up.store})`);
  check((await tags(page, '#bk-pane-count')).length === 3, '…and Dupont still has its own three');
  await page.selectOption('#bk-store', 'BL1');
  await page.waitForFunction(() => document.querySelectorAll('#bk-pane-count .bk-ph[data-bk-lb]').length === 3, null, { timeout: 5000 });
  check(true, 'back on Coliseum: three photos, the new one with them');
  const urls = await page.evaluate(() => Object.values(window.__bk.urls));
  check(urls.length && urls.every(n => n === 1), `every object URL revoked exactly once (${JSON.stringify(urls)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

// ── 10. Locations (Phase 3a): FW2 and the per-location switch ─────────────
const storeBox = page => page.evaluate(() => [...document.querySelectorAll('#bk-store option')].map(o => o.value + ':' + o.textContent));
const locRows = page => page.evaluate(() => [...document.querySelectorAll('#bk-pane-setup .bk-loc')].map(r => ({
  l: r.querySelector('.bk-loc-l').textContent, s: r.querySelector('.bk-loc-s').textContent,
  w: (r.querySelector('.bk-loc-w') || {}).textContent || '',
  on: r.querySelector('[data-bk-loc]').getAttribute('aria-checked'), dis: r.querySelector('[data-bk-loc]').disabled,
  err: (r.querySelector('.bk-loc-err') || {}).textContent || '' })));
const switched = (page, st, on) => page.waitForFunction(([s, v]) => document.querySelector(`[data-bk-loc="${s}"]`)?.getAttribute('aria-checked') === v, [st, String(on)], { timeout: 5000 });

await section('10a. locations: who sees FW2', async () => {
  let { ctx, page, errs } = await open({ who: ADMIN, vp: DESK });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  let o = await storeBox(page);
  check(JSON.stringify(o) === JSON.stringify(['BL1:Coliseum', 'BL2:South Bend', 'BL4:Dupont', 'BL14:Battle Creek', 'BL16:Indy East', 'FW2:FW2', 'LIVE:Live Sales']),
    `an admin's Store box lists the five stores, then FW2 and Live Sales by their own names (${JSON.stringify(o)})`);
  await page.selectOption('#bk-store', 'FW2');
  await page.waitForFunction(() => /FW2/.test(document.querySelector('#bk-pane-count .bk-ttl')?.textContent || ''));
  check(/Backroom count · FW2/.test(await text(page, '#bk-pane-count .bk-ttl')) && await page.isVisible('[data-bk-act="submit"]')
    && /There is no earlier count to compare with/.test(await text(page, '#bk-pane-count .bk-status')),
    "FW2's This week: its own form, Submit for an admin, nothing earlier to compare with");
  check((await calls(page, 'backroom-count')).pop().url.includes('store=FW2'), '…asked for as store=FW2');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  const heads = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-log thead th .bk-d2')].map(x => x.textContent));
  check(/Week by week · FW2/.test(await text(page, '#bk-pane-log .bk-ttl')) && heads.length === 8 && heads.every(h => h === 'Not started'),
    `FW2's Log: the weeks before its first count read "Not started", never Missed (${JSON.stringify(heads)})`);
  check(/0 of 0/.test(await text(page, '#bk-pane-log .bk-tiles')), 'and its On time tile scores none of them');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  // A manager with two stores (so the picker shows): those two, never FW2.
  ({ ctx, page, errs } = await open({ who: { ...MANAGER, stores: ['BL1', 'BL4'] } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  o = await storeBox(page);
  check(JSON.stringify(o) === JSON.stringify(['BL1:Coliseum', 'BL4:Dupont']), `🛑 a manager's Store box has their stores and no FW2 (${JSON.stringify(o)})`);
  await ctx.close();
  // An executive who holds every store sees FW2 in the Log's Store box; one who holds some does not.
  ({ ctx, page, errs } = await open({ who: EXEC, vp: DESK }));
  await page.waitForSelector('#bk-pane-all .bk-st');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  o = await storeBox(page);
  check(o.length === 7 && o[5] === 'FW2:FW2' && o[6] === 'LIVE:Live Sales', `an executive who holds every store has FW2 and Live Sales, last (${JSON.stringify(o)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: { ...EXEC, stores: ['BL1', 'BL2', 'BL4', 'BL14'] }, vp: DESK }));
  await page.waitForSelector('#bk-pane-all .bk-st');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  o = await storeBox(page);
  check(o.length === 4 && !o.some(x => x.startsWith('FW2')), `🛑 an executive who holds some stores does not (${JSON.stringify(o)})`);
  await ctx.close();
});

await section('10b. Setup › Locations: off behind a confirm, on without one, a refusal; then everywhere (admin, phone)', async () => {
  const { page, errs } = await open({ who: ADMIN, opts: { submitted: true } });
  // 🛑 Native confirm()/alert() freeze the installed PWA (pwa-safe-dialogs): any that opens is recorded.
  const natives = [];
  page.on('dialog', d => { natives.push(d.type()); d.dismiss().catch(() => {}); });
  await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup [data-bk-loc]');
  let rows = await locRows(page);
  check(JSON.stringify(rows.map(r => r.l)) === JSON.stringify(['Coliseum', 'South Bend', 'Dupont', 'Battle Creek', 'Indy East', 'FW2', 'Live Sales'])
    && rows.every(r => r.on === 'true' && r.s === 'Counted weekly'),
    `Setup › Locations lists every location, each switched on and "Counted weekly" (${JSON.stringify(rows.map(r => r.l + ':' + r.s))})`);
  check(/Locations/.test(await text(page, '[data-bk-locs] .bk-bar')) && /On: counted every week/.test(await text(page, '[data-bk-locs] .bk-legend'))
    && /Off: not due, never Missed/.test(await text(page, '[data-bk-locs] .bk-legend')), 'its panel has a bar and a legend for both states');
  // A real button, role="switch", named by its location, a thumb's size, on screen and the thing a tap lands on.
  const sw = await page.evaluate(() => { const b = document.querySelector('[data-bk-loc="BL2"]'); b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const nm = document.getElementById(b.getAttribute('aria-labelledby'));
    return { tag: b.tagName, type: b.type, role: b.getAttribute('role'), name: nm && nm.textContent, w: r.width, h: r.height,
      onScreen: r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight, hit: !!hit && b.contains(hit) }; });
  check(sw.tag === 'BUTTON' && sw.type === 'button' && sw.role === 'switch' && sw.name === 'South Bend' && sw.w >= 44 && sw.h >= 44 && sw.onScreen && sw.hit,
    `each switch is a real button, role="switch", named by its location, ≥ 44px and the thing a tap lands on (${JSON.stringify(sw)})`);
  await page.focus('[data-bk-loc="BL1"]');
  await page.keyboard.press('Tab');
  const fv = await page.evaluate(() => { const a = document.activeElement, t = a && a.querySelector('.bk-tg-tr');
    return { loc: a && a.dataset.bkLoc, fv: !!a && a.matches(':focus-visible'), ol: t ? getComputedStyle(t).outlineStyle : '' }; });
  check(fv.loc === 'BL2' && fv.fv && fv.ol === 'solid', `Tab moves to the next switch and its focus ring shows (${JSON.stringify(fv)})`);
  // Off asks first, in the app's own dialog; Cancel sends nothing.
  await page.click('[data-bk-loc="BL2"]');
  const no = await answer(page, false);
  check(/Stop counting South Bend\?/.test(no || '') && /From its current count it won't be due or show as Missed\. Its past weeks stay in the log\./.test(no || '')
    && /Switch off/.test(no || ''), `switching off asks first, in a uiConfirm (${(no || '').slice(0, 170)})`);
  check(!(await calls(page, 'backroom-location')).length && (await locRows(page))[1].on === 'true', '…and Cancel sends nothing and leaves it on');
  await page.click('[data-bk-loc="BL2"]');
  await answer(page, true);
  await switched(page, 'BL2', false);
  let post = (await calls(page, 'backroom-location')).pop();
  rows = await locRows(page);
  check(post && post.method === 'POST' && JSON.stringify(post.body) === '{"store":"BL2","on":false}', `Switch off posts {store: 'BL2', on: false} (${JSON.stringify(post && post.body)})`);
  check(rows[1].on === 'false' && rows[1].s === 'Off from the count due Mon, Dec 7' && rows.filter(r => r.on === 'true').length === 6,
    `…and South Bend is drawn from the answer: Off, from the count due Mon, Dec 7 (${rows[1].s})`);
  // Who switched it (2026-12-08): the last change under the location, from the answer; nothing under one never switched.
  check(rows[1].w === 'Switched off by Admin · Mon, Dec 7 · 2:00 PM' && rows.filter(r => r.w).length === 1,
    `…with who switched it and when, under South Bend only (${JSON.stringify(rows.map(r => r.w))})`);
  // On: no question, and every switch waits while it saves.
  await page.evaluate(() => { window.__bk.locDelay = 800; });
  await page.click('[data-bk-loc="BL2"]');
  await page.waitForTimeout(200);
  const mid = await locRows(page);
  check(!(await dialogText(page)) && mid.every(r => r.dis) && mid[1].s === 'Saving…',
    `switching on asks nothing, and every switch is disabled while it saves (${JSON.stringify(mid.map(r => r.dis))} · ${mid[1].s})`);
  await switched(page, 'BL2', true);
  post = (await calls(page, 'backroom-location')).pop();
  rows = await locRows(page);
  check(JSON.stringify(post.body) === '{"store":"BL2","on":true}' && rows[1].s === 'Counted weekly' && rows.every(r => !r.dis),
    `…it posts {store: 'BL2', on: true}, and South Bend is counted weekly again (${JSON.stringify(post.body)})`);
  check(rows[1].w === 'Switched back on by Admin · Mon, Dec 7 · 2:00 PM', `…and says it was switched back on, by whom (${rows[1].w})`);
  check(await page.evaluate(() => document.activeElement && document.activeElement.dataset.bkLoc) === 'BL2', 'the switch has its focus back after the redraw');
  // A refusal: the worker's own sentence beside that switch, which stays where the server has it.
  await page.evaluate(() => { window.__bk.locDelay = 0; window.__bk.locFail = { status: 403, code: 'ADMIN_ONLY', error: 'Only admins and superusers change this' }; });
  await page.click('[data-bk-loc="FW2"]'); await answer(page, true);
  await page.waitForSelector('[data-bk-locs] .bk-loc-err');
  rows = await locRows(page);
  check(rows[5].on === 'true' && rows[5].err === 'Not changed. Only admins and superusers change this' && rows.every(r => !r.dis) && rows.filter(r => r.err).length === 1,
    `a refusal says the worker's sentence beside that switch, and it stays on (${rows[5].err})`);
  // Off for real, then look at it everywhere.
  await page.click('[data-bk-loc="BL2"]'); await answer(page, true);
  await switched(page, 'BL2', false);
  check(!(await page.$('[data-bk-locs] .bk-loc-err')), 'the next switch clears the old refusal');
  await tab(page, 'count');
  await page.selectOption('#bk-store', 'BL2');
  await page.waitForFunction(() => /Switched off/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  const cnt = await text(page, '#bk-pane-count');
  check(/Switched off\. South Bend isn't counted while it's switched off\. An admin can switch it back on in Setup\./.test(cnt)
    && !(await page.$('[data-bk-act="submit"]')) && !/Read only/.test(cnt) && !/Due today|Overdue/.test(cnt),
    'This week for a location switched off: the strip, no Submit, no "Read only", nothing due');
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-count [data-bk-in],#bk-pane-count [data-bk-step]')].every(i => i.disabled))
    && !(await page.isVisible('#bk-tab-count-n')), '…the form is read-only and the tab says nothing is due');
  // All stores › By week: Off is muted text, and a location off or not started is not counted against "N of M".
  await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
  await page.click('[data-bk-view="weeks"]'); await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
  const wk = await page.evaluate(() => {
    const rs = [...document.querySelectorAll('#bk-pane-all tbody tr')].map(r => ({ n: r.cells[0].textContent, c: [...r.cells].slice(1) }));
    const off = (rs.find(r => r.n === 'South Bend') || { c: [] }).c[0], fw = rs.find(r => r.n === 'FW2'), lv = rs.find(r => r.n === 'Live Sales');
    const nyet = [...document.querySelectorAll('#bk-pane-all tbody td.bk-nc')].find(td => td.textContent === 'not yet');
    return { off: off && off.textContent, chip: !!(off && off.querySelector('.bk-chip')), col: off && getComputedStyle(off).color,
      dim: nyet && getComputedStyle(nyet).color, fw: fw && fw.c.map(td => td.textContent), lv: lv && lv.c.map(td => td.textContent),
      last: rs.length && rs[rs.length - 1].n, prev: rs.length > 1 && rs[rs.length - 2].n,
      foot: [...document.querySelectorAll('#bk-pane-all tfoot td')].slice(1).map(td => td.textContent),
      legend: document.querySelector('#bk-pane-all .bk-legend').textContent.replace(/\s+/g, ' ') };
  });
  check(wk.off === 'Off' && !wk.chip && wk.col && wk.col === wk.dim, `By week: South Bend's week switched off reads "Off", muted like "not yet", no chip (${JSON.stringify([wk.off, wk.chip, wk.col, wk.dim])})`);
  check(/Off: switched off in Setup that week, so not due and never Missed/.test(wk.legend), 'the legend says what Off means');
  check(wk.prev === 'FW2' && wk.fw && wk.fw[0] === 'not yet' && wk.fw.slice(1).every(t => t === '—'), `FW2 has its own row: due this week, nothing before it started (${JSON.stringify(wk.fw)})`);
  check(wk.last === 'Live Sales' && wk.lv && wk.lv.every(t => t === '—'), `Live Sales has its row, last: not started on Dec 7, so "—", never "not yet" (${JSON.stringify(wk.lv)})`);
  check(/2 of 5 stores$/.test(wk.foot[0]) && !/ of /.test(wk.foot[1]),
    `"N of M" leaves out a location switched off or not started that week (${JSON.stringify(wk.foot.slice(0, 2))})`);
  await page.click('[data-bk-view="cat"]'); await page.waitForSelector('#bk-pane-all thead th.bk-edge');
  const cols = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-all thead th.bk-edge')].map(th => th.firstChild.textContent));
  check(cols.includes('FW2') && !cols.includes('South Bend'), `By category: FW2 has a column, South Bend (off for this count) none (${JSON.stringify(cols)})`);
  // A week before FW2's first count: it reads Not started, and is not one of the locations owed.
  await page.selectOption('#bk-pane-all [data-bk-alldue]', '2026-11-30');
  await page.waitForFunction(() => /Monday, Nov 30/.test(document.querySelector('#bk-pane-all .bk-status')?.textContent || ''));
  const past = { line: await text(page, '#bk-pane-all .bk-status'), fw: await text(page, '#bk-pane-all .bk-st[data-bk-store="FW2"]') };
  check(/^4 of 5 stores counted for Monday, Nov 30/.test(past.line) && /Not started/.test(past.fw) && !/Missed/.test(past.fw),
    `before FW2's first count: "Not started", and left out of "N of M" (${past.line} | ${past.fw})`);
  await page.click('[data-bk-view="photos"]'); await page.waitForSelector('#bk-pane-all .bk-ps-row');
  check(await page.evaluate(() => [...document.querySelectorAll('#bk-pane-all .bk-ps-row .bk-st-name')].map(n => n.textContent).slice(-2).join()) === 'FW2,Live Sales', 'Photos: FW2 and Live Sales have their rows, last');
  await page.click('#bk-pane-all .bk-st[data-bk-store="FW2"]');
  await page.waitForFunction(() => /Week by week · FW2/.test(document.querySelector('#bk-pane-log .bk-ttl')?.textContent || ''), null, { timeout: 4000 });
  check(await page.inputValue('#bk-store') === 'FW2', "FW2's tile opens its log, and the Store box follows");
  check(!natives.length, `🛑 no native confirm or alert (${natives.join(',')})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('10c. a store switched off, as its manager (phone)', async () => {
  let { ctx, page, errs } = await open({ who: { ...MANAGER, stores: ['BL2'] }, opts: { off: { BL2: '2026-12-07' } } });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  const t = await text(page, '#bk-pane-count');
  check(/Switched off\. South Bend isn't counted while it's switched off\./.test(t) && !(await page.$('[data-bk-act="submit"]'))
    && !/Read only|Due today|Counting for/.test(t) && /Off for Monday, Dec 7/.test(t) && !(await page.isVisible('#bk-tab-count-n')),
    "its manager sees the Switched off strip, \"Off for\" the week, no Submit, no Read only, and the tab says nothing is due");
  await noSideways(page, 'This week, switched off');
  await ctx.close();
  // Before the window opens it says the same, not "Opens Sunday".
  ({ ctx, page, errs } = await open({ who: { ...MANAGER, stores: ['BL2'] }, opts: { off: { BL2: '2026-12-07' }, state: 'closed' } }));
  await page.waitForSelector('#bk-pane-count .bk-strip');
  check(/Switched off/.test(await text(page, '#bk-pane-count .bk-strip')) && !/Opens/.test(await text(page, '#bk-pane-count'))
    && !(await page.isVisible('#bk-tab-count-n')), 'switched off before it opens: the same strip, not "Opens Sunday", and no badge');
  await ctx.close();
  // Switched off while a manager had the form open: the worker's 409 LOCATION_OFF sentence, numbers kept.
  ({ ctx, page, errs } = await open({ who: MANAGER }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-step="1"]');
  await page.evaluate(() => { window.__bk.off.BL4 = '2026-12-07'; });
  await page.click('[data-bk-act="submit"]'); await answer(page, true);
  await page.waitForSelector('#bk-pane-count .bk-strip.bad');
  check(/Not sent\. Backroom Inventory is switched off for Dupont this week/.test(await text(page, '#bk-pane-count .bk-strip.bad'))
    && await page.inputValue('#bk-pane-count [data-bk-in="1"]') === '1', "409 LOCATION_OFF reads the worker's sentence back, and the numbers stay");
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

for (const theme of ['light', 'dark', 'oled']) {
  await section(`10d. paint: locations [${theme} 390]`, async () => {
    // South Bend's last change carries markup in the name, to prove it is drawn as text.
    const { page, errs } = await open({ who: ADMIN, theme, opts: { off: { BL2: '2026-12-07' }, submitted: true,
      locChanged: { BL2: { on: false, from: '2026-12-07', undo: false, by: 'Drew <b>K</b>', role: 'admin', at: '2026-12-08T20:02:00.000Z' } } } });
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    await page.selectOption('#bk-store', 'BL2');
    await page.waitForFunction(() => /Switched off/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''));
    await settle(page);
    await contrast(page, `[${theme} 390] This week, switched off`, '#bk-pane-count');
    await noSideways(page, `[${theme}] This week, switched off`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-count-off.png`), fullPage: true });
    await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup [data-bk-loc]');
    await page.evaluate(() => { window.__bk.locFail = { status: 403, code: 'ADMIN_ONLY', error: 'Only admins and superusers change this' }; });
    await page.click('[data-bk-loc="FW2"]'); await answer(page, true);
    await page.waitForSelector('[data-bk-locs] .bk-loc-err'); await settle(page);
    await contrast(page, `[${theme} 390] Setup › Locations`, '[data-bk-locs]');
    const w = await page.evaluate(() => ({ t: document.querySelector('[data-bk-locs] .bk-loc-w')?.textContent, b: !!document.querySelector('[data-bk-locs] .bk-loc-w b') }));
    check(w.t === 'Switched off by Drew <b>K</b> · Tue, Dec 8 · 3:02 PM' && !w.b, `[${theme}] who switched it is drawn as text, in Eastern time (${w.t})`);
    await noSideways(page, `[${theme}] Setup › Locations`);
    // The switch is not text, but it must still be seen: each track ≥ 3:1 on the panel (WCAG 1.4.11).
    const tr = await page.evaluate(() => {
      const rgba = s => { const m = String(s).match(/[\d.]+/g) || []; return [+m[0], +m[1], +m[2], m[3] == null ? 1 : +m[3]]; };
      const lum = c => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
      const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const panel = rgba(getComputedStyle(document.querySelector('[data-bk-locs] .bk-loc')).backgroundColor);
      return ['BL1', 'BL2'].map(s => ratio(rgba(getComputedStyle(document.querySelector(`[data-bk-loc="${s}"] .bk-tg-tr`)).backgroundColor), panel));
    });
    check(tr.every(r => r >= 3), `[${theme}] an on and an off switch both stand ≥ 3:1 off the panel (${tr.map(r => r.toFixed(2))})`);
    // DESIGN.md: nothing under 11px, nothing heavier than 600 — the panel and the Switched off strip.
    const type = await page.evaluate(() => [...document.querySelectorAll('[data-bk-locs] *, #bk-pane-count .bk-strip *')]
      .filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()))
      .map(n => ({ t: n.textContent.trim().slice(0, 24), fs: parseFloat(getComputedStyle(n).fontSize), fw: Number(getComputedStyle(n).fontWeight) }))
      .filter(x => x.fs < 11 || x.fw > 600));
    check(!type.length, `[${theme}] Locations' text is ≥ 11px and ≤ 600 weight (${JSON.stringify(type.slice(0, 3))})`);
    measured.push(`${`[${theme} 390] switch tracks`.padEnd(36)} on ${tr[0].toFixed(2)}:1, off ${tr[1].toFixed(2)}:1`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-setup-locations.png`), fullPage: true });
    await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
    await page.click('[data-bk-view="weeks"]'); await page.waitForSelector('#bk-pane-all table .bk-chip.missed');
    await settle(page);
    await contrast(page, `[${theme} 390] all › by week, with Off`, '#bk-pane-all');
    await noSideways(page, `[${theme}] all › by week, with Off`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-all-weeks-off.png`), fullPage: true });
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

// ── 11. Setup › Weekly summary email (PR 2): superusers only ─────────────
const SUM_SUBJ = 'Weekly Backroom Inventory Summary — Wk49';
const sumOpen = async page => { await tab(page, 'setup'); await page.waitForSelector('[data-bk-sumbox] .bk-sum-st', { timeout: 5000 }); await settle(page); };
const sumState = page => page.evaluate(() => {
  const box = document.querySelector('[data-bk-sumbox]'), q = s => box && box.querySelector(s);
  const t = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : null), dis = s => (q(s) ? q(s).disabled : null);
  return { status: t(q('.bk-sum-st')), picked: t(q('.bk-sum-n')), time: q('[data-bk-sumtime]') ? q('[data-bk-sumtime]').value : null,
    people: box ? [...box.querySelectorAll('[data-bk-sumrcp]')].map(i => i.dataset.bkSumrcp) : [],
    checked: box ? [...box.querySelectorAll('[data-bk-sumrcp]')].filter(i => i.checked).map(i => i.dataset.bkSumrcp) : [],
    save: dis('[data-bk-suma="save"]'), send: dis('[data-bk-suma="send"]'), preview: dis('[data-bk-suma="preview"]'),
    setMsg: t(q('[data-bk-summsg="set"]')), mailMsg: t(q('[data-bk-summsg="mail"]')),
    sends: box ? [...box.querySelectorAll('.bk-sum-send')].map(t) : [], text: t(box),
    controls: box ? box.querySelectorAll('input,button,select,textarea').length : 0 };
});
const sumGets = page => page.evaluate(() => window.__bk.calls.filter(c => c.action === 'backroom-summary').length);

await section('11a. summary: a superuser sees it after Locations; an admin neither sees it nor asks', async () => {
  let { ctx, page, errs } = await open({ who: ADMIN, vp: DESK });
  await tab(page, 'setup'); await page.waitForSelector('#bk-pane-setup [data-bk-loc]'); await settle(page);
  const n = await page.evaluate(() => window.__bk.calls.filter(c => /^backroom-summary/.test(c.action)).length);
  check(!(await page.$('#bk-pane-setup [data-bk-sumbox] .bk-panel')) && !/Weekly summary email/.test(await text(page, '#bk-pane-setup')) && n === 0,
    `🛑 an admin's Setup has no summary panel and makes no backroom-summary request (${n})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts: { submitted: true } }));
  await sumOpen(page);
  const after = await page.evaluate(() => { const a = document.querySelector('#bk-pane-setup [data-bk-locs] .bk-panel'), b = document.querySelector('#bk-pane-setup [data-bk-sumbox] .bk-panel');
    return !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)); });
  check(/Weekly summary email/.test(await text(page, '[data-bk-sumbox] .bk-bar') || '') && after && await sumGets(page) === 1,
    "a superuser's Setup has the Weekly summary email panel, after Locations, read once");
  check(/Mon, Dec 7/.test(await text(page, '[data-bk-sumbox] .bk-bar') || ''), 'its bar names the count in play');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('11b. summary: the checklist, the fallback time, Save, and the second render (superuser, phone)', async () => {
  const { page, errs } = await open({ who: SUPER, opts: { submitted: true } });
  const natives = [];
  page.on('dialog', d => { natives.push(d.type()); d.dismiss().catch(() => {}); });
  await sumOpen(page);
  let s = await sumState(page);
  check(JSON.stringify(s.people) === '["u1","u2","u3","u4"]' && JSON.stringify(s.checked) === '["u1","u3"]' && s.picked === '2 picked',
    `everyone who can get it is listed, pre-checked from the saved list, "2 picked" (${JSON.stringify([s.people, s.checked, s.picked])})`);
  const rows = await page.evaluate(() => [...document.querySelectorAll('[data-bk-sumrcp]')].map(i => { const l = i.labels && i.labels[0];
    l && l.scrollIntoView({ block: 'center' });
    const r = (l || i).getBoundingClientRect(), hit = l && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { type: i.type, n: i.labels ? i.labels.length : 0, txt: l ? l.textContent.replace(/\s+/g, ' ').trim() : '', h: r.height,
      fits: r.left >= 0 && r.right <= innerWidth + 1, hit: !!hit && l.contains(hit) }; }));
  check(rows.length === 4 && rows.every(r => r.type === 'checkbox' && r.n === 1 && r.h >= 44 && r.fits && r.hit),
    `each person is a real checkbox with its own label, a row ≥ 44px that a tap lands on (${JSON.stringify(rows.map(r => [r.type, r.n, Math.round(r.h), r.fits, r.hit]))})`);
  check(/Avery Q/.test(rows[0].txt) && /avery@example\.com/.test(rows[0].txt) && /Superuser/.test(rows[0].txt)
    && /ops@example\.com/.test(rows[1].txt) && /Admin/.test(rows[1].txt) && !/null/.test(rows[1].txt) && /Drew <b>K<\/b>/.test(rows[3].txt),
    `each row: the name (else the email), the email, the role; a name is text, never markup (${JSON.stringify(rows.map(r => r.txt))})`);
  const dimEmail = await page.evaluate(() => { const e = document.querySelector('label:has([data-bk-sumrcp="u1"]) .bk-sum-pe'), n = document.querySelector('label:has([data-bk-sumrcp="u1"]) .bk-sum-pn');
    return !!e && !!n && getComputedStyle(e).color !== getComputedStyle(n).color; });
  check(dimEmail, 'the email is drawn dim beside the name');
  const tm = await page.evaluate(() => { const i = document.querySelector('[data-bk-sumtime]');
    return i && { type: i.type, v: i.value, lbl: i.labels && i.labels[0] ? i.labels[0].textContent.replace(/\s+/g, ' ').trim() : '' }; });
  check(tm && tm.type === 'time' && tm.v === '08:00' && /If anyone hasn't counted, send at/.test(tm.lbl) && /the day after the deadline, Eastern time/.test(s.text),
    `the fallback time: <input type="time">, labelled, with its hint (${JSON.stringify(tm)})`);
  check(s.save === true, 'Save is off until something changes');
  await page.click('[data-bk-sumrcp="u2"]');
  s = await sumState(page);
  check(s.save === false && s.picked === '3 picked', `ticking a box turns Save on and counts it (${s.picked})`);
  await page.click('label:has([data-bk-sumrcp="u2"]) .bk-sum-pn');
  s = await sumState(page);
  check(s.save === true && s.picked === '2 picked' && !s.checked.includes('u2'), 'the label ticks it too, and back at the saved list Save is off again');
  await page.click('[data-bk-sumrcp="u2"]'); await page.click('[data-bk-sumrcp="u3"]');
  await page.fill('[data-bk-sumtime]', '07:30');
  s = await sumState(page);
  check(s.save === false && /Not saved yet/.test(s.text), 'a change says it is not saved yet');
  // The second render under a draft: a Setup redraw (the categories' Add) keeps the ticks and the time.
  await page.click('[data-bk-ed="add"]'); await settle(page);
  s = await sumState(page);
  check(JSON.stringify(s.checked) === '["u1","u2"]' && s.time === '07:30' && s.save === false, `a Setup redraw keeps the unsaved ticks and time (${JSON.stringify([s.checked, s.time])})`);
  await page.click('[data-bk-ed="cancel"]');
  // A refusal keeps the edits and says the worker's sentence.
  await page.evaluate(() => { window.__bk.sumSaveFail = { status: 400, code: 'BAD_RECIPIENT', error: 'Every recipient must be an active person with an email address' }; });
  await page.click('[data-bk-suma="save"]');
  await page.waitForFunction(() => /Not saved/.test(document.querySelector('[data-bk-summsg="set"]')?.textContent || ''), null, { timeout: 5000 });
  s = await sumState(page);
  check(/Not saved\. Every recipient must be an active person with an email address/.test(s.setMsg) && JSON.stringify(s.checked) === '["u1","u2"]' && s.time === '07:30' && s.save === false,
    `a refusal is said inline and the edits stay (${s.setMsg})`);
  await page.click('[data-bk-suma="save"]');
  await page.waitForFunction(() => /^Saved/.test(document.querySelector('[data-bk-summsg="set"]')?.textContent.trim() || ''), null, { timeout: 5000 });
  const post = (await calls(page, 'backroom-summary-settings')).pop();
  check(post && post.method === 'POST' && JSON.stringify(post.body) === '{"recipients":["u1","u2"],"fallbackTime":"07:30"}',
    `Save posts exactly {recipients, fallbackTime} (${JSON.stringify(post && post.body)})`);
  await page.waitForFunction(n => window.__bk.calls.filter(c => c.action === 'backroom-summary').length > n, 1, { timeout: 5000 });
  await settle(page);
  s = await sumState(page);
  check(JSON.stringify(s.checked) === '["u1","u2"]' && s.time === '07:30' && s.save === true && s.picked === '2 picked' && /Saved/.test(s.setMsg || ''),
    `…then the panel is read again, and shows what was saved, Save off (${JSON.stringify([s.checked, s.time, s.save])})`);
  // Away and back: drawn from what is in hand, and still works.
  await tab(page, 'count'); await tab(page, 'setup'); await page.waitForSelector('[data-bk-sumbox] .bk-sum-st');
  await page.click('[data-bk-sumrcp="u4"]');
  s = await sumState(page);
  check(s.save === false && s.picked === '3 picked', 'after leaving Setup and coming back, the checklist still works');
  check(!natives.length, `🛑 no native confirm or alert (${natives.join(',')})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('11c. summary: Preview in a sandboxed dialog (superuser, phone)', async () => {
  const { page, errs } = await open({ who: SUPER, opts: { submitted: true } });
  await sumOpen(page);
  await page.click('[data-bk-suma="preview"]');
  await page.waitForSelector('#bk-pv:not([hidden]) iframe', { timeout: 5000 });
  await settle(page);
  const pv = await page.evaluate(() => { const d = document.getElementById('bk-pv'), f = d.querySelector('iframe'), lb = document.getElementById(d.getAttribute('aria-labelledby') || '');
    const r = f.getBoundingClientRect();
    return { role: d.getAttribute('role'), modal: d.getAttribute('aria-modal'), label: lb && lb.textContent.trim(), has: f.hasAttribute('sandbox'), sandbox: f.getAttribute('sandbox'),
      same: f.getAttribute('srcdoc') === window.__bk.pvHtml, title: f.getAttribute('title') || '', focus: document.activeElement && document.activeElement.dataset.bkPvx,
      fit: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1 && r.width > 300 && r.height > 300, ran: window.__bkPvRan, txt: d.textContent.replace(/\s+/g, ' ') }; });
  check(pv.role === 'dialog' && pv.modal === 'true' && pv.label === SUM_SUBJ, `Preview opens a dialog (role, aria-modal) labelled by the subject (${JSON.stringify([pv.role, pv.modal, pv.label])})`);
  check(pv.has && pv.sandbox === '', `🛑 the email sits in an iframe whose sandbox attribute is present and EMPTY: no scripts, no navigation (${JSON.stringify(pv.sandbox)})`);
  check(pv.same && /email/i.test(pv.title) && pv.ran === undefined, 'its srcdoc is the email the worker built, the frame has a title, and the email\'s script did not run');
  check(pv.focus === 'close' && pv.fit && /Nothing is sent/i.test(pv.txt), `focus lands on Close, the frame fits the phone, and the dialog says nothing is sent (${JSON.stringify([pv.focus, pv.fit])})`);
  check((await calls(page, 'backroom-summary-preview')).length === 1 && !(await calls(page, 'backroom-summary-send')).length, 'Preview asks for the preview and sends nothing');
  await noSideways(page, 'the Preview dialog');
  // Focus stays in the dialog.
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
  check(await page.evaluate(() => document.getElementById('bk-pv').contains(document.activeElement)), 'Tab keeps focus inside the dialog');
  await page.focus('#bk-pv [data-bk-pvx="close"]');
  await page.keyboard.press('Escape'); await settle(page);
  let after = await page.evaluate(() => ({ hidden: document.getElementById('bk-pv').hidden, f: document.activeElement && document.activeElement.dataset.bkSuma }));
  check(after.hidden && after.f === 'preview', `Escape closes it and focus returns to Preview (${JSON.stringify(after)})`);
  // The second time: Close, and a click on the backdrop.
  await page.click('[data-bk-suma="preview"]'); await page.waitForSelector('#bk-pv:not([hidden]) iframe');
  await page.click('#bk-pv [data-bk-pvx="close"]'); await settle(page);
  after = await page.evaluate(() => ({ hidden: document.getElementById('bk-pv').hidden, f: document.activeElement && document.activeElement.dataset.bkSuma }));
  check(after.hidden && after.f === 'preview', 'opened again, Close shuts it and focus returns to Preview');
  // A refusal: said under the buttons, no dialog.
  await page.evaluate(() => { window.__bk.sumPvFail = { status: 500, error: 'D1 is having a moment' }; });
  await page.click('[data-bk-suma="preview"]');
  await page.waitForFunction(() => /D1 is having a moment/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  check(await page.evaluate(() => document.getElementById('bk-pv').hidden) && /Couldn't load the preview/.test((await sumState(page)).mailMsg || ''), "a failed preview is said inline, and no dialog opens");
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('11d. summary: Send now behind a uiConfirm, its result, and NO_RECIPIENTS (superuser, desktop)', async () => {
  let { ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts: { submitted: true } });
  const natives = [];
  page.on('dialog', d => { natives.push(d.type()); d.dismiss().catch(() => {}); });
  await sumOpen(page);
  let s = await sumState(page);
  check(s.send === false && /Nothing sent yet\./.test(s.text), 'Send now is on with people saved, and Recent sends says nothing is sent yet');
  await page.click('[data-bk-suma="send"]');
  const no = await answer(page, false);
  check(/Send the summary now\?/.test(no || '') && /It goes to 2 people as “Weekly Backroom Inventory Summary — Wk49”\./.test(no || '') && /Send$/.test(no || ''),
    `Send now asks first, in a uiConfirm, naming the people and the subject (${(no || '').slice(0, 140)})`);
  check(!(await calls(page, 'backroom-summary-send')).length, '…and Cancel posts nothing');
  await page.click('[data-bk-suma="send"]'); await answer(page, true);
  await page.waitForFunction(() => /Sent to/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  let post = (await calls(page, 'backroom-summary-send')).pop();
  check(post && post.method === 'POST' && JSON.stringify(post.body) === '{"due":"2026-12-07"}', `Send posts the count it showed (${JSON.stringify(post && post.body)})`);
  await page.waitForFunction(() => window.__bk.calls.filter(c => c.action === 'backroom-summary').length >= 2, null, { timeout: 5000 });
  await settle(page);
  s = await sumState(page);
  check(s.mailMsg === 'Sent to 2.', `…and says "Sent to 2." (${s.mailMsg})`);
  check(s.sends.length === 1 && /Weekly Backroom Inventory Summary — Wk49/.test(s.sends[0]) && /Sent by hand/.test(s.sends[0]) && /2 sent/.test(s.sends[0]) && /Mon, Dec 7, 2:00 PM/.test(s.sends[0]),
    `the panel is read again: Recent sends has it, sent by hand (${s.sends[0]})`);
  // Straight away again: the subject now says Updated, and the worker's 409 TOO_SOON is read back.
  await page.click('[data-bk-suma="send"]');
  const again = await answer(page, true);
  check(/“Weekly Backroom Inventory Summary — Wk49 \(Updated\)”/.test(again || ''), `a second send for the count says it is an update (${(again || '').slice(0, 140)})`);
  await page.waitForFunction(() => /Not sent/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  check((await sumState(page)).mailMsg === 'Not sent. It was sent less than a minute ago. Wait a minute before sending it again.',
    `409 TOO_SOON within a minute reads the worker's sentence back (${(await sumState(page)).mailMsg})`);
  // A minute and a half later, with one recipient failing: every action waits while it sends, then who failed.
  await page.clock.setFixedTime(new Date('2026-12-07T19:01:30.000Z'));
  await page.evaluate(() => { window.__bk.sumSendFailed = 1; window.__bk.sumSendDelay = 1500; });
  await page.click('[data-bk-suma="send"]'); await answer(page, true);
  await page.waitForTimeout(250);
  s = await sumState(page);
  check(s.send === true && s.preview === true && /Sending/.test(s.text), `while it sends, Send now and Preview are disabled (${JSON.stringify([s.send, s.preview])})`);
  await page.waitForFunction(() => /failed/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  check((await sumState(page)).mailMsg === 'Sent to 1; 1 failed.', `…and "Sent to 1; 1 failed." (${(await sumState(page)).mailMsg})`);
  // Every recipient failing: 502 NOT_SENT, said as not sent — never "Sent to 0".
  await page.clock.setFixedTime(new Date('2026-12-07T19:03:00.000Z'));
  await page.evaluate(() => { window.__bk.sumSendFailed = 2; window.__bk.sumSendDelay = 0; });
  await page.click('[data-bk-suma="send"]'); await answer(page, true);
  await page.waitForFunction(() => /Not sent/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  s = await sumState(page);
  check(s.mailMsg === 'Not sent. None of the 2 emails went out; Resend refused them all.' && !/Sent to 0/.test(s.text),
    `502 NOT_SENT reads "Not sent." and the worker's sentence, never "Sent to 0" (${s.mailMsg})`);
  await page.clock.setFixedTime(new Date('2026-12-07T19:05:00.000Z'));
  // Unsaved ticks are not who it goes to, and the dialog says so.
  await page.click('[data-bk-sumrcp="u4"]');
  await page.click('[data-bk-suma="send"]');
  const draft = await answer(page, false);
  check(/It goes to 2 people/.test(draft || '') && /unsaved/i.test(draft || ''), `with unsaved ticks, it goes to the saved list, and says so (${(draft || '').slice(0, 160)})`);
  // Emptied elsewhere after this page loaded: the worker's 409 NO_RECIPIENTS sentence.
  await page.evaluate(() => { window.__bk.sum.recipients = []; });
  await page.click('[data-bk-suma="send"]'); await answer(page, true);
  await page.waitForFunction(() => /Not sent/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
  check(/Not sent\. Pick at least one person to send it to, and save, first/.test((await sumState(page)).mailMsg || ''), "409 NO_RECIPIENTS reads the worker's sentence back");
  check(!natives.length, `🛑 no native confirm or alert (${natives.join(',')})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  // Nobody saved: Send now is off, and ticking someone without saving does not turn it on.
  ({ ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts: { submitted: true, sumRecipients: [] } }));
  await sumOpen(page);
  s = await sumState(page);
  check(s.send === true && s.picked === '0 picked' && s.status === "Nobody is picked, so it won't send.", `nobody saved: Send now is off and the status says why (${s.status})`);
  await page.click('[data-bk-sumrcp="u1"]');
  s = await sumState(page);
  check(s.send === true && s.save === false, 'ticking someone turns Save on, not Send now (it goes to the saved list)');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('11e. summary: the status line three ways, and Recent sends', async () => {
  const SENT = { id: 7, due: '2026-12-07', kind: 'auto', subject: SUM_SUBJ, recipients: 2, sent: 2, failed: 0 };
  const cases = [
    [{ submitted: true }, 'Not sent yet. Waiting on South Bend, Battle Creek, Indy East and FW2. It goes when everyone has counted, or Tue, Dec 8, 8:00 AM at the latest.', 'not sent: who it waits on, and the fallback'],
    [{ submitted: true, sumSent: { ...SENT, reason: 'all_in', at: '2026-12-07T20:12:00.000Z', finishedAt: '2026-12-07T20:12:04.000Z' } },
      'Sent Mon, Dec 7, 3:12 PM to 2 people — everyone had counted.', 'sent when everyone was in'],
    [{ submitted: true, sumSent: { ...SENT, reason: 'fallback', at: '2026-12-08T13:00:20.000Z', finishedAt: '2026-12-08T13:00:25.000Z' } },
      "Sent Tue, Dec 8, 8:00 AM to 2 people — at the fallback; South Bend, Battle Creek, Indy East and FW2 hadn't counted.", 'sent at the fallback, naming who had not counted'],
    [{ submitted: true, sumRecipients: [] }, "Nobody is picked, so it won't send.", 'nobody picked'],
  ];
  for (const [opts, want, what] of cases) {
    const { ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts });
    await sumOpen(page);
    const st = (await sumState(page)).status;
    check(st === want, `status, ${what}: "${st}"`);
    check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
  const { page, errs } = await open({ who: SUPER, vp: DESK, opts: { submitted: true, sumSends: [
    { id: 9, due: '2026-12-07', kind: 'manual', reason: 'manual', subject: SUM_SUBJ + ' (Updated)', at: '2026-12-07T20:30:00.000Z', finishedAt: '2026-12-07T20:30:03.000Z', recipients: 2, sent: 2, failed: 0 },
    { id: 8, due: '2026-11-30', kind: 'auto', reason: 'fallback', subject: 'Weekly Backroom Inventory Summary — Wk48', at: '2026-12-01T13:00:10.000Z', finishedAt: '2026-12-01T13:00:14.000Z', recipients: 2, sent: 1, failed: 1 },
    { id: 7, due: '2026-11-23', kind: 'auto', reason: 'all_in', subject: 'Weekly Backroom Inventory Summary — Wk47', at: '2026-11-24T02:10:00.000Z', finishedAt: '2026-11-24T02:10:03.000Z', recipients: 2, sent: 2, failed: 0 },
  ] } });
  await sumOpen(page);
  const r = (await sumState(page)).sends;
  check(r.length === 3 && /Wk49 \(Updated\)/.test(r[0]) && /Mon, Dec 7, 3:30 PM/.test(r[0]) && /Sent by hand/.test(r[0]) && /2 sent/.test(r[0]) && !/failed/.test(r[0]),
    `Recent sends, newest first: date, subject, how, counts (${r[0]})`);
  check(/Wk48/.test(r[1]) && /Fallback/.test(r[1]) && /1 sent · 1 failed/.test(r[1]) && /Tue, Dec 1, 8:00 AM/.test(r[1]), `a fallback send with a failure (${r[1]})`);
  check(/Wk47/.test(r[2]) && /Everyone in/.test(r[2]) && /Mon, Nov 23, 9:10 PM/.test(r[2]), `an all-in send (${r[2]})`);
  check(/Everyone in/.test(await text(page, '[data-bk-sumbox] .bk-legend') || '') && /Fallback/.test(await text(page, '[data-bk-sumbox] .bk-legend') || ''), 'the legend says what each "how" means');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('11f. summary: not set up yet, and a failed load', async () => {
  let { ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts: { sumNotMigrated: true } });
  await tab(page, 'setup');
  await page.waitForFunction(() => /migration-100/.test(document.querySelector('[data-bk-sumbox]')?.textContent || ''), null, { timeout: 5000 });
  let s = await sumState(page);
  check(/The weekly summary email isn't set up yet: its database change \(migration-100\) hasn't run\./.test(s.text) && s.controls === 0,
    `NOT_MIGRATED: the panel says so, with no controls (${s.controls} controls)`);
  check(!!(await page.$('#bk-pane-setup [data-bk-loc]')), '…and the rest of Setup works as before');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: SUPER, vp: DESK }));
  await page.evaluate(() => { window.__bk.sumLoadFail = { status: 500, error: 'D1 is having a moment' }; });
  await tab(page, 'setup');
  await page.waitForSelector('[data-bk-sumbox] [data-bk-retry="sum"]', { timeout: 5000 });
  check(/Couldn't load the weekly summary email\. D1 is having a moment/.test((await sumState(page)).text), 'a failed load says so, with Retry');
  await page.click('[data-bk-sumbox] [data-bk-retry="sum"]');
  await page.waitForSelector('[data-bk-sumbox] .bk-sum-st', { timeout: 5000 });
  check((await sumState(page)).people.length === 4, '…and Retry loads it');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

for (const theme of ['light', 'dark', 'oled']) {
  await section(`11g. paint: weekly summary email [${theme} 390]`, async () => {
    const { page, errs } = await open({ who: SUPER, theme, opts: { submitted: true, sumSends: [
      { id: 8, due: '2026-11-30', kind: 'auto', reason: 'fallback', subject: 'Weekly Backroom Inventory Summary — Wk48', at: '2026-12-01T13:00:10.000Z', finishedAt: '2026-12-01T13:00:14.000Z', recipients: 2, sent: 1, failed: 1 }] } });
    await sumOpen(page);
    // Every message on screen: a refused save (bad text) and a failed send (bad text) beside the panel's own.
    await page.click('[data-bk-sumrcp="u4"]');
    await page.evaluate(() => { window.__bk.sumSaveFail = { status: 400, code: 'BAD_RECIPIENT', error: 'Every recipient must be an active person with an email address' };
      window.__bk.sumSendFail = { status: 500, error: 'Resend is having a moment' }; });
    await page.click('[data-bk-suma="save"]');
    await page.waitForFunction(() => /Not saved/.test(document.querySelector('[data-bk-summsg="set"]')?.textContent || ''), null, { timeout: 5000 });
    await page.click('[data-bk-suma="send"]'); await answer(page, true);
    await page.waitForFunction(() => /Not sent/.test(document.querySelector('[data-bk-summsg="mail"]')?.textContent || ''), null, { timeout: 5000 });
    await settle(page);
    await contrast(page, `[${theme} 390] Setup › Weekly summary`, '[data-bk-sumbox]');
    await noSideways(page, `[${theme}] Setup › Weekly summary`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-setup-summary.png`), fullPage: true });
    // 🛑 trap 4: the unchecked box is UA-drawn and follows color-scheme, so it must be the theme's.
    const cs = await page.evaluate(() => getComputedStyle(document.querySelector('[data-bk-sumrcp="u2"]')).colorScheme);
    check(cs === (theme === 'light' ? 'light' : 'dark'), `[${theme}] the checkboxes take the theme's color-scheme (${cs})`);
    await page.focus('[data-bk-sumrcp="u1"]'); await page.keyboard.press('Tab');
    const fv = await page.evaluate(() => { const a = document.activeElement; return { id: a && a.dataset.bkSumrcp, fv: !!a && a.matches(':focus-visible'), ol: a ? getComputedStyle(a).outlineStyle : '' }; });
    check(fv.id === 'u2' && fv.fv && fv.ol === 'solid', `[${theme}] Tab moves down the checklist with a visible focus ring (${JSON.stringify(fv)})`);
    const type = await page.evaluate(() => [...document.querySelectorAll('[data-bk-sumbox] *')]
      .filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()))
      .map(n => ({ t: n.textContent.trim().slice(0, 24), fs: parseFloat(getComputedStyle(n).fontSize), fw: Number(getComputedStyle(n).fontWeight) }))
      .filter(x => x.fs < 11 || x.fw > 600));
    check(!type.length, `[${theme}] the panel's text is ≥ 11px and ≤ 600 weight (${JSON.stringify(type.slice(0, 3))})`);
    await page.click('[data-bk-suma="preview"]'); await page.waitForSelector('#bk-pv:not([hidden]) iframe'); await settle(page);
    await contrast(page, `[${theme} 390] the Preview dialog`, '#bk-pv', 3);
    await noSideways(page, `[${theme}] the Preview dialog`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-summary-preview.png`) });
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

// ── 12. Admin › Page reminders (Phase 3): admins and superusers ──────────
// Opened the way a person does: the phone's tool list, or the desktop sidebar's Bargain Lane group.
async function prOpen(page) {
  await page.evaluate(() => window.navigateToPage('admin-settings'));
  await page.waitForFunction(() => !document.getElementById('page-admin-settings').classList.contains('hidden'), null, { timeout: 5000 });
  await settle(page);
  const rail = page.locator('#ad-rail .ad-item[data-tool="page-reminders"]:visible');
  if (await rail.count()) await rail.first().click();
  else {
    const item = page.locator('#ad-side .nav-item[data-ad-tool="page-reminders"]');
    if (!(await item.isVisible())) await page.click('#ad-side [data-ad-group="bl"]');
    await item.click();
  }
  try { await page.waitForSelector('#rmd-body [data-rmd="save"], #rmd-body [data-rmd="retry"]', { timeout: 5000 }); }
  catch (e) {
    const dbg = await page.evaluate(() => ({ body: (document.getElementById('rmd-body') || {}).innerHTML, tool: [...document.querySelectorAll('.ad-tool')].filter(t => !t.hidden).map(t => t.dataset.tool),
      calls: window.__bk.calls.filter(c => /remind/.test(c.action)).map(c => c.action), shown: typeof prLoad }));
    console.log('DEBUG prOpen', JSON.stringify(dbg).slice(0, 600));
    throw e;
  }
  await settle(page);
}
const prState = page => page.evaluate(() => {
  const q = s => document.querySelector('#rmd-body ' + s), t = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : null);
  const pressed = s => { const b = q(s + ' [aria-pressed="true"]'); return b ? b.dataset.v : null; };
  return {
    on: pressed('[data-rmd-seg="enabled"]'), onDisabled: q('[data-rmd-seg="enabled"] [data-v="on"]') ? q('[data-rmd-seg="enabled"] [data-v="on"]').disabled : null,
    times: [...document.querySelectorAll('#rmd-times [data-rmd-time]')].map(r => [r.querySelector('[data-rmd-day]').value, r.querySelector('[data-rmd-day]').selectedOptions[0].textContent, r.querySelector('[data-rmd-at]').value]),
    lateOn: q('#rmd-late-on') ? q('#rmd-late-on').checked : null, lateAt: q('#rmd-late-at') ? q('#rmd-late-at').value : null, lateDisabled: q('#rmd-late-at') ? q('#rmd-late-at').disabled : null,
    email: pressed('[data-rmd-seg="emailMode"]'),
    people: [...document.querySelectorAll('#rmd-fw2 [data-rmd-person]')].map(b => b.textContent), fw2: [...document.querySelectorAll('#rmd-fw2 [aria-pressed="true"]')].map(b => b.dataset.rmdPerson),
    weeks: [...document.querySelectorAll('#rmd-skips [data-rmd-skip]')].map(b => b.textContent), skips: [...document.querySelectorAll('#rmd-skips [aria-pressed="true"]')].map(b => b.dataset.rmdSkip),
    save: q('[data-rmd="save"]') ? q('[data-rmd="save"]').disabled : null, add: q('[data-rmd="add"]') ? q('[data-rmd="add"]').hidden : null,
    msg: t(q('#rmd-msg')), msgColor: q('#rmd-msg') ? q('#rmd-msg').style.color : null, status: t(q('#rmd-status')), warn: t(q('.ad-warnbox')),
    pill: t(document.getElementById('rmd-state')), sends: [...document.querySelectorAll('#rmd-sends tbody tr')].map(t),
  };
});
const prCalls = (page, a) => page.evaluate(a => window.__bk.calls.filter(c => c.action === a), a);
async function prNoSideways(page, label) {
  const o = await page.evaluate(() => {
    const se = document.scrollingElement, ms = document.getElementById('main-scroll');
    const wide = [...document.querySelectorAll('#page-admin-settings *')].filter(n => {
      if (n.closest('.ad-tbl-wrap,[hidden],.hidden')) return false;   // the table scrolls sideways on its own
      const r = n.getBoundingClientRect(); return r.width && r.right > innerWidth + 1;
    }).slice(0, 3).map(n => n.className || n.tagName);
    return { doc: se.scrollWidth - se.clientWidth, ms: ms ? ms.scrollWidth - ms.clientWidth : 0, wide };
  });
  check(o.doc <= 1 && o.ms <= 1 && !o.wide.length, `${label}: no sideways scroll at 390px (${JSON.stringify(o)})`);
}

await section('12a. page reminders: who sees it — superuser and admin, in the Bargain Lane group', async () => {
  let { ctx, page, errs } = await open({ who: SUPER, vp: DESK });
  await page.evaluate(() => window.navigateToPage('admin-settings')); await settle(page);
  const suBl = await page.evaluate(() => [...document.querySelectorAll('#ad-side [data-ad-sub="bl"] [data-ad-tool]')].map(n => n.dataset.adTool));
  check(suBl[0] === 'page-reminders' && suBl.length > 3, `a superuser's Bargain Lane group starts with Page reminders (${suBl.slice(0, 3)})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: ADMIN, vp: DESK }));
  await page.evaluate(() => window.navigateToPage('admin-settings')); await settle(page);
  const side = await page.evaluate(() => ({ groups: [...document.querySelectorAll('#ad-side [data-ad-group]')].map(n => n.dataset.adGroup),
    bl: [...document.querySelectorAll('#ad-side [data-ad-sub="bl"] [data-ad-tool]')].map(n => n.dataset.adTool),
    sub: document.querySelector('#page-admin-settings h1 + p').textContent }));
  // MOS pallets joined Page reminders in an admin's Bargain Lane on 2026-12-09 (migration-109); Truck emails on 2026-12-10.
  check(JSON.stringify(side.groups) === '["people","bl"]' && JSON.stringify(side.bl) === '["page-reminders","mos-pallets","truck-emails"]',
    `an admin sees People and Bargain Lane, and in Bargain Lane only Page reminders, MOS pallets and Truck emails (${JSON.stringify(side)})`);
  check(side.sub === 'People, page reminders, MOS pallets and truck emails in the businesses you administer', `…and the subtitle says so (${side.sub})`);
  await prOpen(page);
  check((await prCalls(page, 'backroom-reminders')).length === 1, 'opening it reads the settings once');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: ADMIN }));
  await page.evaluate(() => window.navigateToPage('admin-settings')); await settle(page);
  const rail = await page.evaluate(() => [...document.querySelectorAll('#ad-rail .ad-group:not([hidden]):not(.ad-off)')].map(g => [g.dataset.group,
    [...g.querySelectorAll('.ad-item:not(.ad-off):not([hidden])')].map(b => b.dataset.tool)]));
  check(JSON.stringify(rail) === '[["people",["users","associates"]],["bl",["page-reminders","mos-pallets","truck-emails"]]]', `an admin's phone list: the same (${JSON.stringify(rail)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('12b. page reminders: the defaults, drawn (superuser, phone)', async () => {
  const { page, errs } = await open({ who: SUPER });
  await prOpen(page);
  const s = await prState(page);
  check(s.on === 'off' && s.pill === 'Off · nothing sends' && s.save === true, `off, said in the bar, Save off until something changes (${JSON.stringify([s.on, s.pill, s.save])})`);
  check(JSON.stringify(s.times) === '[["0","Monday (due)","10:00"],["0","Monday (due)","18:00"]]', `Monday 10:00 AM and 6:00 PM (${JSON.stringify(s.times)})`);
  check(s.lateOn === true && s.lateAt === '10:00' && s.email === 'nopush', 'every day while overdue at 10:00, email only without push');
  check(JSON.stringify(s.people) === '["Avery Q","ops@example.com","Morgan <b>R</b>"]' && !(await page.$('#rmd-fw2 b')), 'FW2 can go to the admins and superusers, a name with markup shown as text');
  check(s.weeks.length === 8 && s.weeks[0] === 'Mon, Dec 7' && s.weeks[7] === 'Mon, Jan 25', `eight weeks can be skipped, from Mon, Dec 7 (${s.weeks[0]}…${s.weeks[7]})`);
  check(s.status === 'Not in yet for the count due Mon, Dec 7: Coliseum, South Bend, Dupont, Battle Creek, Indy East, FW2.', `who is not in yet (${s.status})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('12c. page reminders: edit, Save posts exactly the form, the second render (superuser, phone)', async () => {
  const { page, errs } = await open({ who: SUPER });
  const natives = [];
  page.on('dialog', d => { natives.push(d.type()); d.dismiss().catch(() => {}); });
  await prOpen(page);
  await page.click('#rmd-body [data-rmd-seg="enabled"] [data-v="on"]');
  check((await prState(page)).save === false, 'switching it on turns Save on');
  await page.click('#rmd-body [data-rmd-seg="enabled"] [data-v="off"]');
  check((await prState(page)).save === true, '…and back to what is saved turns it off again');
  await page.click('#rmd-body [data-rmd-seg="enabled"] [data-v="on"]');
  await page.fill('#rmd-times [data-rmd-time="0"] [data-rmd-at]', '09:30');
  await page.click('#rmd-body [data-rmd="add"]');
  let s = await prState(page);
  const focus = await page.evaluate(() => document.activeElement && document.activeElement.matches('#rmd-times [data-rmd-time="2"] [data-rmd-at]'));
  check(s.times.length === 3 && s.times[0][2] === '09:30' && s.times[2][2] === '12:00' && s.on === 'on' && focus, `Add a time keeps the other edits and focuses the new one (${JSON.stringify(s.times)})`);
  await page.selectOption('#rmd-times [data-rmd-time="2"] [data-rmd-day]', '-1');
  await page.click('#rmd-body [data-rmd="add"]');
  check((await prState(page)).add === true, 'four times: Add a time goes away');
  await page.click('#rmd-times [data-rmd-time="3"] [data-rmd="remove"]');
  s = await prState(page);
  check(s.times.length === 3 && s.add === false && s.times[2][1] === 'Sunday (opens)', `Remove takes one out and brings Add back (${JSON.stringify(s.times)})`);
  await page.click('#rmd-late-on');
  check((await prState(page)).lateDisabled === true, 'no overdue reminders: its time is off');
  await page.click('#rmd-body [data-rmd-seg="emailMode"] [data-v="all"]');
  await page.click('#rmd-fw2 [data-rmd-person="u2"]');
  await page.click('#rmd-skips [data-rmd-skip="2026-12-21"]');
  await page.click('#rmd-body [data-rmd="save"]');
  await page.waitForFunction(() => /Saved/.test(document.getElementById('rmd-msg')?.textContent || ''), null, { timeout: 5000 });
  const sent = (await prCalls(page, 'backroom-reminders-save')).pop();
  check(sent && JSON.stringify(sent.body) === JSON.stringify({ enabled: true, times: [{ day: 0, time: '09:30' }, { day: 0, time: '18:00' }, { day: -1, time: '12:00' }],
    overdueTime: null, emailMode: 'all', skips: ['2026-12-21'], fw2Recipients: ['u2'] }), `the POST is exactly the form (${JSON.stringify(sent && sent.body)})`);
  s = await prState(page);
  check(s.save === true && s.pill === 'On' && s.msg === 'Saved. Reminders are on.' && JSON.stringify(s.times.map(x => x[2])) === '["12:00","09:30","18:00"]',
    `saved: Save off, the bar says On, the times in order (${JSON.stringify([s.save, s.pill, s.msg, s.times])})`);
  // Second render: away and back reads what the worker holds.
  await page.evaluate(() => window.navigateToPage('backroom')); await settle(page);
  await prOpen(page);
  s = await prState(page);
  check(s.on === 'on' && s.email === 'all' && JSON.stringify(s.fw2) === '["u2"]' && JSON.stringify(s.skips) === '["2026-12-21"]' && s.lateOn === false && s.save === true,
    `away and back: the saved settings, Save off (${JSON.stringify([s.on, s.email, s.fw2, s.skips, s.lateOn])})`);
  check(!natives.length, `no native dialog (${natives})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('12d. page reminders: a refused save keeps the edits; not set up; a failed load; the test push', async () => {
  let { ctx, page, errs } = await open({ who: SUPER, vp: DESK });
  await prOpen(page);
  await page.click('#rmd-body [data-rmd-seg="enabled"] [data-v="on"]');
  await page.evaluate(() => { window.__bk.remSaveFail = { status: 400, code: 'BAD_BODY', error: 'each reminder must fall between the count opening and its deadline' }; });
  await page.click('#rmd-body [data-rmd="save"]');
  await page.waitForFunction(() => /Not saved/.test(document.getElementById('rmd-msg')?.textContent || ''), null, { timeout: 5000 });
  let s = await prState(page);
  check(s.msg === 'Not saved: each reminder must fall between the count opening and its deadline' && s.on === 'on' && s.save === false && s.pill === 'Off · nothing sends',
    `a refusal is said, the edit stays, Save stays on (${JSON.stringify([s.msg, s.on, s.save])})`);
  await page.click('#rmd-body [data-rmd="test"]');
  await page.waitForFunction(() => /^Sent to/.test(document.getElementById('rmd-msg')?.textContent || ''), null, { timeout: 5000 });
  check((await prState(page)).msg === 'Sent to your device. It should arrive in a few seconds.', 'the test push says where it went');
  await page.evaluate(() => { window.__bk.remNoDevice = true; });
  await page.click('#rmd-body [data-rmd="test"]');
  await page.waitForFunction(() => /no device/.test(document.getElementById('rmd-msg')?.textContent || ''), null, { timeout: 5000 });
  check(/Turn them on in Settings › Notifications first/.test((await prState(page)).msg), 'no device: it says how to get one');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: SUPER, vp: DESK, opts: { remNotMigrated: true } }));
  await prOpen(page);
  s = await prState(page);
  check(/Not set up yet\. Reminders need migration-101/.test(s.warn || '') && s.onDisabled === true, `not set up: it says so, and On can't be picked (${s.warn})`);
  await page.fill('#rmd-times [data-rmd-time="0"] [data-rmd-at]', '11:00');
  check((await prState(page)).save === false, '…the times can still be set and saved');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: SUPER, vp: DESK }));
  await page.evaluate(() => { window.__bk.remLoadFail = { status: 500, error: 'D1 is having a moment' }; });
  await prOpen(page);
  check(/Couldn't load reminders\. D1 is having a moment/.test((await prState(page)).warn || ''), 'a failed load says so, with Try again');
  await page.click('#rmd-body [data-rmd="retry"]');
  await page.waitForSelector('#rmd-body [data-rmd="save"]', { timeout: 5000 });
  check((await prState(page)).people.length === 3, '…and Try again loads it');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

const REM_SENDS = [
  { store: 'BL14', label: 'Battle Creek', due: '2026-12-07', kind: 'late1@10:00', at: '2026-12-08T15:00:02.000Z', recipients: 1, push: 1, email: 0, failed: 0 },
  { store: 'BL16', label: 'Indy East', due: '2026-12-07', kind: 'd0@18:00', at: '2026-12-07T23:00:02.000Z', recipients: 1, push: 0, email: 1, failed: 1 },
  { store: 'FW2', label: 'FW2', due: '2026-12-07', kind: 'd-1@09:00', at: '2026-12-06T14:00:01.000Z', recipients: 2, push: 2, email: 0, failed: 0 },
];
await section('12e. page reminders: Recent reminders', async () => {
  const { page, errs } = await open({ who: SUPER, vp: DESK, opts: { remSends: REM_SENDS } });
  await prOpen(page);
  const r = (await prState(page)).sends;
  check(r.length === 3 && /Dec 8, 10:00 AM/.test(r[0]) && /Battle Creek/.test(r[0]) && /Tue 10:00 AM · overdue/.test(r[0]), `an overdue reminder (${r[0]})`);
  check(/Indy East/.test(r[1]) && /Mon 6:00 PM/.test(r[1]) && /1 failed/.test(r[1]), `a due-day one with a failure (${r[1]})`);
  check(/FW2/.test(r[2]) && /Sun 9:00 AM/.test(r[2]), `the opening-day one (${r[2]})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

for (const theme of ['light', 'dark', 'oled']) {
  await section(`12f. paint: Page reminders [${theme} 390]`, async () => {
    const { page, errs } = await open({ who: ADMIN, theme, opts: { remSends: REM_SENDS, rem: { enabled: true, times: [{ day: -1, time: '09:00' }, { day: 0, time: '18:00' }],
      overdueTime: '10:00', emailMode: 'nopush', skips: ['2026-12-21'], fw2Recipients: ['u1'] } } });
    await prOpen(page);
    await page.evaluate(() => { window.__bk.remSaveFail = { status: 400, code: 'BAD_BODY', error: 'that is refused' }; });
    await page.click('#rmd-body [data-rmd-seg="emailMode"] [data-v="all"]');
    await page.click('#rmd-body [data-rmd="save"]');
    await page.waitForFunction(() => /Not saved/.test(document.getElementById('rmd-msg')?.textContent || ''), null, { timeout: 5000 });
    await settle(page);
    await contrast(page, `[${theme} 390] Admin › Page reminders`, '#page-admin-settings .ad-tool[data-tool="page-reminders"]');
    await prNoSideways(page, `[${theme}] Admin › Page reminders`);
    if (process.env.BK_SHOTS) await page.screenshot({ path: path.join(process.env.BK_SHOTS, `${theme}-390-page-reminders.png`), fullPage: true });
    const cs = await page.evaluate(() => getComputedStyle(document.getElementById('rmd-late-on')).colorScheme);
    // Light is the UA default ("normal"); dark must be dark, or the unchecked box is drawn light (§4.8 trap 4).
    check(theme === 'light' ? ['normal', 'light'].includes(cs) : cs === 'dark', `[${theme}] the checkbox takes the theme's color-scheme (${cs})`);
    const small = await page.evaluate(() => [...document.querySelectorAll('#rmd-panel *, #rmd-sends-panel *')]
      .filter(n => [...n.childNodes].some(c => c.nodeType === 3 && c.textContent.trim()) && n.getBoundingClientRect().width)
      .map(n => ({ t: n.textContent.trim().slice(0, 24), fs: parseFloat(getComputedStyle(n).fontSize) })).filter(x => x.fs < 11));
    check(!small.length, `[${theme}] its text is ≥ 11px (${JSON.stringify(small.slice(0, 3))})`);
    const tap = await page.evaluate(() => [...document.querySelectorAll('#rmd-body button:not([hidden]), #rmd-body select, #rmd-body input')]
      .filter(n => n.getBoundingClientRect().width)
      // A checkbox is tapped through its label, so the label is the target.
      .map(n => { const tgt = n.type === 'checkbox' && n.closest('label') ? n.closest('label') : n;
        return { t: (n.textContent || n.id || n.type).trim().slice(0, 18), h: Math.round(tgt.getBoundingClientRect().height) }; }).filter(x => x.h < 30));
    check(!tap.length, `[${theme}] every control is at least 30px tall (${JSON.stringify(tap.slice(0, 3))})`);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
  });
}

await section('12g. Settings › Notifications: the Backroom count switch', async () => {
  const notif = async (page) => {
    await page.evaluate(() => window.navigateToPage('settings')); await settle(page);
    await page.evaluate(() => window.toggleNotifSettings());
    await page.waitForFunction(() => window.__bk.calls.some(c => c.action === 'push-subscription-status'), null, { timeout: 5000 });
    await settle(page);
    return page.evaluate(() => { const r = document.getElementById('notif-backroom-alerts-row'), t = document.getElementById('notif-backroom-alerts-toggle');
      return { shown: !!r && !r.classList.contains('hidden') && !!r.getBoundingClientRect().height, on: !!t && t.checked }; });
  };
  let { ctx, page, errs } = await open({ who: MANAGER, vp: DESK });
  let n = await notif(page);
  check(n.shown && n.on, `a manager sees "Backroom count", on (${JSON.stringify(n)})`);
  await page.click('#notif-backroom-alerts-toggle');
  await page.waitForFunction(() => window.__bk.prefsPosts.length > 0, null, { timeout: 5000 });
  let posted = await page.evaluate(() => window.__bk.prefsPosts.pop());
  check(posted.backroom_alerts === false, `switching it off posts backroom_alerts: false (${JSON.stringify(posted)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: MANAGER, vp: DESK, opts: { remNotMigrated: true } }));
  n = await notif(page);
  check(!n.shown, 'before migration-101 the switch is not shown');
  await page.evaluate(() => { const d = document.getElementById('notif-daily-summary-toggle'); d.click(); });
  await page.waitForFunction(() => window.__bk.prefsPosts.length > 0, null, { timeout: 5000 });
  posted = await page.evaluate(() => window.__bk.prefsPosts.pop());
  check(!('backroom_alerts' in posted), `…and another switch never posts it (${JSON.stringify(posted)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: EXEC, vp: DESK }));
  n = await notif(page);
  check(!n.shown, 'an executive gets no Backroom reminder, so no switch');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
});

await section('12h. Settings › Notifications without push: the email and reminder switches still show and save', async () => {
  const notif = async (page) => {
    await page.evaluate(() => window.navigateToPage('settings')); await settle(page);
    await page.evaluate(() => window.toggleNotifSettings());
    await page.waitForFunction(() => window.__bk.calls.some(c => c.action === 'push-subscription-status'), null, { timeout: 5000 }).catch(() => {});
    await settle(page);
    return page.evaluate(() => {
      const vis = id => { const n = document.getElementById(id); return !!n && !n.closest('.hidden') && !!n.getBoundingClientRect().height; };
      return { unsup: vis('notif-unsupported-banner'), ios: vis('notif-ios-banner'), enable: vis('notif-device-count'),
        daily: vis('notif-daily-summary-toggle'), dailyOn: document.getElementById('notif-daily-summary-toggle').checked,
        backroom: vis('notif-backroom-alerts-row'), supply: vis('notif-supply-toggle'), note: vis('notif-prefs-note'),
        asked: window.__bk.calls.filter(c => c.action === 'push-subscription-status').length };
    });
  };
  for (const [opts, label, banner] of [[{ noPush: true }, 'a browser without push', 'unsup'], [{ iosSafari: true }, 'iPhone Safari, not installed', 'ios']]) {
    const { ctx, page, errs } = await open({ who: MANAGER, vp: DESK, opts });
    const n = await notif(page);
    check(n[banner] && !n.enable, `${label}: its banner shows and the device's push row does not (${JSON.stringify(n)})`);
    check(n.daily && n.dailyOn && n.backroom && n.supply && n.asked >= 1,
      `${label}: the daily summary email, Backroom count and the other switches still show, read from the account (${JSON.stringify(n)})`);
    check(n.note, `${label}: a note says these are account settings`);
    await page.click('#notif-daily-summary-toggle');
    await page.waitForFunction(() => window.__bk.prefsPosts.length > 0, null, { timeout: 5000 }).catch(() => {});
    const posted = await page.evaluate(() => window.__bk.prefsPosts.pop());
    check(posted && posted.daily_summary === false && posted.backroom_alerts === true, `${label}: switching the daily email off saves (${JSON.stringify(posted)})`);
    check(!errs.length, `${label}: no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
  const { ctx, page, errs } = await open({ who: MANAGER, vp: DESK });
  const n = await notif(page);
  check(!n.unsup && !n.ios && n.enable && n.daily && n.backroom && !n.note, `a browser with push: as before, no banner, no note (${JSON.stringify(n)})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

// ── 13. Half pallets and the Live Sales location (2026-12-08) ────────────
const LIVE_BIZ = [{ id: 'live', name: 'Live Sales' }];
// The Live Sales team: a Live grant and no Bargain Lane one. The legacy store list still says BL1, which must not
// put Coliseum in their Store box (the worker refuses it to them).
const LIVER = { authenticated: true, email: 'riley@example.com', name: 'Riley L', role: 'manager', stores: ['BL1'], pages: {}, businesses: LIVE_BIZ };

await section('13a. half pallets on the count form (manager, phone)', async () => {
  const { ctx, page, errs } = await open({ who: MANAGER });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  const half = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-half]`);
  const plus = id => page.click(`#bk-pane-count [data-bk-row="${id}"] [data-bk-step="1"]`);
  const val = id => page.inputValue(`#bk-pane-count [data-bk-in="${id}"]`);
  const pressed = id => page.getAttribute(`#bk-pane-count [data-bk-row="${id}"] [data-bk-half]`, 'aria-pressed');
  const tot = () => text(page, '[data-bk-tot]');
  check(await page.getAttribute('#bk-pane-count [data-bk-row="1"] [data-bk-half]', 'aria-label') === 'Half a pallet of Food & Beverage'
    && await pressed('1') === 'false', 'every row has a ½ button, named for its category, not pressed');
  await half(1);
  check(await val('1') === '½' && await tot() === '½' && await pressed('1') === 'true', `½ on a blank row is half a pallet (${await val('1')}, total ${await tot()})`);
  check(await page.evaluate(() => document.querySelector('[data-bk-row="1"] .bk-stp').className) === 'bk-stp set', 'and counts as entered');
  await plus(1);
  check(await val('1') === '1½' && await tot() === '1½', `+ keeps the half: 1½ (${await val('1')})`);
  await half(1);
  check(await val('1') === '1' && await pressed('1') === 'false', `½ again takes it off: 1 (${await val('1')})`);
  await half(1);
  const box = id => page.locator(`#bk-pane-count [data-bk-in="${id}"]`);
  await page.fill('#bk-pane-count [data-bk-in="2"]', '3.5');
  check(await val('2') === '3.5' && await pressed('2') === 'true' && await tot() === '5', `typed 3.5 stays as typed while in the box, and counts at once (${await val('2')}, total ${await tot()})`);
  await box('2').blur();
  check(await val('2') === '3½', `leaving the box writes it 3½ (${await val('2')})`);
  await box('3').click();
  await page.keyboard.type('2 1/2');
  check(await val('3') === '2 1/2' && await tot() === '7½', `"2 1/2" typed a key at a time is kept, and counts as 2½ (${await val('3')}, total ${await tot()})`);
  await box('3').blur();
  check(await val('3') === '2½', `…written 2½ on leaving (${await val('3')})`);
  await page.fill('#bk-pane-count [data-bk-in="4"]', '4.3');
  await box('4').blur();
  check(await val('4') === '4', `any other fraction is dropped: 4.3 → 4 (${await val('4')})`);
  await page.fill('#bk-pane-count [data-bk-in="11"]', '999.5');
  await box('11').blur();
  check(await val('11') === '999', `999.5 is kept as 999, and the box says so (${await val('11')})`);
  await page.fill('#bk-pane-count [data-bk-in="11"]', '');
  await box('11').blur();
  check(await tot() === '11½', `the total adds the halves: 1½ + 3½ + 2½ + 4 = 11½ (${await tot()})`);
  const g = await page.evaluate(() => document.querySelector('[data-bk-grp="1,2,3"] [data-bk-gsub]').textContent);
  check(g === '7½', `the group subtotal too (${g})`);
  const meta = await page.evaluate(() => document.querySelector('[data-bk-row="2"] [data-bk-meta]').textContent);
  check(/^Last \d+ · ([+−]\d*½|[+−]\d+|0)$/.test(meta) && /½/.test(meta), `the change on a phone row prints its half (${meta})`);
  await noSideways(page, '13a phone with the ½ button');
  // Draft: the halves survive a reload.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof window.navigateToPage === 'function' && window.__bk.calls.some(c => c.action === 'auth-me'), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.navigateToPage('backroom'));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await val('1') === '1½' && await val('2') === '3½' && await tot() === '11½', 'after a reload the halves are back');
  await page.click('[data-bk-act="submit"]');
  const sheet = await answer(page, true);
  check(/^11½ pallets for Monday, Dec 7/.test(sheet || '') || /11½ pallets for Monday, Dec 7/.test(sheet || ''), `the Submit sheet says 11½ pallets (${(sheet || '').slice(0, 80)})`);
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  const sent = (await calls(page, 'backroom-submit')).pop();
  check(sent && sent.body.counts['1'] === 1.5 && sent.body.counts['2'] === 3.5 && sent.body.counts['3'] === 2.5 && sent.body.counts['4'] === 4,
    `sent as numbers with halves (${JSON.stringify(sent && sent.body.counts)})`);
  check(await val('1') === '1½' && await tot() === '11½', 'read back, the halves are still halves');
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  const log = await page.evaluate(() => ({ c: document.querySelector('#bk-pane-log tbody tr.kid td:nth-child(2)')?.textContent,
    t: document.querySelector('#bk-pane-log tfoot td:nth-child(2)')?.textContent, tile: document.querySelector('#bk-pane-log .bk-tv')?.textContent }));
  check(log.c === '1½' && log.t === '11½' && log.tile === '11½', `the Log prints halves: a cell, the total, the tile (${JSON.stringify(log)})`);
  const dot5 = await page.evaluate(() => { const t = document.getElementById('page-backroom').innerText, m = t.match(/.{0,40}\d\.5.{0,20}/); return m && m[0]; });
  check(!dot5, `no "2.5" anywhere on the page (${dot5})`);
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

await section('13b. the ½ button: contrast pressed and not, three themes', async () => {
  for (const theme of ['light', 'dark', 'oled']) {
    const { ctx, page, errs } = await open({ who: MANAGER, theme, vp: DESK });
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    await page.click('#bk-pane-count [data-bk-row="1"] [data-bk-half]');
    await settle(page);
    await contrast(page, `[${theme}] count form with a pressed ½`, '#bk-pane-count .bk-cnt');
    const c = await page.evaluate(() => { const bt = document.querySelector('[data-bk-row="1"] [data-bk-half]'), cs = getComputedStyle(bt);
      return { bg: cs.backgroundColor, fg: cs.color, pressed: bt.getAttribute('aria-pressed') }; });
    check(c.pressed === 'true' && c.bg !== 'rgba(0, 0, 0, 0)', `[${theme}] a pressed ½ is filled (${JSON.stringify(c)})`);
    check(!errs.length, `[${theme}] no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

await section('13c. Live Sales: the team, admins, and the sidebar', async () => {
  // The Live Sales team, inside the Live Sales business: Live Sales alone, counted like a store.
  let { ctx, page, errs } = await open({ who: LIVER, opts: { biz: 'live' } });
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await page.isVisible('#bk-store-one') && await text(page, '#bk-store-one') === 'Live Sales' && !(await page.isVisible('#bk-store')),
    `🛑 the team's only location is Live Sales: no Coliseum from their old store list (${await text(page, '#bk-store-one')})`);
  check(JSON.stringify(await visibleTabs(page)) === '["count","log"]', 'This week and Log, like a store manager');
  check(/Backroom count · Live Sales/.test(await text(page, '#bk-pane-count .bk-ttl')) && await page.isVisible('[data-bk-act="submit"]'),
    'its own count form, with Submit');
  check((await calls(page, 'backroom-count')).every(c => c.url.includes('store=LIVE')), 'every count it asks for is store=LIVE');
  check(await page.evaluate(() => !document.getElementById('nav-live-backroom').classList.contains('hidden')
    && document.getElementById('nav-live-backroom').dataset.menuSection === 'Live Sales'), 'Backroom Inventory is in the Live Sales sidebar (and its phone Menu section)');
  check(await page.evaluate(() => document.getElementById('nav-backroom').classList.contains('hidden')
    || !!document.getElementById('nav-backroom').closest('.hidden')), "Bargain Lane's own item is not shown inside Live Sales");
  await page.click('#bk-pane-count [data-bk-row="9"] [data-bk-half]');
  await page.click('#bk-pane-count [data-bk-row="6"] [data-bk-step="1"]');
  await page.click('[data-bk-act="submit"]');
  await answer(page, true);
  await page.waitForFunction(() => /Submitted by/.test(document.querySelector('#bk-pane-count .bk-strip')?.textContent || ''), null, { timeout: 5000 });
  const sent = (await calls(page, 'backroom-submit')).pop();
  check(sent && sent.body.store === 'LIVE' && sent.body.counts['9'] === 0.5 && sent.body.counts['6'] === 1, `submitted for LIVE, with its half (${JSON.stringify(sent && sent.body)})`);
  await tab(page, 'log'); await page.waitForSelector('#bk-pane-log table');
  check(/Week by week · Live Sales/.test(await text(page, '#bk-pane-log .bk-ttl')), "its Log is Live Sales'");
  await noSideways(page, '13c Live Sales phone');
  // Its managers are reminded about Live Sales' count, so Settings › Notifications offers the switch.
  await page.evaluate(() => window.navigateToPage('settings')); await settle(page);
  await page.evaluate(() => window.toggleNotifSettings());
  await page.waitForFunction(() => window.__bk.calls.some(c => c.action === 'push-subscription-status'), null, { timeout: 5000 });
  await settle(page);
  check(await page.evaluate(() => { const r = document.getElementById('notif-backroom-alerts-row'); return !!r && !r.classList.contains('hidden'); }),
    'a Live Sales manager has the "Backroom count" switch in Settings › Notifications');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();

  // 🛑 An admin or executive invited into Live Sales alone: Live Sales only, never every store, FW2, All stores or
  // Setup (the worker refuses them all). The executive reads it.
  for (const [w, label] of [[{ ...LIVER, role: 'admin', stores: null }, 'admin'], [{ ...LIVER, role: 'executive', stores: ['BL1', 'BL2', 'BL4', 'BL14', 'BL16'] }, 'executive']]) {
    ({ ctx, page, errs } = await open({ who: w, opts: { biz: 'live' } }));
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    const tabs = await visibleTabs(page);
    check(JSON.stringify(tabs) === '["count","log"]' && await text(page, '#bk-store-one') === 'Live Sales',
      `a Live-only ${label}: Live Sales alone, This week and Log (${JSON.stringify(tabs)} · ${await text(page, '#bk-store-one')})`);
    const ro = await page.evaluate(() => !document.querySelector('[data-bk-act="submit"]'));
    check(label === 'executive' ? ro : !ro, `…${label === 'executive' ? 'read only' : 'with Submit'}`);
    check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }

  // A Bargain Lane manager: no Live Sales anywhere.
  ({ ctx, page, errs } = await open({ who: { ...MANAGER, stores: ['BL1', 'BL4'] } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(!(await storeBox(page)).some(o => o.startsWith('LIVE')), 'a store manager never sees Live Sales');
  check(await page.evaluate(() => document.getElementById('nav-live-backroom').classList.contains('hidden')), 'nor its sidebar item');
  await ctx.close();

  // Someone in both: their store, then Live Sales; and opened from Live Sales, it opens on Live Sales.
  const BOTH = { ...MANAGER, stores: ['BL4'], businesses: BL.concat(LIVE_BIZ) };
  ({ ctx, page, errs } = await open({ who: BOTH }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify(await storeBox(page)) === JSON.stringify(['BL4:Dupont', 'LIVE:Live Sales']) && await page.inputValue('#bk-store') === 'BL4',
    `in both businesses: Dupont, then Live Sales; Bargain Lane opens on Dupont (${JSON.stringify(await storeBox(page))})`);
  await ctx.close();
  ({ ctx, page, errs } = await open({ who: BOTH, opts: { biz: 'live' } }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(await page.inputValue('#bk-store') === 'LIVE' && /Live Sales/.test(await text(page, '#bk-pane-count .bk-ttl')), 'from inside Live Sales it opens on Live Sales');
  await ctx.close();

  // An admin: the stores, FW2, then Live Sales; All stores lists it, "Not started" before Dec 14.
  ({ ctx, page, errs } = await open({ who: ADMIN, vp: DESK }));
  await page.waitForSelector('#bk-pane-count .bk-cnt');
  check(JSON.stringify((await storeBox(page)).slice(-2)) === JSON.stringify(['FW2:FW2', 'LIVE:Live Sales']), `an admin's Store box ends FW2, Live Sales (${JSON.stringify(await storeBox(page))})`);
  await tab(page, 'all'); await page.waitForSelector('#bk-pane-all .bk-st');
  const tiles = await page.evaluate(() => [...document.querySelectorAll('#bk-pane-all .bk-st')].map(t => t.querySelector('.bk-st-name').textContent + ':' + (t.querySelector('.bk-st-v')?.textContent || '')));
  check(tiles[tiles.length - 1] === 'Live Sales:Not started', `All stores: Live Sales last, not started (${JSON.stringify(tiles.slice(-2))})`);
  await contrast(page, '[light] All stores with Live Sales', '#bk-pane-all');
  check(!errs.length, `no page errors (${errs.slice(0, 2).join(' | ')})`);
  await ctx.close();
});

await section('13. the count footer stays in reach on a long scroll (phone and desktop)', async () => {
  for (const [vp, who] of [[PHONE, MANAGER], [PHONE, ASSOC], [DESK, MANAGER]]) {
    const { ctx, page, errs } = await open({ vp, who });
    await page.waitForSelector('#bk-pane-count .bk-cnt');
    const t = `[${who.role} ${vp.width}]`;
    // The count's rows made long, so the panel runs well past the window whatever its real length.
    const m = await page.evaluate(async () => {
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const foot = document.querySelector('#bk-pane-count .bk-foot'), cnt = document.querySelector('#bk-pane-count .bk-cnt');
      cnt.style.minHeight = '2400px';
      const bar = document.querySelector('#page-backroom > .sticky'), nav = document.getElementById('bottom-nav');
      const at = async y => { window.scrollTo(0, y); await frame();
        const f = foot.getBoundingClientRect(), n = nav.getBoundingClientRect();
        return { y: Math.round(scrollY), top: Math.round(f.top), bottom: Math.round(f.bottom), barBottom: Math.round(bar.getBoundingClientRect().bottom),
          navTop: n.height ? Math.round(n.top) : null, navHidden: nav.classList.contains('translate-y-full'),
          hit: (h => !!h && foot.contains(h))(document.elementFromPoint(f.left + 20, f.top + f.height / 2)) }; };
      const r = { start: await at(0), mid: await at(900), back: await at(700) };
      cnt.style.minHeight = ''; window.scrollTo(0, 0);
      return { ...r, inner: innerHeight };
    });
    for (const [k, s] of Object.entries({ 'at the top': m.start, 'scrolled 900px': m.mid, 'scrolled back up': m.back })) {
      const want = vp === PHONE ? m.inner - 84 : m.inner;   // the phone's offset clears the floating bar (CSS: 84px + safe area)
      check(s.bottom === want, `${t} ${k}: the footer sits at ${want} (bottom ${s.bottom}, scrollY ${s.y})`);
      check(s.top >= s.barBottom && s.hit, `${t} ${k}: …painted, below the app bar (top ${s.top}, bar ${s.barBottom}, hit ${s.hit})`);
      // Its box, not offsetParent: that is null on a fixed bar, so this check never ran and the footer sat 4px under it.
      if (vp === PHONE) check(s.navTop != null && (s.navHidden || s.bottom <= s.navTop), `${t} ${k}: …and above the floating bar (${s.bottom} ≤ ${s.navTop})`);
    }
    check(m.mid.y >= 890, `${t} precondition: the document really scrolled (${m.mid.y})`);
    check(!errs.length, `${t} no page errors (${errs.slice(0, 2).join(' | ')})`);
    await ctx.close();
  }
});

await b.close();
srv.close();
if (measured.length) console.log('Painted contrast (lowest per surface):\n  ' + measured.join('\n  '));
const bad = results.filter(r => !r[0]);
for (const [okk, m] of results) if (!okk) console.log('  FAIL ' + m);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
