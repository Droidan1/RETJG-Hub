/**
 * Bargain Lane — Amazon order emails → RETJG HUB supply budgets
 * ------------------------------------------------------------------
 * Runs in the Google account that RECEIVES Amazon's order emails
 * (bhoward@bargainlane.com).
 *
 * Each run: finds Amazon's order, refund and cancellation emails and sends their
 * text and HTML to the worker's /?action=supply-email-ingest. The WORKER reads them
 * (order number, PO, items and their product links, Grand Total) and puts each order
 * in the budget its PO names. Nothing is parsed here, so a change in Amazon's layout
 * is fixed in worker.js, not in this file.
 *
 * Emails in the Trash are read too: order emails often get deleted right after
 * they arrive, and Gmail keeps them there for 30 days. Spam is never read.
 *
 * SETUP (one time):
 *   1. script.google.com → New project → paste this file.
 *   2. Project Settings → Script Properties → add SNAPSHOT_SECRET (the worker's
 *      secret). It is NOT written in this file: this repo is public.
 *   3. Run `preview` and authorize Gmail when prompted. Check its log: one line
 *      per order, with its total and budget. It writes nothing.
 *   4. Run `backfill` once: every email since FIRST_EMAIL.
 *   5. Run `installTrigger` once. runDaily then runs every 10 minutes.
 *   6. Run `backfillLinks` once: what was bought since LINKS_FROM and each item's
 *      product link, for "Bought before" on a request. It changes no budget.
 *
 * The worker remembers every email by its id, so sending one again changes nothing.
 */

// ─── CONFIG ────────────────────────────────────────────────────────────────
const CONFIG = {
  // Prod. (Staging: https://api-staging.retjghub.com/?action=supply-email-ingest)
  INGEST_URL: 'https://api.retjghub.com/?action=supply-email-ingest',

  // Who the emails come from. order-update@ also sends every shipping notice, so
  // only its cancellations are searched for.
  ORDERS: 'auto-confirm@amazon.com',
  RETURNS: 'return@amazon.com',
  UPDATES: 'order-update@amazon.com',

  // Budgets count orders from here on (Dec 1 2026, midnight Eastern).
  FIRST_EMAIL: '2026-12-01T05:00:00Z',

  // backfillLinks reads order emails from here on.
  LINKS_FROM: '2026-01-01T05:00:00Z',
};

// runDaily reads this many days back, so a trigger that stops for up to a week
// loses nothing; past that, run backfill().
const LOOKBACK_DAYS = 7;

// The worker takes 25 emails a call.
const BATCH = 25;

// No order email for this long fails runDaily, so Apps Script emails you. An order
// goes in every day or two; the auction feed once stopped and nothing said so.
const STALE_DAYS = 21;

// ─── ENTRY POINTS ────────────────────────────────────────────────────────────

/** Install the trigger (run once, manually; re-running replaces it). A run with no
 *  new email sends nothing, so every 10 minutes costs one Gmail search. */
function installTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'runDaily')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('runDaily').timeBased().everyMinutes(10).create();
  Logger.log('Installed trigger: runDaily every 10 minutes');
}

/** Emails from the last LOOKBACK_DAYS that have not been sent yet. */
function runDaily() { _process('daily'); }

/** Every email since FIRST_EMAIL. Run preview() first: this WRITES orders. */
function backfill() { _process('backfill'); }

/** LOG what backfill() would add: each order, its total and its budget. Writes nothing. */
function preview() { _process('preview'); }

/** Every item bought since LINKS_FROM and its product link. Adds no order and moves no budget. Safe to run again. */
function backfillLinks() { _process('links'); }

// ─── WORK ────────────────────────────────────────────────────────────────────

