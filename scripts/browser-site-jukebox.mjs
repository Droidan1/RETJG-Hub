// Hub › Website › Jukebox (Brian, 2026-12-29), driven in a REAL BROWSER against a stubbed API.
//
// 🛑 NOT PART OF `scripts/test.sh`: it needs playwright-core and a Chromium. Run by hand:
//   npm install --no-save playwright-core
//   bash scripts/build.sh < /dev/null && node scripts/browser-site-jukebox.mjs
//   (on a Mac: PLAYWRIGHT_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; SHOTS=<folder> keeps pictures)
//
// test-site-songs.mjs proves the worker: who may, what is stored, what the website is told. It can't see that a file dropped on
// the page is uploaded, that quick taps land in order, that a title being typed survives a redraw, that Listen stops when the
// page is left, or that it reads in both themes. That is here. The stub answers as the worker does, and remembers.
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch (e) { console.error('\nThis check needs playwright-core: npm install --no-save playwright-core\n'); process.exit(2); }
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const CHROME = process.env.PLAYWRIGHT_CHROMIUM || '/opt/pw-browsers/chromium';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'dist');
if (!fs.existsSync(path.join(root, 'index.html'))) { console.error('\ndist/ is missing. Run `bash scripts/build.sh < /dev/null` first.\n'); process.exit(2); }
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
const eq = (a, b, m) => check(JSON.stringify(a) === JSON.stringify(b), `${m}${JSON.stringify(a) === JSON.stringify(b) ? '' : ` (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`}`);

// Two seconds of silence, 8 kHz: Listen really plays.
const WAV = (() => { const n = 16000, b = Buffer.alloc(44 + n, 128); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); return b; })();

// 40 seconds of drum beats at known times, from 112 to 118 a minute, with a quieter tick halfway between: a song that speeds up.
const HITS = []; for (let t = .6, k = 0; t < 39.8; k++) { HITS.push(t); t += 60 / (112 + 6 * t / 40); }
const DRUMS = (() => {
  const rate = 22050, x = new Float32Array(rate * 40), hit = (at, hz, loud, len) => { for (let j = 0, z = Math.round(at * rate); j < len * rate && z + j < x.length; j++) x[z + j] += loud * Math.exp(-j / rate / len * 5) * Math.sin(2 * Math.PI * hz * j / rate); };
  HITS.forEach((t, i) => { hit(t, 70, .7, .12); hit(t, 4000, .15, .03); if (HITS[i + 1]) hit((t + HITS[i + 1]) / 2, 5000, .1, .02); });
  const b = Buffer.alloc(44 + x.length * 2); b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32000), 44 + i * 2)); return b;
})();
// How far the saved points are from the drums, in ms, at worst; half: from the ticks between them.
const beatOff = (marks, half = false) => Math.max(...HITS.slice(1, -2).map((t, i) => {
  const want = 1000 * (half ? (t + HITS[i + 2]) / 2 : t); let k = 0; while (k < marks.length - 2 && want >= marks[k + 1]) k++;
  const gap = (marks[k + 1] - marks[k]) / 8, p = (want - marks[k]) / gap; return Math.abs(p - Math.round(p)) * gap;
}));

const SONGS = [['Bargain Lane', true], ['Do a Little Spin', true], ['Got <b>Stealz</b> "$1" & more', true], ['Christmas at Bargain Lane', false]]
  .map(([title, onSite], i) => ({ id: i + 1, title, seconds: 125 + i * 31, bytes: 3000000 + i * 555555, onSite, createdAt: '2026-12-29T15:00:00.000Z', beat: i % 2 ? null : [90, 4152, 8209] }));
const USER = role => ({ authenticated: true, email: 'a@bargainlane.com', name: 'A', role, stores: role === 'manager' ? ['BL4'] : null, pages: {}, businesses: [{ id: 'bl', name: 'Bargain Lane' }] });

