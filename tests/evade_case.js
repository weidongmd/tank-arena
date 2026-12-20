/* 取实局某一时刻的快照，离线测试 scanThreats / evade / simulateEscape */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox, Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const code2 = CODE + '\n;globalThis.__p={evade,scanThreats,simulateEscape,brawl};';
const H = Eng.helpers, T = Eng.TANK;
const names = ['TANK', 'dist', 'angleTo', 'wrapAngle', 'lineBlocked', 'clamp', 'pointBlocked', 'pathFree', 'pickHeading'];
new Function(...names, code2)(T, H.dist, H.angleTo, H.wrapAngle, H.lineBlocked, H.clamp, H.pointBlocked, H.pathFree, H.pickHeading);
const P = globalThis.__p;
const foeIdx = Number(process.argv[2] || 1), mapId = process.argv[3] || 'crossroads', first = (process.argv[4] || '1') === '1';
const T0 = Number(process.argv[5] || 3.0);
(async () => {
  const foe = Sample.bots[foeIdx];
  const st = Eng.createMatch({ mapId, timeLimit: 45, tanks: first ? [{ name: '战术家' }, { name: foe.name }] : [{ name: foe.name }, { name: '战术家' }] });
  const my = first ? 0 : 1;
  const rA = SB.createRunner(first ? CODE : foe.code, {}), rB = SB.createRunner(first ? foe.code : CODE, {});
  await Promise.all([rA.ready, rB.ready]);
  const mine = first ? rA : rB, theirs = first ? rB : rA;
  let i = 0;
  while (!st.finished && i < 6000) {
    const snap = Eng.snapshot(st, my);
    const act = await mine.decide(snap);
    const actF = await theirs.decide(Eng.snapshot(st, 1 - my));
    if (Math.abs(snap.time - T0) < 0.02) {
      console.log('t=', snap.time, 'act=', JSON.stringify(act), 'mode=', (mine.memory || {}).mode, 'plan=', JSON.stringify((mine.memory || {}).plan));
      console.log('me', JSON.stringify(snap.me));
      console.log('foe', JSON.stringify(snap.enemy));
      console.log('bullets', JSON.stringify(snap.bullets));
      const th = P.scanThreats(snap, snap.me);
      console.log('threats', JSON.stringify(th));
      const ev = th.length ? P.evade(snap, snap.me) : null;
      console.log('evade', JSON.stringify(ev));
      const bs = snap.bullets.filter(b => !b.mine);
      for (let k = 0; k < 16; k++) {
        const h = k * Math.PI / 8;
        for (let rv = 0; rv < 2; rv++) {
          const ok = P.simulateEscape(snap, snap.me, h, rv === 1, bs);
          if (ok) console.log('  ok h=' + (h * 57.3).toFixed(0) + ' deg rev=' + rv + ' diff=' + (H.wrapAngle(h - snap.me.angle) * 57.3).toFixed(0));
          if (k === 0) console.log('    probe h0 rev1 ->', P.simulateEscape(snap, snap.me, 0, true, bs), ' exactFacing rev1 ->', P.simulateEscape(snap, snap.me, snap.me.angle, true, bs));
        }
      }
    }
    st.events.length = 0;
    Eng.step(st, first ? [act, actF] : [actF, act]);
    i++;
  }
  console.log('result', JSON.stringify(st.result));
})();
