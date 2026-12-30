// Face ID or fingerprint, end to end: the real page, the real worker.js and a virtual fingerprint reader in Chrome.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand, as browser-login.mjs says.
//   SHOTS=<folder> also saves a picture of each screen.
// One step is about the emailed link instead, opened twice: it needs the same real page and real worker.
//
// A passkey belongs to retjghub.com, so the page has to be there: every request to www. and api. is answered in this
// process (dist/, and worker.fetch over an in-memory database), and the host names lead nowhere if one slips past.
let chromium;
try { ({ chromium } = await import('playwright-core')); } catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2);
}
import fs from 'node:fs'; import path from 'node:path';
import { loadWorker, makeEnv } from './lib/worker-harness.mjs';
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), root = path.join(repo, 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('\nNo dist/. Run `bash scripts/build.sh < /dev/null` first.\n'); process.exit(2); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

const worker = await loadWorker(repo);
globalThis.fetch = async () => new Response('{}', { status: 503 });   // the worker reaches nothing outside
const hub = () => { const h = makeEnv(repo); h.db.exec(fs.readFileSync(path.join(repo, 'schema.sql'), 'utf8')); return h; };
const main = hub(), { db } = main;
const rows = () => db.prepare('SELECT * FROM webauthn_credentials ORDER BY rowid').all();
const browser = await chromium.launch({ executablePath: CHROME, args: ['--host-resolver-rules=MAP *.retjghub.com 127.0.0.1:1'] });

// One device: its own reader, storage and session. `net` lets a check break a call: { action: 'offline' | [status, body] }.
async function device(session = '', { size = [390, 844], theme = 'dark', local = {}, env = main.env } = {}) {
  const ctx = await browser.newContext({ viewport: { width: size[0], height: size[1] }, serviceWorkers: 'block', timezoneId: 'America/New_York' });
  const d = { ctx, session, net: {}, calls: [], errs: [] };
  await ctx.route('**/*', async route => {
    const r = route.request(), u = new URL(r.url());
    if (u.hostname === 'www.retjghub.com') {
      const f = path.join(root, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
      if (!f.startsWith(root) || !fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ body: fs.readFileSync(f), contentType: TYPES[path.extname(f)] || 'application/octet-stream' });
    }
    if (u.hostname !== 'api.retjghub.com') return route.abort();
    const action = u.searchParams.get('action'), broken = d.net[action];
    if (action) d.calls.push(action);
    if (broken === 'offline') return route.abort('internetdisconnected');
    const cors = { 'access-control-allow-origin': 'https://www.retjghub.com', 'access-control-allow-credentials': 'true' };
    if (broken) return route.fulfill({ status: broken[0], body: broken[1], headers: cors });
    const headers = { ...r.headers(), origin: 'https://www.retjghub.com', cookie: `session=${d.session}` };   // d.session, not Chrome's own jar
    const res = await worker.fetch(new Request(r.url(), { method: r.method(), headers, body: r.postDataBuffer() || undefined }), env, { waitUntil() {}, passThroughOnException() {} })
      .catch(() => new Response('{"error":"not in this database"}', { status: 500 }));   // pages this check is not about
    const set = /session=([^;]*)/.exec(res.headers.get('set-cookie') || ''); if (set) d.session = set[1];
    return route.fulfill({ status: res.status, headers: { ...Object.fromEntries(res.headers), ...cors }, body: Buffer.from(await res.arrayBuffer()) });
  });
  await ctx.addInitScript(([t, l]) => { try {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1'); localStorage.setItem('coachTipsDisabled', '1'); localStorage.setItem('darkMode', String(t !== 'light'));
      for (const k in l) localStorage.setItem(k, l[k]);
    }
    // A colour read mid-transition is the one just left.
    document.addEventListener('DOMContentLoaded', () => { const c = document.createElement('style'); c.textContent = '*{transition:none!important}'; document.head.append(c); });
  } catch (e) {} }, [theme, local]);
  const page = d.page = await ctx.newPage(); page.setDefaultTimeout(8000); page.on('pageerror', e => d.errs.push(String(e)));
  const cdp = await ctx.newCDPSession(page); await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  d.keys = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials;
  d.finger = ok => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: ok });
  d.wipe = () => cdp.send('WebAuthn.clearCredentials', { authenticatorId });
  d.shot = async name => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };
  d.go = () => page.goto('https://www.retjghub.com/', { waitUntil: 'domcontentloaded' });
  d.signInPage = async () => { d.session = ''; await d.go(); await page.waitForSelector('#login-page:not(.hidden)'); await page.waitForSelector('#passkey-login-wrap:not(.hidden)'); };
  d.offered = async () => { await page.waitForSelector('#app:not(.hidden)', { timeout: 8000 }); return page.waitForSelector('#biometric-prompt-modal:not(.hidden)', { timeout: 4000 }).then(() => true, () => false); };
  // Which of the two comes first down the page, and which is green.
  d.order = () => page.evaluate(() => { const t = id => document.getElementById(id), y = id => t(id).getBoundingClientRect().top;
    const green = ['passkey-login-btn', 'login-btn'].filter(id => getComputedStyle(t(id)).backgroundColor === 'rgb(59, 181, 74)');
    return [y('passkey-login-btn') < y('login-email') ? 'face first' : 'email first', ...green, y('passkey-or') > Math.min(y('passkey-login-btn'), y('login-btn')) && y('passkey-or') < Math.max(y('passkey-login-btn'), y('login-btn'))]; });
  d.note = () => page.evaluate(() => { const p = document.getElementById('passkey-login-error'); return p.classList.contains('hidden') ? '' : p.textContent; });
  d.close = async label => { eq(d.errs, [], `[${label}] no page errors`); await ctx.close(); };
  return d;
}
const HINT = "Not signed in. If this isn't set up on this device yet, sign in with email, then turn it on in Settings.";
const OK = 'button[data-act="ok"]';
const OFFLINE = "Couldn't reach the Hub. Check your connection and try again.";
// Words under 4.5:1 on their real ground, and buttons under 44px, inside `sel`, in each theme.
const faint = (page, sel) => page.evaluate(sel => {
  const lin = c => { c /= 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b), parse = s => (String(s).match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number);
  const over = (f, b) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)); };
  const ground = el => { const st = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor), a = c.length > 3 ? c[3] : 1; if (a) st.push(c); if (a === 1) break; } return st.reverse().reduce((g, c) => over(c, g), [255, 255, 255]); };
  const root = document.documentElement, was = root.className, out = []; let seen = 0;
  for (const theme of ['', 'dark', 'dark oled', 'dark halloween']) {
    for (const c of ['dark', 'oled', 'halloween']) root.classList.toggle(c, theme.split(' ').includes(c));
    for (const el of document.querySelectorAll(sel + ' *')) {
      if (!el.getClientRects().length) continue;
      if (el.matches('button') && el.getBoundingClientRect().height < 36) out.push([theme || 'light', 'short button', el.textContent.trim()]);
      if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const g = ground(el), [x, y] = [lum(over(parse(getComputedStyle(el).color), g)), lum(g)].sort((p, q) => q - p), r = (x + .05) / (y + .05); seen++;
      if (r < 4.5) out.push([theme || 'light', el.textContent.trim().slice(0, 40), Math.round(r * 100) / 100]);
    }
  }
  root.className = was; return seen > 12 ? out : ['nothing was measured'];
}, sel);
const step = async (name, fn) => { try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); } };

