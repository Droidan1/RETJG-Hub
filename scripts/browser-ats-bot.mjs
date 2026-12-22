// The ATS export bot (ats-bot/bot.mjs) in real Chrome, against a pretend SkuStack that counts the exports it is asked for.
//   npm install --no-save playwright-core && node scripts/browser-ats-bot.mjs
// Every wrong turn must end with NO export, and nothing may ever make two.
import fs from 'node:fs'; import http from 'node:http'; import os from 'node:os'; import path from 'node:path';
import { main } from '../ats-bot/bot.mjs';
let passed = 0, failed = 0;
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x === y) passed++; else { failed++; console.log(`  ✗ ${m}\n      got  ${x}\n      want ${y}`); } };

// One pretend site per case. `o` bends it; `site.exports` counts what a real SkuStack would have queued.
async function fake(o = {}) {
  const s = { exports: 0, visits: 0, logins: 0 }, rows = o.rows ?? 6455, n = x => x.toLocaleString('en-US');
  const srv = http.createServer((q, r) => {
    const signedIn = /sid=ok/.test(q.headers.cookie || ''), html = b => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(`<!doctype html><meta charset="utf-8"><body>${b}`); };
    if (q.url === '/export') { s.exports++; r.end('' + (941700 + s.exports)); return; }
    if (q.url.startsWith('/login')) { s.logins++; return html(`<input type="password">${o.person ? `<script>setTimeout(() => { document.cookie = 'sid=ok; path=/'; location = '/home'; }, 700)</script>` : ''}`); }   // a cookie with no end date, gone when Chrome closes
    if (q.url === '/home') return html('<h1>Home</h1><a href="/logout.aspx">Log out</a>');
    if (!q.url.startsWith('/bins/')) { r.writeHead(404); return r.end(); }
    s.visits++; if (o.needSignIn && !signedIn) { r.writeHead(302, { location: '/login.aspx' }); return r.end(); }
    const listed = o.failFirst && s.visits === 1 ? 12 : rows;
    html(`<a href="/logout.aspx">Log out</a><div class="alert alert-success">Your request has been scheduled. Job # 941628</div>
      <div id="ddlWarehouse"><button id="fbtnddlWarehouse" class="btn btn-applied"><span>Warehouse</span>${o.wh ?? 'AD1, RM1-Wholesale'}</button></div>
      ${o.filter ? `<button id="fbtnQty" class="btn btn-applied">Bin Qty 1 - 50</button>` : '<button id="fbtnQty" class="btn">Bin Qty</button>'}
      <span id="grid-header-results-summary"></span>
      <table style="display:none"><tr><td><input type="checkbox" id="check-all" class="check-all"></td></tr></table><input type="checkbox" id="check-all" class="check-all">
      <div id="bar" style="display:none"><button id="select-all-btn" class="btn btn-no-bg sc-blue">Select all ${n(o.offers ?? rows)} items</button></div>
      <div class="manage-entity" style="display:none"><div class="manage-entity-slected-items"></div><button class="action-button-primary">+</button>
        <ul class="action-list" style="display:none"><li class="action-list-section-title">Actions</li>${(o.actions ?? ['Export To Excel']).map(a => `<li><a><span></span>${a}<label>☆</label></a></li>`).join('')}</ul></div>
      <div id="toast"></div>
      <script>const $ = x => document.querySelector(x), ent = $('.manage-entity');
        setTimeout(() => $('#grid-header-results-summary').textContent = '${n(listed)} results', 400);
        document.querySelectorAll('#check-all')[1].onclick = () => { $('#bar').style.display = ent.style.display = 'block'; $('.manage-entity-slected-items').textContent = '50 selected'; };
        $('#select-all-btn').onclick = () => setTimeout(() => $('.manage-entity-slected-items').textContent = '${n(o.selects ?? rows)} selected', 200);
        $('.action-button-primary').onclick = () => $('.action-list').style.display = 'block';
        document.querySelectorAll('.action-list a').forEach(a => a.onclick = async () => { if (a.textContent.replace('☆', '') !== 'Export To Excel') { fetch('/export'); fetch('/export'); return; }
          ${o.refuse ? `$('#toast').textContent = 'You do not have permissions. Please contact your client admin.'; return;` : ''}
          const j = await (await fetch('/export')).text(); ${o.silent ? '' : `setTimeout(() => $('#toast').textContent = 'Your request has been scheduled. Job # ' + j + '. Click here To monitor Schedule', 300);`} });
      </script>`);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return Object.assign(s, { url: `http://127.0.0.1:${srv.address().port}`, close: () => { srv.closeAllConnections(); srv.close(); } });
}
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atsbot-')), noon = () => new Date('2026-12-22T17:00:05Z');
let k = 0;
async function go(mode, s, o = {}) {
  const dir = o.dir || path.join(root, 'b' + ++k);
  const code = await main(mode, { dir, site: s.url, now: noon, headless: true, print: () => {}, timeout: 5000, step: 2500, wait: ms => new Promise(r => setTimeout(r, Math.min(ms, 300))), ...o });
  const f = path.join(dir, 'logs/bot.log');
  return { code, dir, log: fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').at(-1).replace(/^.*?ET\s+\w+\s+/, '') : '', shots: fs.readdirSync(path.join(dir, 'logs')).filter(x => x.endsWith('.png')).length };
}
const cases = [];
const it = (name, o, f) => cases.push([name, async () => { const s = await fake(o); try { await f(s); } finally { s.close(); } }]);

it('a good run', {}, async s => {
  const p = await go('practice', s); eq([p.code, s.exports, p.log], [0, 0, 'ok: 6,455 rows selected and Export To Excel is there; not clicked'], 'practice does everything but export');
  const a = await go('run', s); eq([a.code, s.exports, a.log], [0, 1, 'ok: job 941701, 6,455 rows'], 'a run makes one export and reports ITS job, not the old one on the page');
  const b = await go('run', s, { dir: a.dir }); eq([b.code, s.exports, b.log], [0, 1, 'already exported for 2026-12-22 12:00'], 'a second start in the same slot exports nothing');
  const c = await go('run', s, { dir: a.dir, now: () => new Date('2026-12-23T01:00:05Z') }); eq([c.code, s.exports], [0, 2], 'the evening slot is its own');
  const d = await go('run', s, { dir: a.dir, now: () => new Date('2026-12-26T17:00:05Z') }); eq([d.code, s.exports], [0, 2], 'Saturday exports nothing');
});
const stops = (name, o, rx, tries = 3) => it(name, o, async s => {
  const r = await go('run', s); eq([r.code, s.exports, rx.test(r.log) || r.log, s.visits, r.shots > 0], [1, 0, true, tries, true], `${name}: no export, says why, keeps a picture, ${tries} tr${tries > 1 ? 'ies' : 'y'}`);
});
stops('one warehouse missing', { wh: 'RM1-Wholesale' }, /warehouse filter is "RM1-Wholesale"/);
stops('a third warehouse', { wh: 'AD1, BL1 - Retail, RM1-Wholesale' }, /warehouse filter is/);
stops('another filter left on', { filter: true }, /another filter is on: Bin Qty/);
stops('too few rows', { rows: 3999 }, /only 3,999 rows/);
stops('offers another number', { offers: 6400 }, /offers to select 6400/);
stops('only the page got selected', { selects: 50 }, /did not confirm 6455 rows/);
stops('no export action', { actions: ['Delete Bins'] }, /not in the list of actions \(Delete Bins\)/);
stops('signed out', { needSignIn: true }, /signed out of SkuStack/, 1);
it('Export among other actions', { actions: ['Delete Bins', 'Export To Excel', 'Export To Excel (all fields)'] }, async s => { const r = await go('run', s); eq([r.code, s.exports, r.log], [0, 1, 'ok: job 941701, 6,455 rows'], 'only the exact action is clicked'); });
it('a bad load, then a good one', { failFirst: true }, async s => { const r = await go('run', s); eq([r.code, s.visits, s.exports], [0, 2, 1], 'a run that failed before the click is tried again, and exports once'); });
it('no job number', { silent: true }, async s => { const r = await go('run', s); eq([r.code, s.exports, /gave no job number/.test(r.log)], [1, 1, true], 'after the click it never clicks again, even with no answer'); const b = await go('run', s, { dir: r.dir }); eq([b.code, s.exports], [0, 1], 'not even on another start in that slot'); });
it('refused', { refuse: true }, async s => { const r = await go('run', s); eq([r.code, s.exports, /may not run the export/.test(r.log), s.visits], [1, 0, true, 1], 'a refusal is reported and not retried'); });
it('signing in', { needSignIn: true, person: true }, async s => {
  const a = await go('signin', s, { signinMs: 20000 }); eq([a.code, a.log, s.exports], [0, 'signed in; the bins page lists 6,455 rows', 0], 'signin waits for a person, then checks the bins page');
  const n = s.logins, r = await go('run', s, { dir: a.dir }); eq([r.code, s.exports, s.logins - n], [0, 1, 0], 'and the sign-in is still there after Chrome was closed, though its cookie has no end date');
  eq((fs.statSync(path.join(a.dir, 'chrome')).mode & 0o077).toString(8), '0', 'the profile holding the sign-in is readable by this user only');
});
it('nobody signs in', { needSignIn: true }, async s => { const r = await go('signin', s, { signinMs: 3000 }); eq([r.code, r.log], [1, 'nobody signed in'], 'signin gives up'); });

const only = process.env.ONLY; let at = 0; const todo = cases.filter(c => !only || c[0].includes(only));
await Promise.all([0, 1, 2].map(async () => { while (at < todo.length) { const [name, f] = todo[at++]; try { await f(); } catch (e) { failed++; console.log(`  ✗ [${name}] stopped: ${String(e.message).split('\n')[0]}`); } } }));
fs.rmSync(root, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
