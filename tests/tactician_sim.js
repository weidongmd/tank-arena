/* 战术家 AI 回归测试：对每个内置示例 AI × 4 图 × 先后手各打一场（45s） */
'use strict';
const fs = require('fs');
const path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox;
const Sample = require('../js/bots.js');

const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const syn = SB.checkSyntax(CODE);
console.log('语法检查:', syn.ok ? 'OK' : syn.message);
if (!syn.ok) process.exit(1);

const TIME_LIMIT = Number(process.env.LIMIT || 45);
const MAPS = (process.env.MAPS || '').trim() ? process.env.MAPS.split(',') : Eng.MAPS.map(m => m.id);

async function play(codeA, nameA, codeB, nameB, mapId) {
  const st = Eng.createMatch({ mapId, timeLimit: TIME_LIMIT, tanks: [{ name: nameA }, { name: nameB }] });
  const hooks = { onError: e => { st._errs = st._errs || []; st._errs.push(e); } };
  const ra = SB.createRunner(codeA, hooks), rb = SB.createRunner(codeB, hooks);
  await Promise.all([ra.ready, rb.ready]);
  let maxMs = 0, i = 0;
  while (!st.finished && i < 6000) {
    const t0 = process.hrtime.bigint();
    const [aa, ab] = await Promise.all([ra.decide(Eng.snapshot(st, 0)), rb.decide(Eng.snapshot(st, 1))]);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > maxMs) maxMs = ms;
    Eng.step(st, [aa, ab]);
    i++;
  }
  return { st, maxMs };
}

(async () => {
  const rows = [], tally = {};
  let totalMs = 0, worstMs = 0;
  for (const bot of Sample.bots) {
    const t = tally[bot.name] = { w: 0, l: 0, d: 0, hpWin: 0, hpLose: 0, shots: 0, hits: 0, hitsTaken: 0, n: 0 };
    for (const mapId of MAPS) {
      for (const first of [true, false]) {
        const res = first
          ? await play(CODE, '战术家', bot.code, bot.name, mapId)
          : await play(bot.code, bot.name, CODE, '战术家', mapId);
        const st = res.st, r = st.result, my = first ? 0 : 1, ok = r.winner === my;
        const meT = st.tanks[my], opT = st.tanks[1 - my];
        const tag = r.winner === null ? 'D' : (ok ? 'W' : 'L');
        if (tag === 'W') { t.w++; t.hpWin += meT.hp; } else if (tag === 'L') { t.l++; t.hpLose += opT.hp; } else t.d++;
        t.shots += meT.stats.shots; t.hits += meT.stats.hits; t.hitsTaken += opT.stats.hits; t.n++;
        totalMs += 0; worstMs = Math.max(worstMs, res.maxMs);
        rows.push(`${bot.name.padEnd(7)} ${mapId.padEnd(10)} ${first ? '蓝' : '红'} ${tag} ${String(Math.round(r.time)).padStart(2)}s hp ${String(meT.hp).padStart(3)}:${String(opT.hp).padEnd(3)} 命中 ${meT.stats.hits}/${meT.stats.shots} 被中 ${opT.stats.hits}/${opT.stats.shots}${res.maxMs > 20 ? ' [' + res.maxMs.toFixed(1) + 'ms]' : ''}${st._errs ? ' ERR:' + st._errs[0] : ''}`);
      }
    }
  }
  if (process.env.VERBOSE) console.log(rows.join('\n'));
  console.log('\n对手          胜-负-平   场均剩余HP  命中率  场均被中  我方开火');
  for (const [name, t] of Object.entries(tally)) {
    console.log(
      name.padEnd(12) + `${t.w}-${t.l}-${t.d}`.padEnd(10) +
      (t.w ? (t.hpWin / t.w).toFixed(0) : '-').padStart(6) + '      ' +
      (t.hits / Math.max(1, t.shots) * 100).toFixed(0).padStart(3) + '%     ' +
      (t.hitsTaken / t.n).toFixed(2).padStart(5) + '     ' + (t.shots / t.n).toFixed(1));
  }
  console.log('\n单帧最慢决策:', worstMs.toFixed(2), 'ms（上限 150ms）');
})().catch(e => { console.error('FAILED', e); process.exit(1); });
