// Regression suite for escapeHtml hardening, safeHttpUrl validation,
// and delegated click handlers (replacing inline onclick interpolation).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, applyMigrationAlters, ctx, req, blockNetwork } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  PASS  ' + msg); }
  else { failed++; console.error('  FAIL  ' + msg); }
}
function eq(a, b, msg) {
  ok(a === b, `${msg} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}

function extractFunction(src, signature) {
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`Could not find ${signature}`);
  const braceStart = src.indexOf('{', start);
  let depth = 0;
  let inSingle = false, inDouble = false, inTpl = false, inRegex = false, inLineComment = false, inBlockComment = false, escaped = false;
  let prevNonWs = '';
  for (let i = braceStart; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (escaped) { escaped = false; continue; }
    if (ch === '\\' && (inSingle || inDouble || inTpl || inRegex)) { escaped = true; continue; }
    if (inRegex) {
      if (ch === '/') inRegex = false;
      continue;
    }
    if (!inSingle && !inDouble && !inTpl) {
      if (ch === '/' && next === '/') { inLineComment = true; i++; continue; }
      if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
      if (ch === '/' && '(,=:[!&|?;{}\n'.includes(prevNonWs)) { inRegex = true; continue; }
    }
    if (!inDouble && !inTpl && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && !inTpl && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '`') { inTpl = !inTpl; continue; }
    if (inSingle || inDouble || inTpl) continue;
    if (!/\s/.test(ch)) prevNonWs = ch;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`Unterminated function ${signature}`);
}

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseAttributes(tagHtml) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const body = tagHtml.replace(/^<\w+/, '').replace(/\/?>$/, '');
  let m;
  while ((m = re.exec(body)) !== null) {
    const name = m[1].toLowerCase();
    const rawVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    attrs[name] = decodeEntities(rawVal);
  }
  return attrs;
}

console.log('escapeHtml & onclick hardening');

// ── 1. escapeHtml, safeHttpUrl, fbcEsc unit checks ──────────────────────────
const escapeHtmlSrc = extractFunction(html, 'function escapeHtml(str)');
const safeHttpUrlSrc = extractFunction(html, 'function safeHttpUrl(raw)');
const fbcEscSrc = extractFunction(html, 'function fbcEsc(s)');

const { escapeHtml, safeHttpUrl, fbcEsc } = new Function(
  `${escapeHtmlSrc}\n${safeHttpUrlSrc}\n${fbcEscSrc}\nreturn { escapeHtml, safeHttpUrl, fbcEsc };`
)();

eq(
  escapeHtml('Test" \' <&>'),
  'Test&quot; &#39; &lt;&amp;&gt;',
  'escapeHtml encodes &, <, >, ", and \' into HTML entities'
);
eq(escapeHtml(null), '', 'escapeHtml(null) returns empty string');
eq(escapeHtml(undefined), '', 'escapeHtml(undefined) returns empty string');
eq(
  fbcEsc('Test" \' <&>'),
  'Test&quot; &#39; &lt;&amp;&gt;',
  'fbcEsc delegates to hardened escapeHtml and escapes quotes'
);

eq(safeHttpUrl('https://www.ebay.com/itm/12345'), 'https://www.ebay.com/itm/12345', 'safeHttpUrl accepts https:');
eq(safeHttpUrl('http://example.com/path?a=1&b=2'), 'http://example.com/path?a=1&b=2', 'safeHttpUrl accepts http:');
eq(safeHttpUrl('javascript:alert(1)'), '', 'safeHttpUrl rejects javascript: URLs');
eq(safeHttpUrl('  JAVASCRIPT:alert(1)'), '', 'safeHttpUrl rejects uppercase/padded javascript: URLs');
eq(safeHttpUrl('data:text/html,<script>alert(1)</script>'), '', 'safeHttpUrl rejects data: URLs');
eq(safeHttpUrl('vbscript:msgbox(1)'), '', 'safeHttpUrl rejects vbscript: URLs');
eq(safeHttpUrl('//evil.example/path'), '', 'safeHttpUrl rejects protocol-relative URLs');
eq(safeHttpUrl(''), '', 'safeHttpUrl rejects empty strings');
eq(safeHttpUrl(null), '', 'safeHttpUrl rejects non-strings');

