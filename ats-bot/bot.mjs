// Runs SkuStack's all-bins export (Bins › Product Warehouse Bins › Export To Excel) from its own Chrome window, so the Hub's
// ATS page has fresh numbers at 12 PM and 8 PM. Temporary: Sellercloud's API can read this export but not start it.
// Plan: docs/plans/ats-export-bot.md. The Hub picks the job up by itself (worker.js syncAts); nothing is sent to it from here.
//
//   node bot.mjs signin     open the window so a person can sign in to SkuStack (nothing here sees or stores a password)
//   node bot.mjs practice   do everything except the export click
//   node bot.mjs now        one real export, now
//   node bot.mjs run        what the schedule runs: weekdays only, within 90 minutes of a slot, one export per slot
//
// It checks before it clicks, and it clicks Export once. A run that fails before the click may be tried again; after the
// click it never is, whatever the page says.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { pathToFileURL } from 'node:url';

export const SITE = 'https://jay.skustack.com', PAGE = '/bins/manage-product-warehouse-bins', QUERY = '?WarehouseIds=114,145';
export const WAREHOUSES = ['AD1', 'RM1-Wholesale'], MIN_ROWS = 4000, ACTION = 'Export To Excel';
export const SLOTS = [12, 20], LATE_MIN = 90;   // Eastern hours; a Mac that wakes later than this skips the slot
const TRIES = 3, WAIT_MIN = 10, KEEP_SHOTS = 10;

