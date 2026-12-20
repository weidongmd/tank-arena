/* 诊断：命中前 12 帧的“胶片回放”（我方动作/模式/冷却/子弹） */
'use strict';
const fs = require('fs'), path = require('path');
const Eng = require('../js/engine.js');
globalThis.TankEngine = Eng;
require('../js/sandbox.js');
const SB = globalThis.TankSandbox;
const Sample = require('../js/bots.js');
const CODE = fs.readFileSync(path.join(__dirname, '..', 'bots', '战术家.js'), 'utf8');
const foeIdx = Number(process.argv[2] || 3), mapId = process.argv[3] || 'corridor', first = (process.argv[4] || '1') === '1';
const N = Number(process.argv[5] || 10);
(async () => {
  const foe = Sample.bots[foeIdx];
  const st = Eng.createMatch({ mapId, timeLimit: 45, tanks: first ? [{ name: '战术家' }, { name: foe.name }] : [{ name: foe.name }, { name: '战术家' }] });
  const my = first ? 0 : 1;
  const rA = SB.createRunner(first ? CODE : foe.code, { onError: e => console.log('ERR', e) });
  const rB = SB.createRunner(first ? foe.code : CODE, { onError: e => console.log('ERR', e) });
  await Promise.all([rA.ready, rB.ready]);
  const mine = first ? rA : rB, theirs = first ? rB : rA;
  let i = 0, film = [], hitNo = 0;
  while (!st.finished && i < 6000) {
    const snap = Eng.snapshot(st, my);
    const act = await mine.decide(snap);
    const actF = await theirs.decide(Eng.snapshot(st, 1 - my));
    const t0 = st.tanks[my], f0 = st.tanks[1 - my], m = mine.memory || {};
    film.push(`t=${snap.time.toFixed(3)} me(${t0.x.toFixed(1)},${t0.y.toFixed(1)} a${(t0.angle * 57.3).toFixed(1)} v${t0.vx.toFixed(0)},${t0.vy.toFixed(0)} cd${t0.cooldown.toFixed(2)}) foe(${f0.x.toFixed(1)},${f0.y.toFixed(1)} a${(f0.angle * 57.3).toFixed(1)} cd${f0.cooldown.toFixed(2)}) d=${Eng.helpers.dist(t0, f0).toFixed(0)} mode=${m.mode || '-'} act=${act.move}/${act.turn.toFixed(2)}/${act.fire ? 'F' : '-'} 敌弹=${snap.bullets.filter(b => !b.mine).map(b => `(${b.x.toFixed(0)},${b.y.toFixed(0)}→${b.vx.toFixed(0)},${b.vy.toFixed(0)})`).join(' ') || '无'}`);
    if (film.length > N) film.shift();
    st.events.length = 0;
    Eng.step(st, first ? [act, actF] : [actF, act]);
    for (const ev of st.events) {
      if (ev.t === 'hit' && ev.target === my) {
        hitNo++;
        console.log(`\n===== 第 ${hitNo} 次被打中 t=${st.time.toFixed(2)} 剩余HP=${st.tanks[my].hp} =====`);
        console.log(film.join('\n'));
      }
    }
    i++;
  }
  console.log('\nRESULT', JSON.stringify(st.result), '我', JSON.stringify(st.tanks[my].stats), '敌', JSON.stringify(st.tanks[1 - my].stats));
})();