// ── 2. Proof check: associate-save -> list-users -> renderAssociates ────────
blockNetwork();
const worker = await loadWorker(repo);
const { db, env } = makeEnv(repo);
db.exec(fs.readFileSync(path.join(repo, 'migration-058.sql'), 'utf8'));
applyMigrationAlters(db, repo);
env.PIN_PEPPER = 'test-pepper-not-the-real-one';

const call = (url, opts = {}) => worker.fetch(req(url, opts), opts.env || env, ctx);
const markerName = 'Test" data-canary="1';

const saveRes = await call('/?action=associate-save', {
  user: 'u-admin',
  method: 'POST',
  body: { name: markerName, pin: '482917', stores: ['BL1'], pages: {} },
});
const saveJson = await saveRes.json();
eq(saveRes.status, 200, 'associate-save accepts admin submission with quote-containing name');
ok(!!saveJson.id, 'associate-save returns new associate id');

const listRes = await call('/?action=list-users', { user: 'u-su' });
const listJson = await listRes.json();
eq(listRes.status, 200, 'list-users succeeds for superuser');
const assoc = (listJson.users || []).find(u => u.id === saveJson.id);
ok(!!assoc, 'superuser list-users locates the saved associate');
eq(assoc.name, markerName, 'saved associate name is preserved verbatim');

const escapedName = escapeHtml(assoc.name || assoc.email);
ok(escapedName.includes('&quot;') && !escapedName.includes('"'), 'escapeHtml escapes double quotes in associate name');

// Evaluate real renderAssociates from index.html
const renderAssociatesSrc = extractFunction(html, 'function renderAssociates()');
const listeners = {};
const tbMock = {
  innerHTML: '',
  addEventListener(type, fn) { listeners[type] = fn; },
};
const deleteCalls = [];
const renderAssociates = new Function(
  'usersData', 'el', 'storeName', 'escapeHtml', 'GRANTABLE_PAGES',
  'ASSOC_PILL', 'assocAgo', 'currentUser', 'deleteUser', 'openAssocReveal', 'openAssociateModal',
  `${renderAssociatesSrc}\nreturn renderAssociates;`
)(
  [assoc],
  (id) => (id === 'assoc-tbody' ? tbMock : null),
  (c) => c,
  escapeHtml,
  [],
  (_color, text) => `<span>${text}</span>`,
  () => '1m ago',
  { id: 'u-su', role: 'superuser' },
  (id, label) => { deleteCalls.push({ id, label }); },
  () => {},
  () => {}
);
renderAssociates();

const deleteBtnMatch = tbMock.innerHTML.match(/<button\b[^>]*data-assoc-action="delete"[^>]*>/);
ok(!!deleteBtnMatch, 'Associates table renders delete <button> with data-assoc-action="delete"');
const deleteBtnTag = deleteBtnMatch ? deleteBtnMatch[0] : '';
const deleteBtnAttrs = parseAttributes(deleteBtnTag);
ok(!('data-canary' in deleteBtnAttrs), 'no standalone data-canary attribute exists on Associates delete <button>');
ok(!('onclick' in deleteBtnAttrs), 'Associates delete <button> has no inline onclick attribute');
eq(deleteBtnAttrs['data-user-id'], assoc.id, 'Associates delete <button> stores exact user id in data-user-id');
eq(deleteBtnAttrs['data-user-label'], markerName, 'Associates delete <button> stores exact associate name in data-user-label');

// Simulate delegated click on the delete button
ok(typeof listeners.click === 'function', 'renderAssociates registers delegated click listener on #assoc-tbody');
const fakeBtn = {
  dataset: {
    assocAction: deleteBtnAttrs['data-assoc-action'],
    userId: deleteBtnAttrs['data-user-id'],
    userLabel: deleteBtnAttrs['data-user-label'],
  },
  closest(sel) { return sel === '[data-assoc-action]' ? this : null; },
};
listeners.click({ target: fakeBtn });
eq(deleteCalls.length, 1, 'clicking Associates delete button invokes deleteUser once');
eq(deleteCalls[0].id, assoc.id, 'deleteUser receives exact associate id');
eq(deleteCalls[0].label, markerName, 'deleteUser receives literal string Test" data-canary="1');