const num = s => Number(String(s).replace(/,/g, ''));
export function eastern(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
  return { day: p.weekday, date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, text: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ET` };
}
// The slot a scheduled run belongs to ("2026-12-22 12"), or null. macOS runs a missed start when the Mac next wakes, so a
// Friday evening slot can fire on Saturday: the clock is checked here, not only in the schedule.
export function slotAt(now = new Date()) {
  const t = eastern(now);
  if (t.day === 'Sat' || t.day === 'Sun') return null;
  const h = SLOTS.find(s => { const late = (t.hour - s) * 60 + t.minute; return late >= 0 && late < LATE_MIN; });
  return h == null ? null : `${t.date} ${h}`;
}

export class BotError extends Error { constructor(message, extra = {}) { super(message); Object.assign(this, extra); } }
const jobsOn = page => page.evaluate(() => [...document.body.textContent.matchAll(/Job\s*#\s*(\d+)/g)].map(m => m[1]));

// Waits for the grid. Anything else SkuStack shows instead (its sign-in page, usually) is "signed out".
async function openGrid(page, site, timeout) {
  await page.goto(site + PAGE + QUERY, { waitUntil: 'domcontentloaded', timeout });
  const end = Date.now() + timeout;
  for (;;) {
    const s = await page.evaluate(() => ({ text: document.querySelector('#grid-header-results-summary')?.textContent.trim() || '', login: [...document.querySelectorAll('input[type=password]')].some(e => e.offsetParent), at: location.origin + location.pathname })).catch(() => null);
    if (s && s.login) throw new BotError(`signed out of SkuStack (it shows a sign-in page at ${s.at}). Run: node bot.mjs signin`, { signedOut: true });
    const m = s && s.at === site + PAGE && s.text.match(/^([\d,]+) results?$/);
    if (m && num(m[1]) > 0) return num(m[1]);
    if (Date.now() > end) throw new BotError(s && s.at !== site + PAGE ? `SkuStack opened ${s.at} instead of the bins page; it may be signed out` : `the list of bins did not load (it says "${s ? s.text : 'nothing'}")`, { signedOut: !!s && s.at !== site + PAGE });
    await page.waitForTimeout(500);
  }
}

export async function exportOnce(page, { site = SITE, practice = false, minRows = MIN_ROWS, timeout = 60000, step = 15000, beforeClick = () => {} } = {}) {
  const rows = await openGrid(page, site, timeout);
  // Exactly the two warehouses, and no other filter: a filter left on would export part of the stock as if it were all of it.
  const filters = await page.evaluate(() => [...document.querySelectorAll('button.btn-applied')].filter(b => b.offsetParent).map(b => [b.id, b.textContent.trim().replace(/\s+/g, ' ')]));
  const wh = (filters.find(f => f[0] === 'fbtnddlWarehouse') || [])[1] || '', have = wh.replace(/^Warehouse\s*/, '').split(',').map(s => s.trim()).filter(Boolean).sort();
  if (have.join() !== [...WAREHOUSES].sort().join()) throw new BotError(`the warehouse filter is "${have.join(', ') || 'empty'}", not ${WAREHOUSES.join(' and ')}`);
  if (filters.length !== 1) throw new BotError(`another filter is on: ${filters.filter(f => f[0] !== 'fbtnddlWarehouse').map(f => f[1]).join('; ')}`);
  if (rows < minRows) throw new BotError(`only ${rows.toLocaleString('en-US')} rows are listed; at least ${minRows.toLocaleString('en-US')} were expected`);

  const seen = async (sel, what) => { const l = page.locator(sel).filter({ visible: true }).first(); await l.waitFor({ timeout: step }).catch(() => { throw new BotError(`${what} did not appear`); }); return l; };
  await (await seen('#check-all', 'the tick box for every row')).click();
  const all = await seen('#select-all-btn', '"Select all items"'), offered = num(((await all.textContent()).match(/([\d,]+)\s+items/) || [])[1]);
  if (offered !== rows) throw new BotError(`the page lists ${rows} rows but offers to select ${offered}`);
  await all.click();
  const picked = page.locator('.manage-entity-slected-items').filter({ hasText: new RegExp(`^\\s*${rows.toLocaleString('en-US')} selected\\s*$`), visible: true });
  await picked.first().waitFor({ timeout: step }).catch(() => { throw new BotError(`the page did not confirm ${rows} rows selected`); });
  await (await seen('.manage-entity .action-button-primary', 'the actions button')).click();
  await seen('.manage-entity ul.action-list', 'the list of actions');
  const items = page.locator('.manage-entity ul.action-list li:not(.action-list-section-title) a').filter({ visible: true });
  const names = (await items.allTextContents()).map(s => s.replace(/☆|★/g, '').trim()), i = names.indexOf(ACTION);
  if (i < 0 || names.lastIndexOf(ACTION) !== i) throw new BotError(`"${ACTION}" is not in the list of actions (${names.join(', ') || 'none'})`);
  if (practice) { await page.keyboard.press('Escape'); return { rows, practice: true }; }

  // The page keeps old notifications, job numbers included: only a number that was not there before is ours.
  const before = new Set(await jobsOn(page));
  await beforeClick();
  await items.nth(i).click().catch(e => { throw new BotError(`the ${ACTION} click failed: ${e.message.split('\n')[0]}`, { clicked: true }); });
  for (const end = Date.now() + timeout; Date.now() < end; await page.waitForTimeout(500)) {
    const job = (await jobsOn(page).catch(() => [])).find(j => !before.has(j));
    if (job) return { rows, job: Number(job) };
    if (await page.getByText(/do not have permission/i).filter({ visible: true }).count().catch(() => 0)) throw new BotError('SkuStack refused: this login may not run the export', { clicked: true });
  }
  throw new BotError('Export To Excel was clicked, but SkuStack gave no job number. Not clicking again', { clicked: true });
}

// ── This Mac: its own Chrome profile, a log, and the last slot done ──────────
export async function openChrome(dir, { headless = false } = {}) {
  const { chromium } = await import('playwright-core');
  const profile = path.join(dir, 'chrome'); fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  // --restore-last-session is Chrome's "Continue where you left off": without it, a sign-in that lasts until the window closes
  // is gone by the next run.
  // The Mac's own keychain protects the saved sign-in, as in everyday Chrome; Playwright would switch that off.
  return chromium.launchPersistentContext(profile, { channel: 'chrome', headless, viewport: { width: 1440, height: 900 }, ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic'], args: ['--restore-last-session', '--hide-crash-restore-bubble'] });
}
// One clean tab: the window comes back with the last run's tabs.
async function freshPage(ctx) { const p = await ctx.newPage(); for (const o of ctx.pages()) if (o !== p) await o.close().catch(() => {}); return p; }

export async function main(mode, { dir = process.env.ATS_BOT_DIR || path.join(os.homedir(), 'ats-bot'), site = SITE, now = () => new Date(), headless = false, print = console.log, wait = ms => new Promise(r => setTimeout(r, ms)), ...opt } = {}) {
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true, mode: 0o700 });
  const say = line => { const s = `${eastern(now()).text}  ${mode}  ${line}`; print(s); fs.appendFileSync(path.join(dir, 'logs', 'bot.log'), s + '\n'); };
  const stateFile = path.join(dir, 'state.json'), state = () => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } };
  if (!['signin', 'practice', 'now', 'run'].includes(mode)) { print('Use: node bot.mjs signin | practice | now | run'); return 2; }
  if (mode === 'signin') {
    const ctx = await openChrome(dir, { headless });
    try {
      const page = await freshPage(ctx); await page.goto(site + PAGE + QUERY, { waitUntil: 'domcontentloaded' }).catch(() => {});
      print('Sign in to SkuStack in the Chrome window that just opened. Waiting up to 15 minutes.');
      for (const end = Date.now() + (opt.signinMs || 15 * 60000); Date.now() < end; await wait(1500)) {
        const open = ctx.pages(); if (!open.length) break;
        for (const p of open) if (await p.evaluate(want => location.origin === want && !!document.querySelector('a[href*="logout" i]'), site).catch(() => false)) {
          const rows = await openGrid(p, site, opt.timeout || 60000).catch(() => 0);
          if (rows) { say(`signed in; the bins page lists ${rows.toLocaleString('en-US')} rows`); return 0; }
        }
      }
      say('nobody signed in'); return 1;
    } finally { await ctx.close().catch(() => {}); }
  }
  const slot = mode === 'run' ? slotAt(now()) : null;
  if (mode === 'run' && !slot) { say('nothing to do: not a weekday 12 PM or 8 PM slot'); return 0; }
  for (let n = 1; n <= (mode === 'run' ? TRIES : 1); n++) {
    if (n > 1) { await wait(WAIT_MIN * 60000); if (slotAt(now()) !== slot) { say('gave up: the slot is over'); return 1; } }
    if (slot && state().slot === slot) { say(`already exported for ${slot}:00`); return 0; }
    let ctx, page;
    try {
      ctx = await openChrome(dir, { headless }); page = await freshPage(ctx);
      const r = await exportOnce(page, { ...opt, site, practice: mode === 'practice', beforeClick: () => { if (slot) fs.writeFileSync(stateFile, JSON.stringify({ slot, clickedAt: now().toISOString() })); } });
      say(r.practice ? `ok: ${r.rows.toLocaleString('en-US')} rows selected and ${ACTION} is there; not clicked` : `ok: job ${r.job}, ${r.rows.toLocaleString('en-US')} rows`);
      return 0;
    } catch (e) {
      say(`FAILED: ${String(e.message).split('\n')[0]}`);
      if (page) await page.screenshot({ path: path.join(dir, 'logs', `failed-${now().toISOString().replace(/[:.]/g, '-')}.png`) }).catch(() => {});
      for (const f of fs.readdirSync(path.join(dir, 'logs')).filter(f => /^failed-.*\.png$/.test(f)).sort().slice(0, -KEEP_SHOTS)) fs.rmSync(path.join(dir, 'logs', f));
      if (e.clicked || e.signedOut) return 1;
    } finally { if (page) await page.goto('about:blank').catch(() => {}); if (ctx) await ctx.close().catch(() => {}); }
  }
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exit(await main(process.argv[2]));
