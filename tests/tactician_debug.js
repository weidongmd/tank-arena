/* 调试：逐帧追踪战术家的决策（node tests/tactician_debug.js <对手索引> <地图> <先手0/1> [每N帧打印]） */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox;
const Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');

const foeIdx = Number(process.argv[2] || 3), mapId = process.argv[3] || 'corridor', first = (process.argv[4] || '1') === '1';
const every = Number(process.argv[5] || 6);
(async () => {
  const foe = Sample.bots[foeIdx];
  const st = Eng.createMatch({ mapId, timeLimit: 45, tanks: first ? [{ name: '战术家' }, { name: foe.name }] : [{ name: foe.name }, { name: '战术家' }] });
  const my = first ? 0 : 1;
  const rA = SB.createRunner(first ? CODE : foe.code, { onError: e => console.log('  ERR', e) });
  const rB = SB.createRunner(first ? foe.code : CODE, { onError: e => console.log('  ERR', e) });
  await Promise.all([rA.ready, rB.ready]);
  const mine = first ? rA : rB, theirs = first ? rB : rA;
  let i = 0;
  while (!st.finished && i < 6000) {
    const snap = Eng.snapshot(st, my);
    const snapF = Eng.snapshot(st, 1 - my);
    const act = await mine.decide(snap);
    const actF = await theirs.decide(snapF);
    const acts = first ? [act, actF] : [actF, act];
    Eng.step(st, acts);
    const t = st.tanks[my], f = st.tanks[1 - my], m = mine.memory || {};
    const logMe = first ? 0 : 1;
    if (i % every === 0 || (i < 6)) {
      console.log(
        `t=${st.time.toFixed(2)} me(${t.x.toFixed(0)},${t.y.toFixed(0)} a${(t.angle * 57.3).toFixed(0)} cd${t.cooldown.toFixed(2)} hp${t.hp})` +
        ` foe(${f.x.toFixed(0)},${f.y.toFixed(0)} a${(f.angle * 57.3).toFixed(0)} cd${f.cooldown.toFixed(2)} hp${f.hp} v${Math.hypot(f.vx, f.vy).toFixed(0)})` +
        ` act=${JSON.stringify(act)} plan=${m.plan ? m.plan.type : '-'}${m.plan && m.plan.rev ? 'R' : ''} bul=${st.bullets.length}`
      );
    }
    i++;
  }
  console.log('RESULT', JSON.stringify(st.result), 'me stats', JSON.stringify(st.tanks[my].stats), 'foe stats', JSON.stringify(st.tanks[1 - my].stats));
})();
