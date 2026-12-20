/* 种子基准赛：7 个系统自带 AI 两两 1v1 双循环 —— 每对在 4 张地图上各打主客 2 场（同图同 seed、互换先后手），
 * 共 C(7,2) × 4 × 2 = 168 场；seed 全部由 (对数, 地图序号) 固定推导，结果完全可复现。
 * ELO 与 Store 相同（K=32，初始 1200），输出名次与可直接写入 js/bots.js 的基准 elo / record。
 * 用法：node tests/league_sim.js [--limit=45] [--maps=crossroads,...] [--matrix]
 */
'use strict';
const path = require('path');
globalThis.TankEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
require(path.join(__dirname, '..', 'js', 'sandbox.js'));
const Eng = globalThis.TankEngine;
const SB = globalThis.TankSandbox;
const Sample = require(path.join(__dirname, '..', 'js', 'bots.js'));

const arg = (k, d) => {
  const a = process.argv.find((s) => s.startsWith('--' + k + '='));
  return a ? a.split('=')[1] : d;
};
const TIME_LIMIT = Number(arg('limit', 45));
const MAP_FILTER = arg('maps', '');
const MAPS = MAP_FILTER ? MAP_FILTER.split(',') : Eng.MAPS.map((m) => m.id);
const SHOW_MATRIX = process.argv.includes('--matrix');
const K = 32;
const exp = (ra, rb) => 1 / (1 + Math.pow(10, (rb - ra) / 400));

async function play(codeA, nameA, codeB, nameB, mapId, seed) {
  const st = Eng.createMatch({ mapId, timeLimit: TIME_LIMIT, seed, tanks: [{ name: nameA }, { name: nameB }] });
  const errs = [];
  const hooks = { onError: (e) => errs.push(e) };
  const ra = SB.createRunner(codeA, hooks), rb = SB.createRunner(codeB, hooks);
  await Promise.all([ra.ready, rb.ready]);
  let i = 0, maxMs = 0;
  while (!st.finished && i < 60 * (TIME_LIMIT + 1)) {
    const t0 = process.hrtime.bigint();
    const [aa, ab] = await Promise.all([ra.decide(Eng.snapshot(st, 0)), rb.decide(Eng.snapshot(st, 1))]);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > maxMs) maxMs = ms;
    Eng.step(st, [aa, ab]);
    st.events.length = 0;
    i++;
  }
  ra.destroy(); rb.destroy();
  return { st, maxMs, errs };
}

(async () => {
  // 按 id 排序后再配对：基准赛结果与 js/bots.js 里数组的书写顺序无关（seed 只由「哪一对、哪张图」决定）
  const bots = Sample.bots.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((b) => ({ id: b.id, name: b.name, code: b.code, elo: 1200, w: 0, d: 0, l: 0 }));
  const cell = {};       // 行 AI 对列 AI 的 胜-平-负
  bots.forEach((a) => bots.forEach((b) => { cell[a.id + '|' + b.id] = { w: 0, d: 0, l: 0 }; }));
  let worst = 0, allErrs = 0, draws = 0, timeouts = 0;
  const t0 = Date.now();
  let pairNo = 0;
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      const pair = pairNo++;
      for (let mi = 0; mi < MAPS.length; mi++) {
        // 固定 seed：同一对、同一张图的主客两场共用；不同对 / 不同图各不相同
        const seed = (0x9e3779b9 + pair * 2654435761 + mi * 40503) >>> 0;
        for (const flip of [false, true]) {
          const A = flip ? bots[j] : bots[i], B = flip ? bots[i] : bots[j];
          const r = await play(A.code, A.name, B.code, B.name, MAPS[mi], seed);
          const res = r.st.result;
          if (res.reason === 'draw') draws++;
          if (res.reason === 'time') timeouts++;
          const w = res.winner;
          const sA = w === 0 ? 1 : (w === 1 ? 0 : 0.5);
          const eA = exp(A.elo, B.elo);
          const delta = K * (sA - eA);
          A.elo = Math.round((A.elo + delta) * 10) / 10;
          B.elo = Math.round((B.elo - delta) * 10) / 10;
          if (sA === 1) { A.w++; B.l++; cell[A.id + '|' + B.id].w++; cell[B.id + '|' + A.id].l++; }
          else if (sA === 0) { B.w++; A.l++; cell[A.id + '|' + B.id].l++; cell[B.id + '|' + A.id].w++; }
          else { A.d++; B.d++; cell[A.id + '|' + B.id].d++; cell[B.id + '|' + A.id].d++; }
          worst = Math.max(worst, r.maxMs);
          allErrs += r.errs.length;
        }
      }
    }
  }
  const totalGames = bots.reduce((s, b) => s + b.w + b.d + b.l, 0) / 2;
  const sorted = bots.slice().sort((a, b) => b.elo - a.elo || b.w - a.w);
  console.log(`种子基准赛：${bots.length} 个 AI · ${MAPS.length} 张图 × 主客 2 场 · 共 ${totalGames} 场（每对 ${MAPS.length * 2} 场，每人 ${(totalGames * 2 / bots.length).toFixed(0)} 场）`);
  console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · 平局 ${draws} · 超时判定 ${timeouts} · 最慢单帧 ${worst.toFixed(1)}ms · 报错 ${allErrs}\n`);
  console.log('名次   AI             ELO     W-D-L   总场');
  sorted.forEach((b, k) => {
    console.log(String(k + 1).padStart(2) + '    ' + b.name.padEnd(12) + String(b.elo.toFixed(1)).padStart(7) + '   ' +
      `${b.w}-${b.d}-${b.l}`.padEnd(8) + String(b.w + b.d + b.l).padStart(3));
  });
  if (SHOW_MATRIX) {
    console.log('\n对阵矩阵（行 AI 对列 AI 的 胜-平-负，4 图 × 主客 8 场）：');
    console.log('              ' + bots.map((b) => b.name.slice(0, 6).padEnd(9)).join(''));
    bots.forEach((A) => {
      let line = A.name.padEnd(12) + '  ';
      bots.forEach((B) => {
        if (A === B) { line += '   -     '; return; }
        const c = cell[A.id + '|' + B.id];
        line += `${c.w}-${c.d}-${c.l}`.padEnd(9);
      });
      console.log(line);
    });
  }
  console.log('\n// 写入 js/bots.js 的种子基准（SEED_JSON 同款）：');
  sorted.forEach((b) => {
    console.log(`//   ${b.name}: elo ${b.elo.toFixed(1)}, record { w: ${b.w}, d: ${b.d}, l: ${b.l} }`);
  });
  const byId = {};
  sorted.forEach((b) => { byId[b.id] = { elo: b.elo, record: { w: b.w, d: b.d, l: b.l } }; });
  console.log('\nSEED_JSON=' + JSON.stringify(byId));
  if (allErrs > 0) process.exitCode = 1;
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
