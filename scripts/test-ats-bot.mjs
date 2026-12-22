// The ATS export bot's clock and its Mac setup (ats-bot/). What it does in the browser: scripts/browser-ats-bot.mjs.
//   - It only runs on weekdays, at 12 PM and 8 PM Eastern, whatever the Mac's own clock or a late wake-up says.
//   - Setup schedules exactly those ten starts a week, and uninstall leaves nothing behind.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const repo = path.resolve(process.argv[2] || '.');
const { slotAt, main } = await import(path.join(repo, 'ats-bot/bot.mjs'));
let pass = 0, fail = 0;
const eq = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x === y) { pass++; console.log('  PASS  ' + m); } else { fail++; console.log(`  FAIL  ${m}\n        got  ${x}\n        want ${y}`); } };
const at = s => slotAt(new Date(s));

eq([at('2026-12-22T17:00:03Z'), at('2026-12-23T01:00:03Z')], ['2026-12-22 12', '2026-12-22 20'], 'Tuesday 12 PM and 8 PM Eastern (8 PM is already Wednesday in UTC)');
eq([at('2026-12-22T16:59:59Z'), at('2026-12-22T18:29:59Z'), at('2026-12-22T18:30:00Z'), at('2026-12-22T23:00:00Z')], [null, '2026-12-22 12', null, null], 'a slot is its first 90 minutes');
eq(['2026-12-26T17:00:00Z', '2026-12-27T01:00:00Z', '2026-12-27T17:00:00Z', '2026-12-28T01:00:00Z'].map(at), [null, null, null, null], 'never on a Saturday or a Sunday, day or evening');
eq([at('2026-12-26T01:00:00Z'), at('2026-12-26T17:10:00Z'), at('2026-12-28T17:00:00Z')], ['2026-12-25 20', null, '2026-12-28 12'], 'Friday evening runs; missed and woken on Saturday it does not; Monday runs');
eq([at('2026-07-14T16:00:00Z'), at('2026-07-14T17:30:00Z'), at('2026-07-15T00:15:00Z')], ['2026-07-14 12', null, '2026-07-14 20'], 'in summer the same hours by the Eastern clock');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atsbot-'));
const quick = { site: 'http://127.0.0.1:9', headless: true, print: () => {}, wait: async () => {}, timeout: 1000 };
{ // A scheduled start outside a slot opens no browser and exports nothing.
  const dir = path.join(tmp, 'bot'), code = await main('run', { dir, now: () => new Date('2026-12-26T17:00:00Z'), ...quick });
  eq([code, fs.existsSync(path.join(dir, 'chrome')), /not a weekday 12 PM or 8 PM slot/.test(fs.readFileSync(path.join(dir, 'logs/bot.log'), 'utf8'))], [0, false, true], 'a Saturday start ends at once, without opening Chrome');
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ slot: '2026-12-22 12' }));
  eq([await main('run', { dir, now: () => new Date('2026-12-22T17:20:00Z'), ...quick }), fs.existsSync(path.join(dir, 'chrome'))], [0, false], 'a slot already exported is not exported again');
}
if (process.platform === 'darwin' && fs.existsSync('/Applications/Google Chrome.app')) {
  const home = path.join(tmp, 'home'), calls = path.join(tmp, 'calls'), stub = path.join(tmp, 'stub'); fs.mkdirSync(home);
  fs.writeFileSync(stub, `#!/bin/sh\necho "$@" >> "${calls}"\n`, { mode: 0o755 });
  const sh = (...a) => spawnSync('bash', [path.join(repo, 'ats-bot/setup.sh'), ...a], { encoding: 'utf8', env: { ...process.env, HOME: home, TZ: 'America/New_York', ATS_BOT_LAUNCHCTL: stub, ATS_BOT_NPM: stub } });
  const r = sh(), plist = path.join(home, 'Library/LaunchAgents/com.retjghub.ats-export-bot.plist');
  eq([r.status, fs.existsSync(path.join(home, 'ats-bot/bot.mjs')), spawnSync('plutil', ['-lint', plist]).status], [0, true, 0], 'setup copies the bot and writes a schedule macOS accepts' + (r.status ? ': ' + r.stderr : ''));
  const p = JSON.parse(spawnSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }).stdout);
  eq(p.StartCalendarInterval.map(s => `${s.Weekday}-${s.Hour}:${s.Minute}`), [1, 2, 3, 4, 5].flatMap(d => [`${d}-12:0`, `${d}-20:0`]), 'ten starts a week: Monday to Friday, 12 PM and 8 PM');
  eq([p.ProgramArguments[0], p.ProgramArguments.at(-1), p.RunAtLoad ?? null], ['/usr/bin/caffeinate', 'run', null], 'it keeps the Mac awake while it runs, and installing it starts nothing');
  eq(/bootstrap gui\/\d+ .*ats-export-bot\.plist/.test(fs.readFileSync(calls, 'utf8')), true, 'and the schedule is switched on');
  fs.writeFileSync(path.join(home, 'keep.txt'), 'x'); const u = sh('uninstall');
  eq([u.status, fs.existsSync(path.join(home, 'ats-bot')), fs.existsSync(plist), fs.existsSync(path.join(home, 'keep.txt'))], [0, false, false, true], 'uninstall removes the bot, its sign-in and the schedule, and nothing else');
  const tz = spawnSync('bash', [path.join(repo, 'ats-bot/setup.sh')], { encoding: 'utf8', env: { ...process.env, HOME: home, TZ: 'America/Denver', ATS_BOT_LAUNCHCTL: stub, ATS_BOT_NPM: stub } });
  eq([tz.status, /not on Eastern time/.test(tz.stderr), fs.existsSync(plist)], [1, true, false], 'a Mac on another time zone is refused');
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
