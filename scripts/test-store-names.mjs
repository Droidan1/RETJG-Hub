// One name per store, everywhere (Hub design review, 2026-12-09).
//
// The Hub spells its store names in a dozen maps (SR_LABELS, SHORT_LABEL, WRS_STORE_NAMES,
// DR_STORES, BD_LABELS, IR_LABELS, MOS_LABELS, … and STORE_LABELS in worker.js), so a rename
// that misses one shows a store under two names. This reads every `BLn → 'Name'` pair in both
// files and fails if a code has two names. It also pins what the review fixed:
//   - Labor showed "BL1/6": the labor Sheet's tab pair, whose second number meant nothing on
//     screen. Labor now shows the Hub's own code (Brian, 2026-12-09).
//   - Marketing showed the Meta tag "Indianapolis" for Indy East. The tag stays the key (it is
//     what the worker matches in campaign names); the name comes from WRS_STORE_NAMES.
import fs from 'node:fs';
import path from 'node:path';

const repo = process.argv[2] || '.';
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
const worker = fs.readFileSync(path.join(repo, 'worker.js'), 'utf8');
let pass = 0, fail = 0;
const check = (ok, name) => { if (ok) { pass++; console.log(`  PASS  ${name}`); } else { fail++; console.log(`  FAIL  ${name}`); } };

// 🔑 WHATNOT_LOCATION is Whatnot's own location label (BL1's Whatnot account is set up as "Fort
// Wayne"), printed on the Live Sales recap PDF. It is not the Hub's name for the store, so it is
// left out here — and listed under Found in the 2026-12-09 report for Brian to decide.
const pairs = new Map();
for (const [file, src] of [['index.html', html], ['worker.js', worker]]) {
  src.split('\n').forEach((line, i) => {
    if (/WHATNOT_LOCATION\s*=/.test(line)) return;
    for (const m of line.matchAll(/\[?['"]?(BL\d+)['"]?\s*[:,]\s*['"]([A-Z][A-Za-z ]+)['"]/g)) {
      const k = m[1], v = m[2].trim();
      if (!pairs.has(k)) pairs.set(k, new Map());
      if (!pairs.get(k).has(v)) pairs.get(k).set(v, `${file}:${i + 1}`);
    }
  });
}
check(pairs.size >= 7, `found the store name maps (${pairs.size} stores)`);
for (const [code, names] of [...pairs].sort()) {
  const all = [...names].map(([n, at]) => `${n} (${at})`).join(', ');
  check(names.size === 1, `${code} has one name everywhere: ${all}`);
}

// Labor: [name, code], and the code is the key itself.
const lab = html.match(/const LABOR_NAMES = (\{[\s\S]*?\n  \});/);
check(!!lab, 'LABOR_NAMES found');
if (lab) {
  const LABOR_NAMES = Function(`return (${lab[1]})`)();
  for (const [k, [name, code]] of Object.entries(LABOR_NAMES)) {
    check(code === k, `Labor shows ${k} as "${code}", the Hub's own code`);
    check(names(k) === name, `Labor names ${k} "${name}", as the rest of the Hub does`);
  }
}
function names(code) { const m = pairs.get(code); return m && m.size === 1 ? [...m.keys()][0] : null; }

// Marketing: the display rule, run on the page's own literals.
const lit = (re) => { const m = html.match(re); return m && Function(`return (${m[1]})`)(); };
const MK_STORES = lit(/const MK_STORES = (\[[^\]]*\]);/);
const MK_STORE_CODES = lit(/const MK_STORE_CODES = (\{[\s\S]*?\});/);
const WRS_STORE_NAMES = lit(/const WRS_STORE_NAMES = (\{[^}]*\});/);
const fn = html.match(/const mkStoreName = (s => [^\n]*);/);
check(MK_STORES && MK_STORE_CODES && WRS_STORE_NAMES && fn, 'Marketing roster, its codes and mkStoreName found');
if (MK_STORES && MK_STORE_CODES && WRS_STORE_NAMES && fn) {
  const mkStoreName = Function('MK_STORE_CODES', 'WRS_STORE_NAMES', `return (${fn[1]})`)(MK_STORE_CODES, WRS_STORE_NAMES);
  check(mkStoreName('Indianapolis') === 'Indy East', `Marketing shows the "Indianapolis" tag as "${mkStoreName('Indianapolis')}"`);
  check(mkStoreName('Coliseum/Dupont') === 'Coliseum/Dupont', 'Coliseum/Dupont stays one market under its own name (Brian, 2026-12-09)');
  for (const s of MK_STORES) {
    check(Array.isArray(MK_STORE_CODES[s]) && MK_STORE_CODES[s].every(c => pairs.has(c)), `Marketing's "${s}" says which Hub stores it covers (${MK_STORE_CODES[s]})`);
    const codes = MK_STORE_CODES[s] || [];
    if (codes.length === 1) check(mkStoreName(s) === names(codes[0]), `Marketing's "${s}" reads "${mkStoreName(s)}", the Hub's name for ${codes[0]}`);
  }
  check(!/'Holland'/.test(html.match(/function mkRenderChips[\s\S]*?\n  \}/)?.[0] || ''),
        'the Holland chip rule is CLOSED_STORES, not a hard-coded name');
}

console.log(`\nstore names: ${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