const b = await chromium.launch({ executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required'] });
const live = new Set();
async function open(role, { dark = false, width = 1440, height = 900, mobile = false, songs = SONGS, player = { show: true, songId: 1 } } = {}) {
  const ctx = await b.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block' });
  live.add(ctx);
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  // The worker, as far as this page can tell. slow: how long each write takes. fail: the next answer to that action.
  const api = { songs: structuredClone(songs), player: { ...player }, next: 50, calls: [], uploads: [], heard: [], slow: 0, fail: {}, sound: {} };
  const cors = { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type' };
  await page.route(u => !u.href.startsWith(ORIGIN), async r => {
    const rq = r.request(), url = new URL(rq.url()), action = url.searchParams.get('action');
    if (url.host !== 'api.retjghub.com') return r.abort();
    const J = (body, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: cors });
    if (rq.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
    if (action === 'auth-me') return J(USER(role));
    if (action === 'site-song-file') { api.heard.push(Number(url.searchParams.get('id'))); return r.fulfill({ status: 200, contentType: 'audio/wav', body: api.sound[url.searchParams.get('id')] || WAV, headers: cors }); }
    if (!String(action).startsWith('site-song')) return J({ error: 'Forbidden' }, 403);
    const post = rq.method() === 'POST', multi = /multipart/.test(rq.headers()['content-type'] || '');
    const body = post && !multi ? JSON.parse(rq.postData()) : null;
    api.calls.push(body ? [action, body] : [action]);
    if (post && api.slow) await new Promise(x => setTimeout(x, api.slow));
    if (api.fail[action]) { const [status, x] = api.fail[action]; delete api.fail[action]; return J(x, status); }
    const s = body && api.songs.find(x => x.id === body.id); let songId;
    if (action === 'site-song-upload') {
      const fd = await new Response(rq.postDataBuffer(), { headers: { 'content-type': rq.headers()['content-type'] } }).formData();
      api.uploads.push([fd.get('title'), fd.get('file').size]);
      songId = api.next++; api.songs.push({ id: songId, title: fd.get('title'), seconds: 60, bytes: 1000000, onSite: false, createdAt: '2026-12-29T16:00:00.000Z', beat: null });
    } else if (action === 'site-song-save') {
      if (body.title) s.title = body.title;
      if (body.beat !== undefined) s.beat = body.beat;
      if (body.onSite !== undefined) { s.onSite = body.onSite; if (!s.onSite && api.player.songId === s.id) api.player.songId = null; }
    } else if (action === 'site-song-order') api.songs = body.ids.map(id => api.songs.find(x => x.id === id));
    else if (action === 'site-song-player') Object.assign(api.player, body);
    else if (action === 'site-song-delete') { api.songs = api.songs.filter(x => x.id !== body.id); if (api.player.songId === body.id) api.player.songId = null; }
    return J({ ok: true, songId, songs: api.songs, player: api.player, maxSongs: 60, maxBytes: 20971520 });
  });
  await page.addInitScript(d => { try { localStorage.setItem('darkMode', String(d)); localStorage.setItem('bioPromptDismissed', '1'); localStorage.setItem('coachTipsDisabled', '1'); } catch (e) {} }, dark);
  const me = page.waitForResponse(x => x.url().includes('action=auth-me'), { timeout: 15000 });
  await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
  await me; await page.waitForFunction(() => typeof window.navigateToPage === 'function'); await page.waitForTimeout(700);
  return { page, errs, api };
}
const go = async (page) => { await page.evaluate(() => window.navigateToPage('site-jukebox')); await page.waitForSelector('#jb-rows .jb-row[data-id], #jb-rows .jb-empty, #jb-fail .jb-err', { timeout: 5000 }); };
const idle = page => page.waitForTimeout(250);
const titles = page => page.evaluate(() => [...document.querySelectorAll('#jb-rows .jb-row[data-id] input')].map(x => x.value));
const text = (page, sel) => page.evaluate(s => document.querySelector(s)?.textContent.replace(/\s+/g, ' ').trim() ?? null, sel);
const row = (id, act) => `#jb-rows [data-id="${id}"] [data-act="${act}"]`;
const focus = page => page.evaluate(() => document.activeElement?.dataset?.k || document.activeElement?.id || null);
const writes = api => api.calls.filter(c => c.length > 1);
async function section(name, fn) {
  try { await fn(); } catch (e) { check(false, `${name}: stopped: ${String((e && e.message) || e).split('\n')[0]}`); }
  finally { for (const c of live) { try { await c.close(); } catch (e) {} } live.clear(); }
}
// Contrast against the real composited ground (browser-site-slides.mjs's measure).
const CONTRAST = () => {
  const lin = c => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }, lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? m.map(Number) : null; }, over = (f, b) => { const a = f.length > 3 ? f[3] : 1; return [0, 1, 2].map(i => f[i] * a + b[i] * (1 - a)); };
  const ground = el => { let g = [255, 255, 255]; const st = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (!c) continue; const a = c.length > 3 ? c[3] : 1; if (!a) continue; st.push(c); if (a === 1) { g = c.slice(0, 3); break; } } for (let i = st.length - 1; i >= 0; i--) g = over(st[i], g); return g; };
  return [...document.querySelectorAll('#jb-body *, #jb-fail *')].filter(el => el.getClientRects().length && !el.closest(':disabled') && el.tagName !== 'OPTION'
    && ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) || (/^(INPUT|SELECT)$/.test(el.tagName) && el.type !== 'file'))).map(el => {
    const cs = getComputedStyle(el), g = ground(el), [a, b] = [lum(over(parse(cs.color), g)), lum(g)].sort((x, y) => y - x);
    return { t: (el.value || el.textContent).trim().slice(0, 30), r: Math.round((a + 0.05) / (b + 0.05) * 100) / 100 };
  });
};