const who = step('who is offered it, and who is not', async () => {
  const { db, env } = hub();   // its own Hub: these run beside the steps below
  db.prepare("INSERT INTO businesses (id,name,unit_noun,source,active) VALUES ('ecom','E-Commerce','company','x',1)").run();
  db.prepare("INSERT INTO user_grants (user_id,business_id,role,units) VALUES ('u-admin','ecom','admin',NULL)").run();
  db.prepare("UPDATE users SET pin_hash = 'x', name = 'Alex Made-Up', pages = '{\"bin-dump\":\"edit\"}' WHERE id = 'u-staff'").run();
  await Promise.all([
    async () => { const d = await device('sess-u-admin', { env }); await d.go();
      check(await d.offered(), 'an admin with two businesses is offered it'); eq(await d.page.evaluate(() => currentPage), 'landing', 'on the picker they land on, not the dashboard'); await d.close('admin'); },
    async () => { const d = await device('sess-u-staff', { env }); await d.go();
      check(!(await d.offered()), 'an associate is not: they sign in with a code'); check(!d.calls.includes('passkey-list'), 'nor asked about'); await d.close('associate'); },
    async () => { const d = await device('sess-u-mgr1', { env, local: { bioPromptDismissed: '1' } }); await d.go(); check(!(await d.offered()), '"Not now" is kept'); await d.close('not now'); },
    async () => { const d = await device('sess-u-exec', { env }); await d.go(); await d.page.waitForSelector('#app:not(.hidden)'); await d.page.evaluate(() => navigateToPage('settings'));
      check(!(await d.offered()), 'someone who has already moved to another page is not interrupted'); check(d.calls.includes('passkey-list'), 'though it would have been their turn');
      await d.go(); check(await d.offered(), 'and is asked next time'); await d.close('moved on'); },
    async () => { const d = await device('', { env }); await d.signInPage(); eq(await d.order(), ['email first', 'login-btn', true], 'a device that never used it opens on email'); await d.close('fresh'); },
  ].map(f => f()));
});

