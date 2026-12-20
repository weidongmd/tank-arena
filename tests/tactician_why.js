/* 诊断：对手每一发命中的子弹，开火时它预判的是哪、我们实际在哪 */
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
  let i = 0, shots = [];
  while (!st.finished && i < 6000) {
    const act = await mine.decide(Eng.snapshot(st, my));
    const actF = await theirs.decide(Eng.snapshot(st, 1 - my));
    const t0 = st.tanks[my], f0 = st.tanks[1 - my];
    const before = { mx: t0.x, my: t0.y, mvx: t0.vx, mvy: t0.vy, fx: f0.x, fy: f0.y, fa: f0.angle, d: Eng.helpers.dist(t0, f0), mode: (mine.memory && mine.memory.plan ? mine.memory.plan.type : '-') };
    st.events.length = 0;
    Eng.step(st, first ? [act, actF] : [actF, act]);
    for (const ev of st.events) {
      if (ev.t === 'shot' && ev.owner !== my) {
        const T = before.d / 640;
        shots.push({ ev, before, T, fireT: st.time, predX: before.mx + before.mvx * T, predY: before.my + before.mvy * T });
      }
      if (ev.t === 'hit' && ev.target === my) {
        // 找最近一条敌方开火记录
        const s = shots[shots.length - 1];
        if (!s) { console.log(`t=${st.time.toFixed(2)} 命中但没找到开火记录`); continue; }
        const b = s.before;
        // 开火时对手的瞄准点（按其真实瞄准逻辑：朝我们当时位置 + 速度*T）
        const aimX = b.mx + b.mvx * s.T, aimY = b.my + b.mvy * s.T;
        const aimErr = Math.hypot(aimX - b.mx, aimY - b.my);
        console.log(`t=${st.time.toFixed(2)} 被打中: 敌开火于 t=${s.fireT.toFixed(2)} d=${b.d.toFixed(0)} 我方v=(${b.mvx.toFixed(0)},${b.mvy.toFixed(0)}) mode=${b.mode} | 开火时我(${b.mx.toFixed(0)},${b.my.toFixed(0)}) → 命中时我(${t0.x.toFixed(0)},${t0.y.toFixed(0)}) 位移=${Math.hypot(t0.x - b.mx, t0.y - b.my).toFixed(0)}px 预判提前量=${aimErr.toFixed(0)}px 命中时v=(${t0.vx.toFixed(0)},${t0.vy.toFixed(0)})`);
      }
    }
    i++;
  }
  console.log('RESULT', JSON.stringify(st.result), '我', JSON.stringify(st.tanks[my].stats), '敌', JSON.stringify(st.tanks[1 - my].stats));
})();
