// ?action=hourly logs what Clover said when the fetch fails (Brian, 2026-12-15).
//
// WHAT THIS PROTECTS. On 2026-12-11 the hourly chart's endpoint answered 305 × 500 "Hourly fetch failed" over about
// two hours, and nothing reached Workers Logs: Clover's HTTP 406 had to be inferred from the refund reads' warnings
// in the same window. Driven through worker.fetch with a Clover that answers 406 (not retried, so the test is fast):
//   1. the response is unchanged: 500, "Hourly fetch failed", the Clover error in `detail`;
//   2. console.error carries [hourly], the store, the date and Clover's status.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadWorker, makeEnv, req } from './lib/worker-harness.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('  FAIL: ' + m); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), `${m} — expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);

const worker = await loadWorker(process.argv[2] || repo);
const { env } = makeEnv(process.argv[2] || repo);
env.BL1_MERCHANT_ID = 'M1';
env.BL1_API_TOKEN = 'clover-token-bl1';
const D = '2026-12-11';

globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  if (!url.hostname.endsWith('clover.com')) throw new Error('unexpected outbound fetch: ' + url.href.slice(0, 120));
  return new Response('Not Acceptable', { status: 406 });
};

const logged = [], consoleError = console.error;
console.error = (...a) => logged.push(a.join(' '));
let r, body;
try {
  r = await worker.fetch(req(`/?action=hourly&store=BL1&date=${D}`, { user: 'u-su' }), env, {});
  body = await r.json();
} finally {
  console.error = consoleError;
}

eq([r.status, body.error], [500, 'Hourly fetch failed'], 'a Clover 406: the response is unchanged (500, Hourly fetch failed)');
ok(/HTTP 406/.test(body.detail || ''), `…with Clover's status in detail — "${body.detail}"`);
const line = logged.find(l => l.startsWith('[hourly]'));
ok(!!line, `the failure is logged under [hourly] — got ${JSON.stringify(logged)}`);
ok(!!line && line.includes('BL1') && line.includes(D), `…naming the store and the date — "${line}"`);
ok(!!line && /HTTP 406/.test(line), '…and what Clover answered');

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