const look = async (dark, [label, o]) => {
  const t = `${dark ? 'dark' : 'light'} ${label}`;
  const { page, errs, api } = await open('admin', { dark, ...o });
  await go(page);
  eq(await page.evaluate(() => document.documentElement.classList.contains('dark')), dark, `[${t}] the theme under test is on`);
  eq(await titles(page), SONGS.map(s => s.title), `[${t}] every song, in order, its title shown as typed`);
  eq(await text(page, '#jb-count'), '3 on the site, 1 off', `[${t}] the count`);
  eq(await page.evaluate(() => [document.getElementById('jb-pick').value, document.getElementById('jb-pick').options.length, document.getElementById('jb-show').getAttribute('aria-checked')]), ['1', 4, 'true'], `[${t}] the player: the picked song, and only songs that are on to pick from`);
  eq(await page.evaluate(() => [...document.querySelectorAll('.jb-chip')].map(c => c.closest('[data-id]').dataset.id)), ['1'], `[${t}] the home page song is marked`);
  // The note and a delete question too, so their colours are measured.
  await page.selectOption('#jb-pick', ''); await page.click(row(4, 'ask')); await page.click(row(3, 'listen')); await idle(page);
  eq([await text(page, '#jb-rows [data-id="1"] .jb-beat'), await text(page, '#jb-rows [data-id="2"] .jb-beat'), await text(page, '#jb-rows [data-id="3"] .jb-beat')], ['118 beats a minute', 'No beat yet: Buddy stands stillFind the beat', '118 beats a minuteTap along to set it'], `[${t}] each song's beat, and what can be done about it`);
  check(/No song is picked/.test(await text(page, '#jb-note')), `[${t}] no song picked: it says what the home page shows`);
  const c = await page.evaluate(CONTRAST), low = c.filter(x => x.r < 4.5);
  check(c.length > 15 && !low.length, `[${t}] ${c.length} pieces of text, all at least 4.5:1 (lowest ${Math.min(...c.map(x => x.r))})${low.map(x => ` ${x.r} "${x.t}"`).join('')}`);
  const g = await page.evaluate(() => { const vw = document.documentElement.clientWidth, out = [...document.querySelectorAll('#page-site-jukebox *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > vw + 1 || r.left < -1); }).length;
    const boxes = [...document.querySelectorAll('#jb-body button, #jb-body input, #jb-body select')].map(e => e.getBoundingClientRect()).filter(r => r.width);
    const over = boxes.some((a, i) => boxes.some((b, j) => j > i && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1));
    return { out, over, small: boxes.filter(r => r.height < 43.5 || r.width < 43.5).length, sideways: document.documentElement.scrollWidth > vw }; });
  eq([g.out, g.over, g.sideways], [0, false, false], `[${t}] nothing off the side, nothing on top of anything`);
  if (o.mobile) eq(g.small, 0, `[${t}] every control is at least 44px`);
  if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `jukebox-${t.replace(' ', '-')}.png`), fullPage: true });
  eq(errs, [], `[${t}] no page errors`);
  void api;
};
for (const dark of [false, true]) for (const size of [['wide', { width: 1440 }], ['tablet', { width: 820, height: 1100 }], ['phone', { width: 375, height: 812, mobile: true }]]) await section(`look ${dark} ${size[0]}`, () => look(dark, size));