let phone;
await step('turn it on from the offer, and sign in with it', async () => {
  phone = await device('sess-u-su'); const { page } = phone;
  await phone.go(); check(await phone.offered(), 'someone who can use it is offered it');
  await phone.shot('offer');
  await phone.finger(false); await page.click('#bio-prompt-enable'); await page.waitForSelector('#bio-prompt-error:not(.hidden)');
  eq([await page.textContent('#bio-prompt-error'), rows().length], ['Not turned on. Try again when you are ready.', 0], 'a finger that is not recognised says so, and saves nothing');
  eq(await faint(page, '#biometric-prompt-modal'), [], 'the offer reads well in every theme');
  await phone.finger(true); await page.click('#bio-prompt-enable'); await page.waitForSelector('#biometric-prompt-modal', { state: 'hidden' });
  const keys = await phone.keys();
  eq([rows().length, rows()[0].user_id, keys.length, keys[0].isResidentCredential], [1, 'u-su', 1, true], 'one passkey, theirs, and one the device can find by itself');
  await phone.signInPage(); eq(await phone.order(), ['face first', 'passkey-login-btn', true], 'next time Face ID is first and green, with the "or" between');
  await phone.shot('sign-in-face-first');
  await phone.finger(false); await page.click('#passkey-login-btn'); await page.waitForSelector('#passkey-login-error:not(.hidden)');
  eq([await phone.note(), phone.session], [HINT, ''], 'a cancelled or refused check says what to do'); await phone.shot('sign-in-hint');
  await phone.finger(true); await page.click('#passkey-login-btn'); await page.waitForSelector('#app:not(.hidden)', { timeout: 8000 });
  check(/^[0-9a-f]{64}$/.test(phone.session), 'the finger signs them in, with a new session');
  check(!(await phone.offered()), 'and they are not offered it again');
});
await step('failures say what happened', async () => {
  const { page } = phone; await phone.signInPage();
  const tap = async () => { await page.click('#passkey-login-btn'); await page.waitForFunction(() => !document.getElementById('passkey-login-btn').disabled); return phone.note(); };
  phone.net = { 'passkey-auth-begin': 'offline' }; eq(await tap(), OFFLINE, 'no connection');
  phone.net = { 'passkey-auth-finish': [502, '<html>Bad gateway</html>'] }; eq(await tap(), "That didn't work. Try again, or sign in with email.", "a server error page is not read out");
  phone.net = {};
  await page.click('#login-tab-associate'); await page.click('#login-tab-email'); eq(await phone.order(), ['face first', 'passkey-login-btn', true], 'the other tab does not change the order');
});
await step('Settings', async () => {
  phone.session = 'sess-u-su'; await phone.go(); const { page } = phone; await page.waitForSelector('#app:not(.hidden)', { timeout: 8000 });
  await page.evaluate(() => { navigateToPage('settings'); togglePasskeySettings(); }); await page.waitForSelector('#passkey-list button');
  check(/On this device/.test(await page.textContent('#passkey-list')), 'this device is named in the list');
  await page.click('#passkey-register-btn'); await page.waitForSelector('#passkey-register-success:not(.hidden)');
  eq([await page.textContent('#passkey-register-success'), rows().length], ['✓ It is already on for this device.', 1], 'turning it on twice is not an error, and saves nothing twice');
  await page.locator('#passkey-settings-content').scrollIntoViewIfNeeded(); await phone.shot('settings');
  await page.evaluate(() => passkeySay('passkey-register-error', 'A made-up failure'));
  eq(await faint(page, '#passkey-settings-content'), [], 'the card reads well in every theme');
  phone.net = { 'passkey-delete': 'offline' }; await page.click('#passkey-list button'); await page.click(OK); await page.waitForSelector('text=Not removed');
  eq(rows().length, 1, 'a removal that failed says so'); await page.click(OK); phone.net = {};
});
await step('a second device', async () => {
  const pc = await device('sess-u-su', { size: [1280, 800] }), { page } = pc; await pc.go();
  check(await pc.offered(), 'it is offered on a second device, though the phone already has it');
  await page.click('#bio-prompt-enable'); await page.waitForSelector('#biometric-prompt-modal', { state: 'hidden' });
  eq(rows().map(r => r.user_id), ['u-su', 'u-su'], 'each device has its own'); check(/^(Mac|Windows PC|Computer)$/.test(rows()[1].device_name), `a computer is named as one (${rows()[1].device_name})`);
  // Turn the phone off from here.
  await page.evaluate(() => { navigateToPage('settings'); togglePasskeySettings(); }); await page.waitForSelector('#passkey-list button');
  eq((await page.$$eval('#passkey-list p.text-xs', p => p.map(x => /On this device/.test(x.textContent)))).filter(Boolean).length, 1, 'only this one is marked');
  const phoneRow = rows()[0].id; await page.click(`#passkey-list button[onclick*="${phoneRow}"]`); await page.click(OK);
  await page.waitForFunction(() => document.querySelectorAll('#passkey-list button').length === 1);
  eq([rows().length, rows()[0].id === phoneRow], [1, false], 'the phone is removed, the computer stays'); eq((await pc.keys()).length, 1, "and the computer keeps its own passkey");
  await pc.close('pc');
});
await step('a passkey that was turned off', async () => {
  const { page } = phone; await phone.signInPage(); await page.click('#passkey-login-btn'); await page.waitForSelector('#passkey-login-error:not(.hidden)');
  eq([await phone.note(), phone.session], ['This was turned off for your account. Sign in with email, then turn it on again in Settings.', ''], 'the phone is told, and not signed in');
  eq(await phone.order(), ['email first', 'login-btn', true], 'email is first again');
  eq((await phone.keys()).length, 0, 'and the phone forgot the passkey, so it stops offering it');
  await phone.close('phone');
});
await step('an emailed link opened twice', async () => {
  const { db, env } = hub(); db.exec('ALTER TABLE magic_links ADD COLUMN used_at TEXT');
  db.prepare("INSERT INTO magic_links (token, email, expires_at) SELECT 'made-up-link', email, ? FROM users WHERE id = 'u-exec'").run(new Date(Date.now() + 600000).toISOString());
  const d = await device('', { env, local: { bioPromptDismissed: '1' } }), { page } = d;
  const open = async (at) => {
    await page.goto(at, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => ['app', 'login-page'].some(id => !document.getElementById(id).classList.contains('hidden')));
    return page.evaluate(() => [document.getElementById('login-page').classList.contains('hidden') ? 'in the Hub' : document.getElementById('login-error').textContent, location.pathname + location.search]);
  };
  // Playwright can't answer the page a redirect leads to, so ask the worker for the link, then open the address it sends back.
  const tapLink = async () => {
    const res = await worker.fetch(new Request('https://api.retjghub.com/?action=auth-verify&token=made-up-link', { headers: { cookie: `session=${d.session}` } }), env, {});
    const set = /session=([^;]*)/.exec(res.headers.get('set-cookie') || ''); if (set) d.session = set[1];
    return open(res.headers.get('location'));
  };
  const USED = 'That link has expired or already been used. Request a new one.', FAILED = 'Sign-in failed. Please try again.', www = 'https://www.retjghub.com/?auth_error=';
  eq(await tapLink(), ['in the Hub', '/'], 'the link signs them in');
  const mine = d.session; check(/^[0-9a-f]{64}$/.test(mine), 'with a new session');
  eq(await tapLink(), ['in the Hub', '/'], 'opened again, it lets them straight in');
  eq(d.session, mine, 'on the session they already had');
  d.net = { 'auth-me': 'offline' }; eq(await open(www + 'expired'), [USED, '/'], 'if the Hub cannot say who they are, the message shows');
  d.net = {}; d.session = '';
  eq(await tapLink(), [USED, '/'], 'someone who is not signed in is told the link was used');
  eq(await open(www + 'server'), [FAILED, '/'], 'any other failure still says so');
  await d.close('link');
});
await who;
await browser.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
