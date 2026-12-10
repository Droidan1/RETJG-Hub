// index.html's functions share one scope per <script>, and a second `function x()` with the same name
// silently replaces the first: every caller of the first then runs the second. Found 2026-12-04, when the new
// Admin › Page reminders tool declared prLoad() and another page's prLoad() (declared later) won, so the tool
// sat on "Loading…" with no error anywhere. This fails on any name declared twice in one script.
// The same day its element ids met the same fate: another page's id="pr-panel" came first, so getElementById
// wired the new tool's clicks to that page. So it also fails on an id="…" written twice anywhere in the file,
// and (2026-12-10) on a const/let name taken twice in one script, or a window.x assigned twice.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(repo, process.env.INDEX_HTML || 'index.html'), 'utf8');
let pass = 0, fail = 0;
const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
scripts.forEach((src, i) => {
  // Declarations at the script's own top level and one level in (the IIFE most of the page lives in):
  // zero or two spaces of indent, which is how this file writes them.
  const names = [...src.matchAll(/^(?: {2})?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/gm)].map(m => m[1]);
  const seen = new Map();
  for (const n of names) seen.set(n, (seen.get(n) || 0) + 1);
  const dupes = [...seen].filter(([, c]) => c > 1);
  if (dupes.length) { fail++; console.log(`  FAIL: script ${i + 1} declares ${dupes.map(([n, c]) => `${n}() ${c}×`).join(', ')}: the last one silently wins`); }
  else pass++;
  // A const/let at the same levels whose name is taken (by another const/let or a function) is a SyntaxError
  // that stops the WHOLE script, every page with it (2026-12-10: the Show Planner's first cut named a
  // function lpRange, and the Landing page already had a `let lpRange`).
  const vars = [...src.matchAll(/^(?: {2})?(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=/gm)].map(m => m[1]);
  const vSeen = new Map();
  for (const n of [...vars, ...names]) vSeen.set(n, (vSeen.get(n) || 0) + 1);
  const vDupes = [...vSeen].filter(([n, c]) => c > 1 && vars.includes(n));
  if (vDupes.length) { fail++; console.log(`  FAIL: script ${i + 1} declares ${vDupes.map(([n, c]) => `${n} ${c}×`).join(', ')} with const/let: a SyntaxError, so none of the script runs`); }
  else pass++;
  // window.x = … written twice: the later silently replaces the earlier for every inline onclick.
  // ⚠️ KNOWN: navigateToPage is wrapped on purpose (the second assignment calls the first).
  const KNOWN_WIN = new Set(['navigateToPage']);
  const wins = [...src.matchAll(/^\s*window\.([A-Za-z_$][\w$]*)\s*=(?!=)/gm)].map(m => m[1]);
  const wSeen = new Map();
  for (const n of wins) wSeen.set(n, (wSeen.get(n) || 0) + 1);
  const wDupes = [...wSeen].filter(([n, c]) => c > 1 && !KNOWN_WIN.has(n));
  if (wDupes.length) { fail++; console.log(`  FAIL: script ${i + 1} assigns ${wDupes.map(([n, c]) => `window.${n} ${c}×`).join(', ')}: the last one silently wins`); }
  else pass++;
});
if (!scripts.length) { fail++; console.log('  FAIL: no inline scripts found'); }

// Every id="…" literal, in markup and in the page's own templates (a ${…} id is built per row, so it is skipped).
// ⚠️ KNOWN: duplicates already on main on 2026-12-04, left for their own fix; a new one fails.
const KNOWN = new Set(['sr-store', 'ct-legend', 'ct-chart']);
const ids = new Map();
for (const m of html.matchAll(/\sid="([^"$]+)"/g)) ids.set(m[1], (ids.get(m[1]) || 0) + 1);
const dupIds = [...ids].filter(([id, c]) => c > 1 && !KNOWN.has(id));
if (dupIds.length) { fail++; console.log(`  FAIL: ids written more than once: ${dupIds.map(([id, c]) => `${id} ${c}×`).join(', ')} (getElementById finds only the first)`); }
else pass++;
for (const id of KNOWN) if ((ids.get(id) || 0) < 2) console.log(`  note: ${id} is no longer duplicated; take it off KNOWN`);
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