await section('changes', async () => {
  const { page, api, errs } = await open('admin'); await go(page);
  // Two quick taps, with a slow server: two moves, in order, and never a flicker back.
  api.slow = 250;
  await page.click(row(1, 'down')); await page.click(row(1, 'down'));
  eq((await titles(page)).indexOf('Bargain Lane'), 2, 'two quick taps on Down move the song two places at once');
  eq(await focus(page), 'down-1', 'and the keyboard stays on the arrow');
  await page.waitForTimeout(350);
  eq((await titles(page)).indexOf('Bargain Lane'), 2, 'the first answer doesn\'t put it back while the second is on its way');
  await page.waitForTimeout(500);
  eq(writes(api).map(c => c[1].ids), [[2, 1, 3, 4], [2, 3, 1, 4]], 'each was sent, in order');
  api.slow = 0; api.calls = [];
  await page.click(row(1, 'down')); await idle(page);
  eq(await focus(page), 'up-1', 'at the bottom, the keyboard moves to Up');
  // Titles.
  api.calls = [];
  const input = '#jb-rows [data-id="2"] input';
  await page.fill(input, '  Do a Big Spin '); await page.click(row(4, 'live')); await idle(page);
  eq(writes(api), [['site-song-save', { id: 2, title: 'Do a Big Spin' }], ['site-song-save', { id: 4, onSite: true }]], 'typing a title and tapping a switch saves the title, then the switch');
  await page.fill(input, ''); await page.press(input, 'Enter'); await idle(page);
  eq([(await titles(page))[0], writes(api).length], ['Do a Big Spin', 2], 'an empty title goes back to the old one, and nothing is sent');
  // A title being typed survives an answer that redraws the list.
  api.slow = 300; await page.click(row(3, 'live')); await page.focus(input); await page.$eval(input, x => x.setSelectionRange(x.value.length, x.value.length)); await page.keyboard.type(' again'); await page.waitForTimeout(500);
  eq([await page.inputValue(input), await focus(page)], ['Do a Big Spin again', 'title-2'], 'an answer arriving mid-word keeps the words and the cursor');
  await page.keyboard.type('!'); await page.keyboard.press('Enter'); api.slow = 0; await page.waitForTimeout(500);
  eq(api.songs.find(s => s.id === 2).title, 'Do a Big Spin again!', 'and all of it is saved');
  // The home page's song goes with its song.
  eq(api.player.songId, 1, 'the home page still plays the song picked');
  await page.click(row(1, 'live')); await idle(page);
  eq([api.player.songId, await page.inputValue('#jb-pick'), await page.evaluate(() => !document.getElementById('jb-note').classList.contains('hidden'))], [null, '', true], 'switched off: the pick is cleared and the page says so');
  await page.selectOption('#jb-pick', '2'); await page.click('#jb-show'); await idle(page);
  eq(api.player, { show: false, songId: 2 }, 'a pick, and the player switched off, are both saved');
  eq(await page.evaluate(() => document.querySelectorAll('.jb-chip').length), 0, 'no song is marked while the player is off');
  // Delete asks first.
  api.calls = [];
  await page.click(row(3, 'ask'));
  eq([await focus(page), writes(api).length], ['keep-3', 0], 'Delete asks first, with Keep it under the keyboard');
  await page.click(row(3, 'keep')); eq([await focus(page), (await titles(page)).length], ['ask-3', 4], 'Keep it keeps it');
  await page.click(row(3, 'ask')); await page.click(row(3, 'delete')); await idle(page);
  eq([writes(api), (await titles(page)).length], [[['site-song-delete', { id: 3 }]], 3], 'Delete song deletes it');
  // A refusal: say why, and show what the server holds.
  api.fail['site-song-save'] = [409, { error: 'That song was deleted. Reload the page.' }];
  await page.click(row(4, 'live')); await idle(page);
  eq([await text(page, '#jb-msg'), await page.getAttribute(row(4, 'live'), 'aria-checked')], ['That song was deleted. Reload the page.', 'true'], 'a refused change says why, and the switch goes back');
  eq(errs, [], 'no page errors');
});

