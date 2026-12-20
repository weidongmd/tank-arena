/* 仿真：不同距离 & 自身初速下，evade() 对“已瞄准开火”的来袭子弹的成功率 */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
const H = Eng.helpers, T = Eng.TANK;
const code = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8') + '\n;globalThis.__p={evade,scanThreats};';
const names = ['TANK', 'dist', 'angleTo', 'wrapAngle', 'lineBlocked', 'clamp', 'pointBlocked', 'pathFree', 'pickHeading'];
new Function(...names, code)(T, H.dist, H.angleTo, H.wrapAngle, H.lineBlocked, H.clamp, H.pointBlocked, H.pathFree, H.pickHeading);
const P = globalThis.__p;

for (const d of [120, 150, 180, 210, 240, 270, 300, 350, 400, 500, 600, 700]) {
  const out = [];
  for (const myVel of [0, 175, -105]) {
    let ok = 0, n = 0;
    for (let phase = 0; phase < 18; phase++) {
      const st = Eng.createMatch({ mapId: 'openfield', tanks: [{ name: 'A' }, { name: 'B' }] });
      st.walls = [];
      st.tanks[0].x = 200; st.tanks[0].y = 350; st.tanks[0].angle = 0; st.tanks[0].vx = myVel; st.tanks[0].vy = 0; st.tanks[0].cooldown = 0.3;
      st.tanks[1].x = 200 + d; st.tanks[1].y = 350; st.tanks[1].angle = Math.PI; st.tanks[1].cooldown = 0.6;
      const Tt = Math.min(1.6, d / T.BULLET_SPEED);
      const a = Math.atan2(350 - st.tanks[1].y, st.tanks[0].x + myVel * Tt - st.tanks[1].x);
      const mx = st.tanks[1].x + Math.cos(a) * 24, my = st.tanks[1].y + Math.sin(a) * 24;
      st.bullets = [{ id: 1, owner: 1, x: mx, y: my, vx: Math.cos(a) * 640, vy: Math.sin(a) * 640, life: 2.2, dead: false }];
      for (let k = 0; k < phase % 3; k++) Eng.step(st, [{ move: Math.sign(myVel), turn: 0, fire: false }, { move: 0, turn: 0, fire: false }]);
      const before = st.tanks[0].hp;
      const snap = Eng.snapshot(st, 0);
      const th = P.scanThreats(snap, snap.me);
      let act = null;
      if (th.length) act = P.evade(snap, snap.me);
      const usedEvade = !!act;
      if (!act) act = { move: Math.sign(myVel), turn: 0, fire: false };
      for (let k = 0; k < 90 && st.bullets.length; k++) Eng.step(st, [act, { move: 0, turn: 0, fire: false }]);
      n++; if (st.tanks[0].hp === before) ok++;
    }
    out.push('v0=' + String(myVel).padStart(4) + ' → ' + String(Math.round(ok / n * 100)).padStart(3) + '%');
  }
  console.log('d=' + String(d).padEnd(4), out.join('   '));
}
