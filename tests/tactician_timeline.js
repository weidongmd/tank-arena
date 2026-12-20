/* 统计：每场双方首发时间/距离、各发耗时、命中时刻，帮助定位胜负手 */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox;
const Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const rows = [];
async function play(foe, mapId, first) {
  const st = Eng.createMatch({ mapId, timeLimit: 45, tanks: first ? [{ name: '我' }, { name: foe.name }] : [{ name: foe.name }, { name: '我' }] });
  const my = first ? 0 : 1;
  const rA = SB.createRunner(first ? CODE : foe.code, {}), rB = SB.createRunner(first ? foe.code : CODE, {});
  await Promise.all([rA.ready, rB.ready]);
  let i = 0; const log = { myShots: [], foeShots: [], myHits: [], foeHits: [] };
  while (!st.finished && i < 6000) {
    const act = await (first ? rA : rB).decide(Eng.snapshot(st, my));
    const actF = await (first ? rB : rA).decide(Eng.snapshot(st, 1 - my));
    const t0 = st.tanks[my], f0 = st.tanks[1 - my];
    const d = Eng.helpers.dist(t0, f0);
    st.events.length = 0;
    Eng.step(st, first ? [act, actF] : [actF, act]);
    for (const ev of st.events) {
      if (ev.t === 'shot') (ev.owner === my ? log.myShots : log.foeShots).push(st.time.toFixed(2) + '@' + d.toFixed(0));
      if (ev.t === 'hit') (ev.target === my ? log.foeHits : log.myHits).push(st.time.toFixed(2));
    }
    i++;
  }
  const r = st.result, myWin = r.winner === my;
  rows.push(`${foe.name.slice(0, 5).padEnd(6)} ${mapId.padEnd(10)} ${first ? '蓝' : '红'} ${r.winner === null ? 'D' : (myWin ? 'W' : 'L')} t=${Math.round(r.time)}s hp${st.tanks[my].hp}:${st.tanks[1 - my].hp} | 我中弹@${log.foeHits.join(',')} | 我开火@${log.myShots.join(',')} | 敌开火@${log.foeShots.join(',')}`);
}
(async () => {
  for (const foe of Sample.bots) for (const map of Eng.MAPS) for (const first of [true, false]) await play(foe, map.id, first);
  console.log(rows.join('\n'));
})();