await section('upload', async () => {
  const { page, api, errs } = await open('admin'); await go(page);
  const file = (name, size = 2000) => ({ name, mimeType: 'audio/mpeg', buffer: Buffer.alloc(size, 1) });
  await page.setInputFiles('#jb-file', [file('Welcome_to__Bargain Lane.mp3'), file('notes.txt'), file('Step Into Savings.MP3')]); await page.waitForTimeout(500);
  eq(api.uploads, [['Welcome to Bargain Lane', 2000], ['Step Into Savings', 2000]], 'the MP3s go up one by one, titled from their file names');
  eq(await text(page, '#jb-msg'), '2 songs added. Switch them on to show on the site. notes.txt is not an MP3.', 'and the page says what was added and what wasn\'t');
  eq([(await titles(page)).slice(-2), await page.getAttribute(row(51, 'live'), 'aria-checked')], [['Welcome to Bargain Lane', 'Step Into Savings'], 'false'], 'they are in the list, off the site');
  await page.setInputFiles('#jb-file', [file('Huge.mp3', 20 * 1024 * 1024 + 1)]); await idle(page);
  eq([api.uploads.length, await text(page, '#jb-msg')], [2, 'Huge.mp3 is over 20 MB.'], 'a file over 20 MB is refused before it is sent');
  api.fail['site-song-upload'] = [400, { error: "That file isn't an MP3.", code: 'NOT_MP3' }];
  await page.setInputFiles('#jb-file', [file('fake.mp3')]); await idle(page);
  eq([await text(page, '#jb-msg'), await page.isEnabled('#jb-add')], ["fake.mp3: That file isn't an MP3.", true], 'the server\'s refusal is said by name, and the button comes back');
  // Dropped anywhere on the page, not only on the box.
  const url = page.url();
  await page.evaluate(() => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(500)], 'Dropped.mp3', { type: 'audio/mpeg' })); for (const type of ['dragover', 'drop']) document.querySelector('#page-site-jukebox h1').dispatchEvent(new DragEvent(type, { dataTransfer: d, bubbles: true, cancelable: true })); });
  await idle(page);
  eq([api.uploads.at(-1), page.url() === url], [['Dropped', 500], true], 'a file dropped on the page is uploaded');
  // A change made while a song goes up: both are there at the end.
  api.slow = 300; await page.setInputFiles('#jb-file', [file('Last.mp3')]); await page.waitForTimeout(80);
  eq([await text(page, '#jb-add'), await page.isDisabled('#jb-add')], ['Uploading…', true], 'one upload at a time');
  await page.click(row(4, 'live')); await page.waitForTimeout(900);
  eq([(await titles(page)).at(-1), await page.getAttribute(row(4, 'live'), 'aria-checked')], ['Last', 'true'], 'a switch tapped during an upload is kept, and so is the song');
  eq(errs, [], 'no page errors');
});

await section('listen', async () => {
  const { page, api, errs } = await open('admin'); await go(page);
  await page.click(row(4, 'listen')); await page.waitForTimeout(500);
  eq([api.heard.includes(4), await page.getAttribute(row(4, 'listen'), 'aria-label')], [true, 'Stop Christmas at Bargain Lane'], 'Listen plays a song that is off the site');
  await page.click(row(1, 'listen')); await idle(page);
  eq(await page.evaluate(() => [...document.querySelectorAll('.jb-play.on')].map(x => x.closest('[data-id]').dataset.id)), ['1'], 'a second song stops the first');
  await page.evaluate(() => window.navigateToPage('home-slides')); await idle(page); await go(page);
  eq(await page.evaluate(() => document.querySelectorAll('.jb-play.on').length), 0, '🛑 leaving the page stops it');
  await page.click(row(2, 'listen'));
  await page.waitForFunction(() => !document.querySelector('.jb-play.on'), null, { timeout: 6000 });
  eq(await text(page, '#jb-msg'), '', 'and it stops by itself at the end');
  eq(errs, [], 'no page errors');
});

