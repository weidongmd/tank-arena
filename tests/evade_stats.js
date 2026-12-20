/* 统计闪避效率：威胁帧数 / 其中未能给出 evade 动作的帧 / 在 evade 模式下仍然中弹次数 */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox, Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const H = Eng.helpers, T = Eng.TANK;
const names = ['TANK', 'dist', 'angleTo', 'wrapAngle', 'lineBlocked', 'clamp', 'pointBlocked', 'pathFree', 'pickHeading'];
new Function(...names, CODE + '\n;globalThis.__p={scanThreats};')(T, H.dist, H.angleTo, H.wrapAngle, H.lineBlocked, H.clamp, H.pointBlocked, H.pathFree, H.pickHeading);
const P = globalThis.__p;

(async () => {
  const rows = {};
  for (let fi = 0; fi < Sample.bots.length; fi++) {
    const foe = Sample.bots[fi];
    const agg = rows[foe.name] = { games: 0, threatTicks: 0, noAct: 0, hits: 0, hitEvade: 0, hitBrawl: 0, hitNav: 0, foeShots: 0 };
    for (const map of Eng.MAPS) for (const first of [true, false]) {
      const st = Eng.createMatch({ mapId: map.id, timeLimit: 45, tanks: [{ name: 'A' }, { name: 'B' }] });
      const my = first ? 0 : 1;
      const rA = SB.createRunner(first ? CODE : foe.code, {}), rB = SB.createRunner(first ? foe.code : CODE, {});
      await Promise.all([rA.ready, rB.ready]);
      const mine = first ? rA : rB, theirs = first ? rB : rA;
      let i = 0; agg.games++;
      while (!st.finished && i < 6000) {
        const snap = Eng.snapshot(st, my);
        const act = await mine.decide(snap);
        const actF = await theirs.decide(Eng.snapshot(st, 1 - my));
        const th = P.scanThreats(snap, snap.me);
        if (th.length) { agg.threatTicks++; if ((mine.memory || {}).mode !== 'evade') agg.noAct++; }
        st.events.length = 0;
        Eng.step(st, first ? [act, actF] : [actF, act]);
        for (const ev of st.events) {
          if (ev.t === 'shot' && ev.owner !== my) agg.foeShots++;
          if (ev.t === 'hit' && ev.target === my) {
            agg.hits++;
            const md = (mine.memory || {}).mode;
            if (md === 'evade') agg.hitEvade++; else if (md === 'brawl') agg.hitBrawl++; else agg.hitNav++;
          }
        }
        i++;
      }
    }
  }
  console.log('对手        场次 威胁帧  未出招帧  敌开火  我中弹  其中evade中/brawl中/其它');
  for (const [k, a] of Object.entries(rows)) {
    console.log(k.padEnd(11), String(a.games).padStart(3), String(a.threatTicks).padStart(6), String(a.noAct).padStart(6), String(a.foeShots).padStart(6), String(a.hits).padStart(6), '  ', a.hitEvade, '/', a.hitBrawl, '/', a.hitNav);
  }
})();
