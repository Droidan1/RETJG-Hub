// The sign-in page, one card (Brian, 2026-12-29; DESIGN.md §3.4), driven in a REAL BROWSER against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh` — it needs playwright-core and a Chromium. Run by hand:
//
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-login.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
//   SHOTS=<folder> also saves a picture of every screen.
//
// Everyone passes through this page, so every way in is walked: the emailed link and code, an associate's name and
// code, asking for a new code, and this device's passkey. Then the look, in all four themes at four sizes: contrast
// measured on the real ground, buttons big enough to tap, fields an iPhone won't zoom on, and a card that can be
// scrolled to its end when it is taller than the screen (until 2026-12-29 it could not).
let chromium;
try { ({ chromium } = await import('playwright-core')); } catch (e) {
  console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2);
}
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { blockLiveApi } from './lib/no-live-api.mjs';
const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('\nNo dist/. Run `bash scripts/build.sh < /dev/null` first.\n'); process.exit(2); }
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf' };
const srv = http.createServer((q, s) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
  const f = path.join(root, p);
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404); return s.end(); }
  s.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(s);
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${srv.address().port}`;
let passed = 0, failed = 0;
const check = (c, m) => { if (c) passed++; else { failed++; console.log('  ✗ ' + m); } };
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);

// The fake worker. `answers` is what each action says; every call's body is kept.
function mocks({ theme, passkey, name }) {
  try {
    localStorage.setItem('darkMode', String(theme !== 'light'));
    if (theme === 'oled' || theme === 'halloween') localStorage.setItem('darkFlavor', theme);
    if (name) localStorage.setItem('assoc-name', name);
  } catch (e) {}
  // Kept across the reload a sign-in makes, so "it signed in" can be read back.
  window.__calls = () => JSON.parse(sessionStorage.getItem('__calls') || '[]');
  window.__answers = {};
  if (window.PublicKeyCredential) PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable = async () => !!passkey;
  window.fetch = async (u, o = {}) => {
    const s = String(u && u.url ? u.url : u), action = new URL(s, location.href).searchParams.get('action');
    const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } });
    if (action === 'auth-me') { window.__authed = true; return J({ authenticated: false }); }
    if (window.__answers[action]) {
      sessionStorage.setItem('__calls', JSON.stringify([...window.__calls(), [action, JSON.parse(o.body || '{}')]]));
      const a = window.__answers[action]; if (a.hold) await new Promise(r => setTimeout(r, a.hold));
      return J(a.body, a.status);
    }
    return window.__apiRest(s);
  };
}
const CHROMIUM = await chromium.launch({ executablePath: CHROME });
const SIZES = { laptop: [1280, 713], phone: [390, 844], small: [320, 568], sideways: [844, 390] };
async function open({ theme = 'dark', size = 'laptop', passkey = true, name = '', at = '/' } = {}) {
  const [width, height] = SIZES[size], touch = size !== 'laptop';
  const ctx = await CHROMIUM.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, serviceWorkers: 'block', timezoneId: 'America/New_York' });
  const hits = await blockLiveApi(ctx), page = await ctx.newPage(), errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  await page.addInitScript(mocks, { theme, passkey, name });
  await page.goto(ORIGIN + at, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#login-page:not(.hidden)', { timeout: 10000 });
  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(250);
  const close = async (label) => { eq(errs, [], `[${label}] no page errors`); eq(hits, [], `[${label}] nothing reached the live API`); await ctx.close(); };
  return { page, close };
}
const answer = (page, action, body, status = 200, hold = 0) => page.evaluate(([a, x]) => { window.__answers[a] = x; }, [action, { body, status, hold }]);
const calls = page => page.evaluate(() => window.__calls());
const boxes = (page, id) => page.evaluate(id => [...document.getElementById(id).parentElement.querySelectorAll('i')].map(b => b.textContent).join('|'), id);
const lit = (page, id) => page.evaluate(id => [...document.getElementById(id).parentElement.querySelectorAll('i')].findIndex(b => b.classList.contains('on')), id);
const focused = page => page.evaluate(() => document.activeElement && document.activeElement.id);
const shown = (page, id) => page.isVisible('#' + id);
const screens = async page => { const out = []; for (const id of ['login-form-wrap', 'login-sent', 'login-associate', 'login-associate-reset']) if (await shown(page, id)) out.push(id); return out; };

// ── The ways in ────────────────────────────────────────────────────────────────────────────────────────────────
const FLOWS = {
  async 'the page opens on the email form'() {
    const { page, close } = await open({ size: 'phone' });
    eq(await screens(page), ['login-form-wrap'], 'email form open first, and nothing else');
    eq(await page.$$eval('.si-tab', t => t.map(x => [x.textContent, x.getAttribute('aria-pressed')])), [['Email', 'true'], ['Associate code', 'false']], 'the associate tab is beside it');
    check(await page.isVisible('text=Invite-only. Ask your administrator for access.'), 'it says it is invite-only');
    check(!(await focused(page)), 'nothing is focused on arrival: a phone keyboard would cover the page');
    await close('open');
  },
  async 'email: link and code'() {
    const { page, close } = await open();
    await page.click('#login-btn');
    eq([await page.textContent('#login-error'), await calls(page)], ['Enter your email address.', []], 'an empty email is asked for, and nothing is sent');
    await answer(page, 'auth-login', { error: 'Mail is down' }, 500);
    await page.fill('#login-email', ' jo<b>x</b>@example.com '); await page.press('#login-email', 'Enter');
    await page.waitForSelector('#login-error:not(.hidden)');
    eq([await page.textContent('#login-error'), await page.textContent('#login-btn'), await page.isEnabled('#login-btn')], ['Mail is down', 'Email me a sign-in link', true], 'a refusal is shown, and the button works again');
    await answer(page, 'auth-login', { ok: true }, 200, 150);
    await page.click('#login-btn');
    eq([await page.textContent('#login-btn'), await page.isEnabled('#login-btn')], ['Sending…', false], 'one send at a time');
    await page.waitForSelector('#login-sent:not(.hidden)');
    eq((await calls(page)).length, 2, 'Enter and the button each send once');
    eq((await calls(page))[1], ['auth-login', { email: 'jo<b>x</b>@example.com' }], 'the email goes to auth-login, trimmed');
    eq([await screens(page), await shown(page, 'login-tabs')], [['login-sent'], false], 'the sent screen stands alone');
    check(/^If jo<b>x<\/b>@example\.com has an account, a sign-in link is on its way/.test(await page.textContent('#login-sent p')), 'it names the address as text, and says "if": the worker answers the same for an unknown one');
    eq(await focused(page), 'login-otp', 'ready for the code');
    // The code
    await page.keyboard.type('12'); eq([await boxes(page, 'login-otp'), await lit(page, 'login-otp')], ['1|2||||', 2], 'typed digits fill the boxes, and the next one is lit');
    await page.keyboard.press('Backspace'); eq(await boxes(page, 'login-otp'), '1|||||', 'Backspace empties a box');
    await page.keyboard.press('Enter'); eq([await page.textContent('#login-otp-error'), (await calls(page)).length], ['Enter your 6-digit code.', 2], 'a short code is not sent');
    await page.evaluate(() => { const i = document.getElementById('login-otp'); i.select(); const d = new DataTransfer(); d.setData('text/plain', '482 913'); document.execCommand('insertText', false, d.getData('text/plain')); });
    eq(await boxes(page, 'login-otp'), '4|8|2|9|1|3', 'a code pasted with a space in it keeps all six digits');
    await answer(page, 'auth-verify-otp', { ok: false, error: 'Invalid or expired code.' });
    await page.click('#login-otp-btn'); await page.waitForSelector('#login-otp-error:not(.hidden)');
    eq((await calls(page)).at(-1), ['auth-verify-otp', { email: 'jo<b>x</b>@example.com', otp: '482913' }], 'the email and code go to auth-verify-otp');
    // Back, and again
    await page.click('text=Use a different email');
    eq([await screens(page), await focused(page), await page.isEnabled('#login-btn')], [['login-form-wrap'], 'login-email', true], '"Use a different email" comes back to a form that works');
    await page.fill('#login-email', 'sam@example.com'); await page.click('#login-btn'); await page.waitForSelector('#login-sent:not(.hidden)');
    eq([await boxes(page, 'login-otp'), await shown(page, 'login-otp-error'), await page.textContent('#login-sent-to')], ['|||||', false, 'sam@example.com'], 'a second send starts clean');
    await page.keyboard.type('700001'); await answer(page, 'auth-verify-otp', { ok: true });
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
    check(true, 'the right code reloads into the Hub');
    await close('email');
  },
  async 'associate: name and code'() {
    const { page, close } = await open({ size: 'phone' });
    await page.tap('#login-tab-associate');
    eq([await screens(page), await page.getAttribute('#login-tab-associate', 'aria-pressed'), await focused(page)], [['login-associate'], 'true', 'assoc-name'], 'the tab opens the associate form, at the name');
    await page.tap('#assoc-btn'); eq(await page.textContent('#assoc-error'), 'Enter your name and your six-digit code.', 'both are needed');
    await page.fill('#assoc-name', 'Alex Made-Up');
    await page.tap('#login-tab-email'); await page.tap('#login-tab-associate');
    eq([await page.inputValue('#assoc-name'), await focused(page), await shown(page, 'assoc-error')], ['Alex Made-Up', 'assoc-pin', false], 'a look at the other tab keeps the typed name');
    await page.keyboard.type('01a2345'); eq(await boxes(page, 'assoc-pin'), '0|1|2|3|4|5', 'a leading zero is kept, a letter is not');
    await answer(page, 'associate-login', { ok: false, error: "That name and code didn't match" }, 401);
    await page.keyboard.press('Enter'); await page.waitForSelector('#assoc-error:not(.hidden)');
    eq((await calls(page)).at(-1), ['associate-login', { name: 'Alex Made-Up', pin: '012345' }], 'the name and code go to associate-login');
    eq([await boxes(page, 'assoc-pin'), await page.inputValue('#assoc-name'), await focused(page), await page.textContent('#assoc-btn')], ['|||||', 'Alex Made-Up', 'assoc-pin', 'Sign in'], 'a wrong code empties the boxes and keeps the name');
    // Forgot
    await page.tap('text=Forgot your code?');
    eq([await screens(page), await page.inputValue('#assoc-reset-name')], [['login-associate-reset'], 'Alex Made-Up'], '"Forgot your code?" carries the name over');
    await answer(page, 'associate-reset-request', { ok: true }); await page.tap('#assoc-reset-btn'); await page.waitForSelector('#assoc-reset-done:not(.hidden)');
    eq([(await calls(page)).at(-1), await page.isEnabled('#assoc-reset-btn')], [['associate-reset-request', { name: 'Alex Made-Up' }], false], 'it asks the admin once');
    await page.tap('text=Back to sign in'); eq(await screens(page), ['login-associate'], 'and goes back');
    await page.keyboard.type('012345'); await answer(page, 'associate-login', { ok: true });
    await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
    await page.waitForSelector('#login-page:not(.hidden)'); await page.tap('#login-tab-associate');
    eq([await page.inputValue('#assoc-name'), await focused(page)], ['Alex Made-Up', 'assoc-pin'], 'next time this phone knows the name and only wants the code');
    await close('associate');
  },
  async 'passkey'() {
    const no = await open({ passkey: false }); check(!(await shown(no.page, 'passkey-login-wrap')), 'no passkey button, and no "or", on a device without one'); await no.close('no passkey');
    const { page, close } = await open();
    check(await shown(page, 'passkey-login-btn'), 'the passkey button shows on a device that has one');
    await page.evaluate(() => { let n = 0; navigator.credentials.get = () => new Promise((_, j) => setTimeout(() => j(n++ ? new Error('The key was not recognised') : new DOMException('no', 'NotAllowedError')), 150)); });
    await answer(page, 'passkey-auth-begin', { challenge: 'AAAA' });
    const face = () => page.evaluate(() => [document.getElementById('passkey-login-label').textContent, document.getElementById('passkey-login-btn').disabled, document.querySelectorAll('#passkey-login-btn svg').length]);
    await page.click('#passkey-login-btn'); eq(await face(), ['Waiting for your device…', true, 1], 'it says it is waiting, and keeps its icon');
    await page.waitForTimeout(350); eq([await face(), await page.textContent('#passkey-login-error'), await page.evaluate(() => document.getElementById('passkey-login-error').classList.contains('text-opl-bad'))],
      [['Face ID or fingerprint', false, 1], "Not signed in. If this isn't set up on this device yet, sign in with email, then turn it on in Settings.", false], 'cancelling says what to do next, and not in red');
    await page.click('#passkey-login-btn'); await page.waitForFunction(() => !document.getElementById('passkey-login-btn').disabled);
    eq([await page.textContent('#passkey-login-error'), await face()], ["That didn't work. Try again, or sign in with email.", ['Face ID or fingerprint', false, 1]], "a real failure is shown, in words that aren't the browser's");
    await page.click('#login-tab-associate'); check(!(await shown(page, 'passkey-login-btn')), 'it belongs to the email tab');
    await page.click('#login-tab-email'); check(await shown(page, 'passkey-login-btn'), 'and comes back with it');
    await close('passkey');
  },
  async 'an expired link'() {
    const { page, close } = await open({ at: '/?auth_error=expired' });
    eq([await screens(page), await page.textContent('#login-error')], [['login-form-wrap'], 'That link has expired or already been used. Request a new one.'], 'an expired link says so, on the form that sends a new one');
    await close('expired');
  },
};

// 🛑 A real wheel, not scrollTop: a script can scroll a box with overflow hidden, and a person can't.
async function reachable(page, [w, h]) {
  await page.mouse.move(w / 2, h / 2); await page.mouse.wheel(0, 3000);
  const seen = () => page.evaluate(() => { const r = document.querySelector('#login-trouble-wrap p').getBoundingClientRect(); return r.bottom <= innerHeight && r.top >= 0; });
  let end = false; for (let i = 0; i < 20 && !(end = await seen()); i++) await page.waitForTimeout(25);
  await page.mouse.wheel(0, -3000); for (let i = 0; i < 20 && await page.evaluate(() => document.getElementById('login-page').scrollTop > 0); i++) await page.waitForTimeout(25);
  return end;
}

// ── The look ───────────────────────────────────────────────────────────────────────────────────────────────────
const LOOK = () => {
  const lin = c => { c /= 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b);
  const parse = s => (String(s).match(/[\d.]+/g) || [0, 0, 0, 0]).map(Number);
  const over = (f, b) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255]; const st = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor), a = c.length > 3 ? c[3] : 1; if (!a) continue; st.push(c); if (a === 1) break; } for (const c of st.reverse()) g = over(c, g); return g; };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round((x + .05) / (y + .05) * 100) / 100; };
  const page = document.getElementById('login-page'), out = { faint: [], edges: [], short: [], zoom: [], wide: [], min: 99 };
  for (const el of page.querySelectorAll('*')) {
    if (!el.getClientRects().length) continue;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect(), g = ground(el), own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
    if (own) { const c = ratio(over(parse(cs.color), g), g); out.min = Math.min(out.min, c); if (c < 4.5) out.faint.push([el.textContent.trim().slice(0, 30), c]); }
    if (el.matches('input.si-in')) { const c = ratio(over(parse(getComputedStyle(el, '::placeholder').color), g), g); if (c < 4.5) out.faint.push(['placeholder', c]); }
    if (el.matches('input.si-in, .si-code i')) { const c = ratio(over(parse(cs.borderTopColor), ground(el.parentElement)), ground(el.parentElement)); if (c < 3) out.edges.push([el.id || 'code box', c]); }
    if (el.matches('button') && r.height < 44) out.short.push([el.textContent.trim(), r.height]);
    if (el.matches('input') && parseFloat(cs.fontSize) < 16) out.zoom.push(el.id);
    if (r.right > innerWidth + 1 || r.left < -1 || (el.matches('button') && el.scrollWidth > el.clientWidth + 1)) out.wide.push(el.id || el.tagName);
  }
  page.scrollTop = 0;   // a focused field on a short screen has already scrolled the card
  const logo = page.querySelector('img').getBoundingClientRect(); out.start = logo.top >= 0; out.tabsTop = Math.round(logo.top);
  out.sideways = page.scrollWidth > page.clientWidth; out.bg = getComputedStyle(page).backgroundColor; out.splash = getComputedStyle(document.getElementById('splash')).backgroundColor;
  return out;
};
async function look(theme, size) {
  const { page, close } = await open({ theme, size, name: 'Alex Made-Up' }), t = `${theme} ${size}`;
  eq(await page.evaluate(() => ['dark', 'oled', 'halloween'].filter(c => document.documentElement.classList.contains(c))), theme === 'light' ? [] : theme === 'dark' ? ['dark'] : ['dark', theme], `[${t}] the theme under test is really on`);
  await page.addStyleTag({ content: '*{transition:none!important}' });   // a colour read mid-transition is the one just left
  await answer(page, 'auth-login', { ok: true }); await answer(page, 'associate-login', { error: "That name and code didn't match" }, 401);
  const steps = {
    email: async () => { await page.click('#login-btn'); },
    // A device where it is already on (browser-passkey.mjs gets there for real): the same card with the two swapped.
    face: async () => { await page.evaluate(() => { faceFirst(true); passkeySay('passkey-login-error', passkeyProblem({ name: 'NotAllowedError' }, true), false); }); },
    associate: async () => { await page.click('#login-tab-associate'); await page.keyboard.type('123456'); await page.keyboard.press('Enter'); await page.waitForSelector('#assoc-error:not(.hidden)'); await page.keyboard.type('48'); },
    reset: async () => { await page.click('text=Forgot your code?'); await answer(page, 'associate-reset-request', { ok: true }); await page.click('#assoc-reset-btn'); await page.waitForSelector('#assoc-reset-done:not(.hidden)'); },
    sent: async () => { await page.click('text=Back to sign in'); await page.click('#login-tab-email'); await page.fill('#login-email', 'a.very.long.made-up.address.for.wrapping@example.com'); await page.click('#login-btn'); await page.waitForSelector('#login-sent:not(.hidden)'); await page.click('#login-otp-btn'); },
  };
  const tops = {};
  for (const [name, go] of Object.entries(steps)) {
    await go(); const r = await page.evaluate(LOOK), at = `[${t} · ${name}]`; tops[name] = r.tabsTop;
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${theme}-${size}-${name}.png`) });
    eq(r.faint, [], `${at} every word is at least 4.5:1`); eq(r.edges, [], `${at} every field's edge is at least 3:1`);
    eq(r.short, [], `${at} every button is at least 44px tall`); eq(r.zoom, [], `${at} no field under 16px`);
    eq([r.wide, r.sideways], [[], false], `${at} nothing runs off the side`);
    const end = await reachable(page, SIZES[size]); check(r.start && end, `${at} the whole card can be reached by scrolling (${r.start}, ${end})`);
    eq(r.bg, r.splash, `${at} the loading screen has the same ground`);
  }
  eq([tops.associate, tops.face], [tops.email, tops.email], `[${t}] switching tabs does not move the card, and nor does Face ID first`);
  await close(t);
}
const jobs = [...Object.entries(FLOWS), ...['light', 'dark', 'oled', 'halloween'].flatMap(t => Object.keys(SIZES).map(s => [`${t} ${s}`, () => look(t, s)]))];
await Promise.all(Array.from({ length: 5 }, async () => {
  while (jobs.length) { const [name, fn] = jobs.shift(); try { await fn(); } catch (e) { check(false, `${name}: stopped — ${String((e && e.message) || e).split('\n')[0]}`); } }
}));
await CHROMIUM.close(); srv.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