// ── 3. External href validation in eBay Cases, Facebook Comments, Content Studio ──
const ebCaseRowSrc = extractFunction(html, 'function ebCaseRow(c, kind)');
const ebCaseRow = new Function(
  'ebHoursLeft', 'ebUrgency', 'ebComment', 'ebHumanCode', 'ebFmtWhen', 'fmtDollar', 'escapeHtml', 'safeHttpUrl',
  `${ebCaseRowSrc}\nreturn ebCaseRow;`
)(
  () => 24,
  () => ({ cls: '', label: 'Open' }),
  () => '',
  (v) => v || '—',
  () => 'now',
  (n) => `$${n}`,
  escapeHtml,
  safeHttpUrl
);

const ebEvil = ebCaseRow({ case_id: 'C-1', ebay_url: 'javascript:alert(1)', title: 'Bad link' }, 'open');
ok(!/href="/i.test(ebEvil), 'eBay Cases omits href when ebay_url uses javascript: scheme');
const ebGood = ebCaseRow({ case_id: 'C-2', ebay_url: 'https://www.ebay.com/itm/999', title: 'Good link' }, 'open');
ok(ebGood.includes('href="https://www.ebay.com/itm/999"'), 'eBay Cases renders https: ebay_url');

const fbcRenderListSrc = extractFunction(html, 'function fbcRenderList()');
const fbcListEl = { innerHTML: '', addEventListener() {} };
const fbcState = {
  comments: [
    { comment_id: 'c"1', status: 'replied', post_url: 'javascript:alert(1)', author_name: 'A', store: 'BL1', message: 'Hi', draft_reply: 'Ok' },
    { comment_id: 'c2', status: 'replied', post_url: 'https://facebook.com/post/123', author_name: 'B', store: 'BL1', message: 'Hi', draft_reply: 'Ok' },
    { comment_id: "c'3\"x", status: 'open', author_name: 'C', store: 'BL1', message: 'Need reply', draft_reply: '' },
  ],
};
const fbcRenderList = new Function(
  'el', 'fbcState', 'fbcLastRefresh', 'fbcEsc', 'safeHttpUrl', 'fbcStoreLabel',
  'fbcDraft', 'fbcSend', 'fbcIgnore',
  `${fbcRenderListSrc}\nreturn fbcRenderList;`
)(
  (id) => (id === 'fbc-list' ? fbcListEl : null),
  fbcState,
  null,
  fbcEsc,
  safeHttpUrl,
  (s) => s,
  () => {}, () => {}, () => {}
);
fbcRenderList();
ok(!fbcListEl.innerHTML.includes('javascript:'), 'Facebook Comments omits javascript: post_url');
ok(fbcListEl.innerHTML.includes('href="https://facebook.com/post/123"'), 'Facebook Comments renders https: post_url');
ok(!fbcListEl.innerHTML.includes('onclick="fbc'), 'Facebook Comments action buttons use data-* instead of inline onclick');

const ctPipelineCardSrc = extractFunction(html, 'function ctPipelineCard(dr, kind)');
const ctPipelineCard = new Function(
  'WORKER_BASE', 'escapeHtml', 'safeHttpUrl', 'ctStoreLabel', 'ctPhotoRoom', 'ctFmtSchedTime', 'ctMmss', 'CT_GOOGLE_STORES',
  `${ctPipelineCardSrc}\nreturn ctPipelineCard;`
)(
  'https://api.example.com',
  escapeHtml,
  safeHttpUrl,
  (s) => s,
  () => 10,
  () => 'now',
  () => '0:10',
  []
);
const ctEvil = ctPipelineCard({ id: 1, store: 'BL1', post_url: 'javascript:alert(1)', google_url: 'data:text/html,hi' }, 'published');
ok(!/href="/i.test(ctEvil), 'Content Studio omits non-HTTP(S) post_url and google_url');
const ctGood = ctPipelineCard({ id: 2, store: 'BL1', post_url: 'https://facebook.com/p/1', google_url: 'https://g.co/p/1' }, 'published');
ok(ctGood.includes('href="https://facebook.com/p/1"') && ctGood.includes('href="https://g.co/p/1"'), 'Content Studio renders https: post_url and google_url');

// ── 4. Static checks: no remaining inline onclick interpolation at hardened sites ──
const forbiddenPatterns = [
  ['Users/Associates deleteUser onclick', /onclick="deleteUser\(/],
  ['Users resendInvite onclick', /onclick="resendInvite\(/],
  ['eBay Cases ebSetAccount onclick', /onclick="ebSetAccount\(/],
  ['Facebook Comments fbcDraft/fbcSend/fbcIgnore onclick', /onclick="fbc(?:Draft|Send|Ignore)\(/],
  ['T13 toggleT13L2 onclick', /onclick="toggleT13L2\(/],
  ['WRS toggleL2Expansion onclick', /onclick="toggleL2Expansion\(/],
  ['Opportunity Buys obOpenDetail/obEditOpen/obSetClosed/obDelete/obReplaceManifest/obToggleRow onclick', /onclick="(?:event\.stopPropagation\(\);\s*)?ob(?:OpenDetail|EditOpen|SetClosed|Delete|ReplaceManifest|ToggleRow)\(/],
  ['Sale Schedule cancelSaleSchedule/removeSaleSchedule onclick', /onclick="(?:cancel|remove)SaleSchedule\(/],
  ['Redundant escapeHtml(...).replace(/"/g workaround', /escapeHtml\([^)]*\)\.replace\(\/"\/g/],
];
for (const [label, re] of forbiddenPatterns) {
  ok(!re.test(html), `no ${label} remains in index.html`);
}

// ── 5. Pop-ups show their message as plain text, so escaping it first shows the codes ──
// _uiDialog writes the message with textContent: an escaped one reads "Couldn&#39;t save".
const popups = html.match(/\bui(?:Alert|Confirm|Prompt|Choose)\([^\n]*/g) || [];
ok(popups.length > 50, `found the pop-up calls (${popups.length})`);
const escapedPopups = popups.filter(c => /\b(?:escapeHtml|\w+Esc|srAttr)\(/.test(c));
ok(escapedPopups.length === 0, `no pop-up message is HTML-escaped (${JSON.stringify(escapedPopups)})`);

// ── 6. Problem Reports still name a tap on a control that lost its inline onclick ──
// A step is labelled by a data-* name, an id, or the function in the onclick; a row is noticed by its onclick. Without
// one of those a report says "button in #users-tbody", and a tap on a row is not recorded at all. The page's real code runs.
const recAt = html.indexOf('var CONTROL = '), recEnd = html.indexOf("document.addEventListener('click'", recAt);
ok(recAt > 0 && recEnd > recAt, 'found the tap recorder');
const { tapLabel, ROW } = new Function('maskDigits', 'document', `${html.slice(recAt, recEnd)}\nreturn { tapLabel, ROW };`)(
  s => String(s).replace(/\d/g, '#'), { documentElement: null });
const label = (attrs) => tapLabel({ id: '', tagName: 'BUTTON', parentElement: null, getAttribute: k => (k in attrs ? attrs[k] : null) });
const named = [...new Set([...html.matchAll(/\b(data-(?:user|assoc|fbc|ob|sched)-action)="([a-z-]+)"/g)].map(m => `${m[1]}=${m[2]}`))];
ok(named.length >= 16, `found the converted buttons (${named.length})`);
for (const n of [...named, 'data-t13-kind=units', 'data-wrs-toggle-l2=1']) {
  const [k, v] = n.split('=');
  eq(label({ [k]: v }), n, `a tap on ${n} is named in a report`);
}
eq(label({ 'data-user-label': "Dee O'Neil", 'data-user-email': 'dee@example.test' }), 'button in page', 'a name or an email is never the label');
for (const row of ['data-ob-open', 'data-ob-toggle', 'data-eb-acct']) {
  ok(html.includes(`${row}="`) && ROW.includes(`[${row}]`), `a tap on a [${row}] row is recorded`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
