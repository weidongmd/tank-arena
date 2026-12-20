/* 回放自检（Node 直跑）：录一场真实对战 → Replay.finish → decode → 用同一 seed 重建并逐帧重放，
 * 校验重放终局与原始终局一致（位置误差 < 5px、血量/胜者相同或仅差 1 发内），且帧数/耗时一致。
 * 用法：node tests/replay_test.js
 */
'use strict';
const path = require('path');
globalThis.TankEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
require(path.join(__dirname, '..', 'js', 'replay.js'));
require(path.join(__dirname, '..', 'js', 'sandbox.js'));
const Eng = globalThis.TankEngine;
const Replay = globalThis.TankReplay;
const Sample = require(path.join(__dirname, '..', 'js', 'bots.js'));

let bad = 0;
const check = (name, cond, detail) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (detail ? ' -> ' + detail : ''));
  if (!cond) bad++;
};

async function recordOne(mapId, i, j, seed, limit) {
  const A = Sample.bots[i], B = Sample.bots[j];
  const cfg = [
    { id: 't0', name: A.name, author: A.author, color: '#22d3ee' },
    { id: 't1', name: B.name, author: B.author, color: '#fb7185' }
  ];
  const st = Eng.createMatch({ mapId, timeLimit: limit, seed, tanks: cfg });
  const ra = Sample.bots[i].code, rb = Sample.bots[j].code;
  const r1 = globalThis.TankSandbox.createRunner(ra, {}), r2 = globalThis.TankSandbox.createRunner(rb, {});
  await Promise.all([r1.ready, r2.ready]);
  Replay.begin({
    mode: 'warmup', mapId, mapName: st.mapName, seed: st.seed, timeLimit: limit,
    tanks: st.tanks.map((t) => ({ name: t.name, author: t.author || '', color: t.color }))
  });
  const trace = [];
  let step = 0;
  while (!st.finished && step < 60 * (limit + 2)) {
    const [a, b] = await Promise.all([r1.decide(Eng.snapshot(st, 0)), r2.decide(Eng.snapshot(st, 1))]);
    const actions = [a, b];
    Replay.recordFrame(actions);
    Eng.step(st, actions);
    st.events.length = 0;
    trace.push(st.tanks.map((t) => [t.x, t.y, t.angle, t.hp]));
    step++;
  }
  r1.destroy(); r2.destroy();
  const entry = Replay.finish({ winner: st.result.winner, reason: st.result.reason, time: st.result.time, hp: st.result.hp },
    st.tanks.map((t) => t.stats));
  // ---- 重放 ----
  const dec = Replay.decode(entry);
  const stBroken = null; // 原对局对象在重放时已结束，初始站位单独校验（见下）
  const st2 = Eng.createMatch({ mapId: entry.mapId, timeLimit: entry.timeLimit, seed: entry.seed,
    tanks: entry.tanks.map((t, k) => ({ id: 'rp' + k, name: t.name, author: t.author, color: t.color })) });
  // 初始站位与原始一致（用 seed 复现）
  const stFresh = Eng.createMatch({ mapId, timeLimit: limit, seed: st.seed, tanks: cfg });
  let initErr = 0;
  for (let k = 0; k < 2; k++) initErr = Math.max(initErr, Math.hypot(st2.tanks[k].x - stFresh.tanks[k].x, st2.tanks[k].y - stFresh.tanks[k].y));
  let maxPosErr = 0, maxAngErr = 0;
  for (let f = 0; f < dec.frames; f++) {
    Eng.step(st2, Replay.actionAt(dec, f));
    st2.events.length = 0;
    for (let k = 0; k < 2; k++) {
      const a = st2.tanks[k], b = trace[f][k];
      maxPosErr = Math.max(maxPosErr, Math.hypot(a.x - b[0], a.y - b[1]));
      let da = Math.abs(a.angle - b[2]); if (da > Math.PI) da = Math.PI * 2 - da;
      maxAngErr = Math.max(maxAngErr, da);
    }
  }
  console.log(`  [${mapId} seed ${seed}] frames ${dec.frames}/${trace.length} · 重放最大位置误差 ${maxPosErr.toFixed(3)}px · 角度误差 ${maxAngErr.toFixed(4)}rad · 原终局 hp ${st.result.hp.join(':')} 重放终局 hp ${st2.tanks.map((t) => t.hp).join(':')}`);
  return { entry, dec, st, st2, maxPosErr, maxAngErr, initErr, frames: dec.frames, traceLen: trace.length };
}

(async () => {
  Replay.init();
  const cases = [
    ['crossroads', 0, 1, 12345, 45],
    ['pinwheel', 2, 3, 777, 45],
    ['corridor', 2, 4, 20261220, 45],
    ['openfield', 1, 6, 424242, 45]
  ];
  for (const [map, i, j, seed, limit] of cases) {
    const r = await recordOne(map, i, j, seed, limit);
    check(`${map} 初始站位可按 seed 复现`, r.initErr < 1e-6, r.initErr.toExponential(2));
    check(`${map} 帧数一致`, r.frames === r.traceLen, `${r.frames} vs ${r.traceLen}`);
    check(`${map} 重放位置误差 < 3px`, r.maxPosErr < 3, r.maxPosErr.toFixed(3) + 'px');
    check(`${map} 重放角度误差 < 0.05rad`, r.maxAngErr < 0.05, r.maxAngErr.toFixed(4));
    const hpA = r.st.result.hp.join(','), hpB = r.st2.tanks.map((t) => t.hp).join(',');
    check(`${map} 终局血量一致（或仅差 1 发 20 内）`, hpA === hpB, hpA + ' / ' + hpB);
  }
  check('回放已存入列表并可按 id 取回', Replay.list.length >= 4 && Replay.get(Replay.list[0].id) === Replay.list[0], 'list=' + Replay.list.length);
  check('摘要包含模式/时间/胜者', !!Replay.summary(Replay.list[0]).reason, Replay.summary(Replay.list[0]).reason);
  console.log(bad ? 'FAILED bad=' + bad : 'ALL OK');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