function _process(mode) {
  const props = PropertiesService.getScriptProperties();
  const secret = props.getProperty('SNAPSHOT_SECRET');
  if (!secret) throw new Error('Set the SNAPSHOT_SECRET script property first (Project Settings → Script Properties).');
  const floor = mode === 'links' ? Date.parse(CONFIG.LINKS_FROM)
    : Math.max(Date.parse(CONFIG.FIRST_EMAIL), mode === 'daily' ? Date.now() - LOOKBACK_DAYS * 864e5 : 0);
  // Ids already sent, of the emails still inside the lookback: a short list that
  // never grows. By id, not by time: Gmail can deliver an older email late.
  const done = mode === 'daily' ? JSON.parse(props.getProperty('sentIds') || '[]') : [];
  const emails = _find(floor), sent = emails.filter(m => done.indexOf(m.id) >= 0).map(m => m.id), failures = [];
  const todo = emails.filter(m => done.indexOf(m.id) < 0);

  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    try {
      _post(batch, mode, secret).results.forEach(r => _log(batch.filter(m => m.id === r.id)[0], r));
      batch.forEach(m => sent.push(m.id));
    } catch (err) {
      // Not recorded, so the next run tries it again.
      Logger.log('ERROR: %s', err);
      failures.push(err.message);
    }
  }
  Logger.log('%s: %s emails found, %s sent', mode, emails.length, todo.length);
  // Neither of these reads an order into the budgets, so neither may mark an email as sent.
  if (mode === 'preview' || mode === 'links') { if (failures.length) throw new Error(mode + ' failed: ' + failures.join('; ')); return; }

  const recent = Date.now() - LOOKBACK_DAYS * 864e5;
  props.setProperty('sentIds', JSON.stringify(emails.filter(m => m.sent >= recent && sent.indexOf(m.id) >= 0).map(m => m.id).slice(-300)));
  // The newest ORDER email seen; a refund does not say the order emails still arrive.
  const orders = emails.filter(m => _is(m.from, CONFIG.ORDERS)).map(m => m.sent);
  const newest = Math.max.apply(null, orders.concat(Number(props.getProperty('newestOrder')) || 0));
  if (newest) props.setProperty('newestOrder', String(newest));
  if (mode === 'daily' && newest < Date.now() - STALE_DAYS * 864e5) {
    failures.push('no order email from ' + CONFIG.ORDERS + (newest ? ' since ' + new Date(newest).toISOString() : '') +
      ': check that Amazon still emails this inbox');
  }
  // Thrown last, so every other batch still went; Apps Script reports the failed run.
  if (failures.length) throw new Error('Amazon orders not loaded: ' + failures.join('; '));
}

/** The emails since `floor` (ms), oldest first. */
function _find(floor) {
  const query = 'in:anywhere -in:spam after:' + Math.floor(floor / 1000) + ' (from:' + CONFIG.ORDERS + ' OR from:' + CONFIG.RETURNS +
    ' OR (from:' + CONFIG.UPDATES + ' subject:(canceled OR cancelled OR cancellation)))';
  const out = {};
  for (let start = 0; ; start += 100) {
    const threads = GmailApp.search(query, start, 100);
    // A thread holds every message in it, whoever sent it and whenever: each is checked here.
    threads.forEach(th => th.getMessages().forEach(m => {
      const from = m.getFrom(), sent = m.getDate().getTime();
      if (sent < floor) return;
      const update = _is(from, CONFIG.UPDATES) && /cancel/i.test(m.getSubject());
      if (!update && !_is(from, CONFIG.ORDERS) && !_is(from, CONFIG.RETURNS)) return;
      out[m.getId()] = { id: m.getId(), from: from, subject: m.getSubject(), sent: sent, msg: m };
    }));
    if (threads.length < 100) break;
  }
  return Object.keys(out).map(id => out[id]).sort((a, b) => a.sent - b.sent);
}

/** Is `from` ("Name <address>" or the bare address) exactly this address? */
function _is(from, address) {
  const m = String(from).match(/<([^<>]*)>\s*$/);
  return (m ? m[1] : String(from)).trim().toLowerCase() === address;
}

function _log(email, r) {
  const head = new Date(email.sent).toISOString().slice(0, 10) + '  ' + r.result;
  if (!Array.isArray(r.orders)) {
    Logger.log('%s  %s%s', head, email.subject, r.needs_a_look ? '  NEEDS A LOOK: ' + r.needs_a_look.join('; ') : r.why ? '  ' + r.why
      : r.items ? '  ' + r.links + ' of ' + r.items + ' items have a product link' : '');
    return;
  }
  r.orders.forEach(o => Logger.log('%s  %s  %s  %s%s', head, o.order_number, o.total == null ? 'no total' : '$' + o.total.toFixed(2),
    o.budget || 'no budget', o.needs_a_look ? '  NEEDS A LOOK: ' + o.needs_a_look : ''));
}

// ─── HTTP ─────────────────────────────────────────────────────────────────────

function _post(emails, mode, secret) {
  const res = UrlFetchApp.fetch(CONFIG.INGEST_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'X-Snapshot-Secret': secret },
    payload: JSON.stringify({ preview: mode === 'preview', links_only: mode === 'links', emails: emails.map(m => ({
      id: m.id, from: m.from, subject: m.subject, sent: m.sent, text: m.msg.getPlainBody(), html: m.msg.getBody() })) }),
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error('Ingest HTTP ' + code + ': ' + res.getContentText().slice(0, 300));
  return JSON.parse(res.getContentText());
}
