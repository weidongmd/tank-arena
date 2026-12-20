/* 调试：命中事件分析（谁打中谁、当时距离/双方动作/计划） */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox;
const Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const foeIdx = Number(process.argv[2] || 3), mapId = process.argv[3] || 'corridor', first = (process.argv[4] || '1') === '1';
(async () => {
  const foe = Sample.bots[foeIdx];
  const st = Eng.createMatch({ mapId, timeLimit: 45, tanks: first ? [{ name: '战术家' }, { name: foe.name }] : [{ name: foe.name }, { name: '战术家' }] });
  const my = first ? 0 : 1;
  const rA = SB.createRunner(first ? CODE : foe.code, { onError: e => console.log('ERR', e) });
  const rB = SB.createRunner(first ? foe.code : CODE, { onError: e => console.log('ERR', e) });
  await Promise.all([rA.ready, rB.ready]);
  const mine = first ? rA : rB, theirs = first ? rB : rA;
  let i = 0, lastShot = { x: 0, y: 0, a: 0, fx: 0, fy: 0, fvx: 0, fvy: 0, d: 0 };
  while (!st.finished && i < 6000) {
    const act = await mine.decide(Eng.snapshot(st, my));
    const actF = await theirs.decide(Eng.snapshot(st, 1 - my));
    const t0 = st.tanks[my], f0 = st.tanks[1 - my];
    const before = { d: Eng.helpers.dist(t0, f0), cd: t0.cooldown };
    st.events.length = 0;
    Eng.step(st, first ? [act, actF] : [actF, act]);
    for (const ev of st.events) {
      if (ev.t === 'hit' && ev.target === my) {
        const m = mine.memory || {};
        console.log(`t=${st.time.toFixed(2)} 【被打中】d=${before.d.toFixed(0)} 我方cd=${before.cd.toFixed(2)} 我方mode=${m.plan ? m.plan.type : '-'} 我方v=${Math.hypot(t0.vx, t0.vy).toFixed(0)} act=${JSON.stringify(act)} | 敌cd=${f0.cooldown.toFixed(2)} 敌v=${Math.hypot(f0.vx, f0.vy).toFixed(0)} actF=${JSON.stringify(actF)}`);
      }
      if (ev.t === 'shot' && ev.owner === my) {
        const en = st.tanks[1 - my];
        lastShot = { x: t0.x, y: t0.y, a: t0.angle, fx: en.x, fy: en.y, fvx: en.vx, fvy: en.vy, d: Eng.helpers.dist(t0, en) };
        console.log(`t=${st.time.toFixed(2)} → 我开火 d=${lastShot.d.toFixed(0)} 敌hp=${en.hp}`);
      }
      if (ev.t === 'blocked' && ev.owner === my) console.log(`t=${st.time.toFixed(2)} → 我的子弹被墙/边界挡下 (${ev.kind}) at (${ev.x.toFixed(0)},${ev.y.toFixed(0)}) 开火时我(${lastShot.x.toFixed(0)},${lastShot.y.toFixed(0)} a${(lastShot.a * 57.3).toFixed(1)}) 敌(${lastShot.fx.toFixed(0)},${lastShot.fy.toFixed(0)} v${lastShot.fvx.toFixed(0)},${lastShot.fvy.toFixed(0)}) d=${lastShot.d.toFixed(0)}`);
      if (ev.t === 'fizzle' && ev.owner === my) console.log(`t=${st.time.toFixed(2)} → 我哑火（枪口顶墙）`);
      if (ev.t === 'hit' && ev.owner === my) console.log(`t=${st.time.toFixed(2)} ✓ 我命中 敌hp=${ev.hp}`);
    }
    i++;
  }
  console.log('RESULT', JSON.stringify(st.result), '命中', JSON.stringify(st.tanks[my].stats), '敌方', JSON.stringify(st.tanks[1 - my].stats));
})();
