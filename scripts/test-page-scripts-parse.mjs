// Every inline script in the pages we ship has to parse. One stray quote in index.html's main script stops the whole Hub
// from loading, and no other suite notices: they pull single functions out of the page and never run it. On 2026-12-22 a
// template inside a quoted string did exactly that with all 178 suites green.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const repo = path.resolve(process.argv[2] || '.');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log('  FAIL  ' + m); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parse-'));
// '' when it parses, else the first lines of what node says.
function parseError(code, module) {
  const f = path.join(dir, module ? 's.mjs' : 's.js'); fs.writeFileSync(f, code);
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  return r.status === 0 ? '' : r.stderr.split('\n').slice(0, 5).join('\n').slice(0, 600);
}
const inline = html => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(m => !/\bsrc\s*=/i.test(m[1]) && !/\btype\s*=\s*["']?(application\/|importmap|text\/template)/i.test(m[1]))
  .map(m => ({ code: m[2], module: /\btype\s*=\s*["']?module/i.test(m[1]), line: html.slice(0, m.index).split('\n').length }));

ok(!!parseError("const a = `${1 ? `x` : '<i>${f('y')}</i>'}`;") && !parseError('const a = `${1 ? `x` : `<i>${f("y")}</i>`}`;'), 'the check itself tells the 2026-12-22 mistake from its fix');
const html = fs.readFileSync(path.join(repo, 'index.html'), 'utf8'), scripts = inline(html);
ok(scripts.length >= 5 && scripts.some(s => s.code.length > 500000), `index.html: found its inline scripts (${scripts.length}), the main one included`);
for (const s of scripts) { const e = parseError(s.code, s.module); ok(!e, `index.html: the script at line ${s.line} parses${e ? '\n' + e : ''}`); }
{ const e = parseError(fs.readFileSync(path.join(repo, 'sw.js'), 'utf8')); ok(!e, `sw.js parses${e ? '\n' + e : ''}`); }
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