const beatText = (page, id) => text(page, `#jb-rows [data-id="${id}"] .jb-beat`);
const saved = (page, id) => page.waitForFunction(i => /beats a minute/.test(document.querySelector(`#jb-rows [data-id="${i}"] .jb-beat`)?.textContent || ''), id, { timeout: 8000 });
await section('beat: finding it', async () => {
  const { page, api, errs } = await open('admin'); api.sound = { 2: DRUMS, 50: DRUMS }; await go(page);
  await page.click(row(2, 'find')); await saved(page, 2); await idle(page);
  const w = writes(api);
  eq([w.length, w[0]?.[0], w[0]?.[1].id, Object.keys(w[0]?.[1] || {})], [1, 'site-song-save', 2, ['id', 'beat']], 'Find the beat saves the beat, and nothing else about the song');
  const off = beatOff(w[0][1].beat);
  check(off < 20, `every beat of a song that speeds up is within 20 ms of its drum (worst ${off.toFixed(1)} ms)`);
  check(/^11[45] beats/.test(await beatText(page, 2)), `and the line says how fast it is (${await beatText(page, 2)})`);
  api.calls = [];
  await page.setInputFiles('#jb-file', [{ name: 'Drums.mp3', mimeType: 'audio/mpeg', buffer: Buffer.alloc(900, 1) }]); await saved(page, 50); await idle(page);
  eq([writes(api).map(c => c[0]), beatOff(api.songs.find(s => s.id === 50).beat) < 20, await text(page, '#jb-msg')], [['site-song-save'], true, '1 song added. Switch it on to show on the site.'], 'a new song\'s beat is found by itself after the upload');
  // Silence has no beat: say so, save nothing.
  api.calls = [];
  await page.click(row(4, 'find')); await page.waitForFunction(() => /No steady beat/.test(document.getElementById('jb-msg').textContent), null, { timeout: 8000 });
  eq([writes(api).length, await beatText(page, 4)], [0, 'No beat yet: Buddy stands stillFind the beat'], '🛑 a song with no beat gets none: never a guess');
  api.fail['site-song-save'] = [503, { error: 'x', code: 'NO_BEAT_COLUMN' }]; api.songs.find(s => s.id === 2).beat = null; await page.evaluate(() => window.initJukebox()); await idle(page);
  await page.click(row(2, 'find')); await page.waitForFunction(() => /migration-125/.test(document.getElementById('jb-msg').textContent), null, { timeout: 8000 }); await idle(page);
  check(/^No beat yet/.test(await beatText(page, 2)), 'before its database change: it says so, and the line goes back');
  eq(errs, [], 'no page errors');
});
await section('beat: checking and tapping', async () => {
  const { page, api, errs } = await open('admin'); api.sound = { 2: DRUMS }; await go(page);
  await page.click(row(2, 'find')); await saved(page, 2); await idle(page);
  const found = api.songs.find(s => s.id === 2).beat; api.calls = [];
  // The page's own sound isn't in the document: catch it as it starts.
  await page.evaluate(() => { const p = HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play = function () { window.__a = this; return p.call(this); }; });
  await page.click(row(2, 'listen')); await page.waitForFunction(() => window.__a?.currentTime > .3);
  const lit = await page.evaluate(() => new Promise(done => { const out = []; let was = false; const end = performance.now() + 5000; const f = () => { const on = !!document.querySelector('#jb-rows [data-id="2"] .jb-dot.hit'); if (on && !was) out.push(window.__a.currentTime); was = on; performance.now() < end ? requestAnimationFrame(f) : done(out); }; f(); }));
  const late = lit.slice(1).map(t => Math.min(...HITS.map(h => Math.abs(h - t))) * 1000);
  check(lit.length >= 8 && lit.length <= 11 && Math.max(...late) < 60, `the dot blinks once a beat, on the beat (${lit.length} in 5 s, at worst ${Math.max(...late).toFixed(0)} ms off)`);
  // Taps halfway between the drums, as someone who hears the ticks as the beat.
  const tapAt = (times) => page.evaluate(ts => new Promise(done => { const f = () => { if (ts.length && window.__a.currentTime >= ts[0]) { ts.shift(); document.querySelector('#jb-rows [data-id="2"] [data-act="tap"]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); } ts.length ? setTimeout(f, 4) : done(); }; f(); }), times);
  let now = await page.evaluate(() => window.__a.currentTime); const halves = HITS.slice(0, -1).map((t, i) => (t + HITS[i + 1]) / 2).filter(t => t > now + .3);
  await tapAt(halves.slice(0, 3));
  eq(await text(page, row(2, 'tap')), '5 more', 'tapping counts down');
  await tapAt(halves.slice(9, 10));
  eq([await text(page, row(2, 'tap')), writes(api).length], ['7 more', 0], 'after a stop, it starts over');
  await tapAt(halves.slice(10, 17)); await page.waitForTimeout(1500);
  const w = writes(api);
  eq([w.length, w[0]?.[0], w[0]?.[1].id], [1, 'site-song-save', 2], 'eight taps set it, once');
  check(beatOff(w[0][1].beat, true) < 25 && beatOff(found) < 20, `🔑 it moves to where the taps were, all through the song (${beatOff(w[0][1].beat, true).toFixed(1)} ms off at worst)`);
  eq([await text(page, row(2, 'tap')), await page.getAttribute(row(2, 'listen'), 'aria-label')], ['Tap along to set it', 'Stop Do a Little Spin'], 'and the song plays on, to check it');
  await page.focus(row(2, 'tap')); await page.keyboard.press('Enter');
  eq(await text(page, row(2, 'tap')), '7 more', 'the keyboard taps too');
  await page.click(row(2, 'tap'));
  eq(await text(page, row(2, 'tap')), '6 more', 'a click is one tap, not two');
  await page.click(row(2, 'listen')); await idle(page);
  eq(await page.evaluate(() => document.querySelectorAll('#jb-rows [data-act="tap"], .jb-dot.hit').length), 0, 'stopped: no tapping, no blinking');
  eq(errs, [], 'no page errors');
});
await section('beat: a server without it', async () => {
  const { page } = await open('admin', { songs: SONGS.map(({ beat, ...s }) => s) }); await go(page);
  eq(await page.evaluate(() => document.querySelectorAll('.jb-beat').length), 0, 'a server from before beats: no line about them');
});

await section('empty, refused, and who', async () => {
  let { page, api } = await open('admin', { songs: [], player: { show: true, songId: null } }); await go(page);
  eq([await text(page, '#jb-rows'), await text(page, '#jb-note'), await page.isDisabled('#jb-pick')], ['No songs yet. Choose the MP3s above to add them.', 'No songs are on the site yet, so the home page shows no player.', true], 'no songs yet: it says what to do');
  api.fail['site-songs'] = [503, { error: 'x', code: 'NOT_MIGRATED' }]; await page.evaluate(() => window.initJukebox()); await page.waitForSelector('#jb-fail .jb-err');
  check(/migration-124/.test(await text(page, '#jb-fail')) && !(await page.isVisible('#jb-body')), 'before the database change it says so, and shows no controls');
  await page.click('#jb-fail [data-act="retry"]'); await idle(page);
  check(await page.isVisible('#jb-body'), 'Retry works');
  ({ page, api } = await open('manager'));
  await page.evaluate(() => window.navigateToPage('site-jukebox')); await idle(page);
  eq([await page.isVisible('#page-site-jukebox'), await page.evaluate(() => document.getElementById('nav-site-jukebox').classList.contains('hidden')), api.calls], [false, true, []], '🛑 a manager has no Jukebox item, no page, and asks for nothing');
});

await b.close(); srv.close();
const bad = results.filter(r => !r[0]);
for (const [okd, m] of results) if (!okd || process.env.VERBOSE) console.log(`  ${okd ? 'PASS' : 'FAIL'}  ${m}`);
console.log(`\n${results.length - bad.length} passed, ${bad.length} failed`);
process.exit(bad.length ? 1 : 0);
