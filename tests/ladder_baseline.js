/* 天梯基准赛（新规则：单人赛 50% + 混战 50%）
 *
 * 单人赛得分：取 7 个种子 4 图 × 主客双循环基准赛（tests/league_sim.js，每人 48 场）的战绩
 *             → (胜 + 0.5 平) / 总场 × 100
 * 混战得分  ：7 个种子取全部 C(7,5)=21 种 5 车组合，各打 1 场固定 seed 混战（4 图轮换），
 *             每场按名次给分（第 1 名 5 分 … 第 5 名 1 分，并列名次取平均分），
 *             每人共 15 场 → 得分 / (15 × 5) × 100
 * 总分 = (单人赛得分 + 混战得分) / 2，榜单按总分降序。
 *
 * 名次判定与结算面板一致（app.js ranking）：剩余 HP → 存活 → 击毁数 → 伤害，仍相同则并列。
 * 结果完全可复现（固定 seed、按 id 排序，与 js/bots.js 数组顺序无关）。
 * 用法：node tests/ladder_baseline.js [--limit=45] [--matrix]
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
const SHOW_MATRIX = process.argv.includes('--matrix');
const MAPS = Eng.MAPS.map((m) => m.id);
const n2 = (v) => Math.round(v * 10) / 10;

/** 与 app.js 的 ranking() 完全一致：返回 tank 下标从第 1 名到最后的顺序 */
function ranking(state) {
  const tanks = state.tanks;
  const order = tanks.map((t, i) => i);
  order.sort((a, b) => {
    const ta = tanks[a], tb = tanks[b];
    if (tb.hp !== ta.hp) return tb.hp - ta.hp;
    if (ta.alive !== tb.alive) return ta.alive ? -1 : 1;
    if (tb.stats.kills !== ta.stats.kills) return tb.stats.kills - ta.stats.kills;
    if (tb.stats.dmg !== ta.stats.dmg) return tb.stats.dmg - ta.stats.dmg;
    return a - b;
  });
  return order;
}
const rankKey = (t) => t.hp + '|' + (t.alive ? 1 : 0) + '|' + t.stats.kills + '|' + t.stats.dmg;

/** 按名次给分：n 辆时第 1 名 n 分 … 最后 1 分；并列名次取所占名次的平均分 */
function placementPoints(state) {
  const order = ranking(state);
  const n = order.length;
  const pts = new Array(n).fill(0);
  let i = 0;
  while (i < n) {
    const key = rankKey(state.tanks[order[i]]);
    let j = i + 1;
    while (j < n && rankKey(state.tanks[order[j]]) === key) j++;
    let sum = 0;
    for (let k = i; k < j; k++) sum += n - k;
    const avg = sum / (j - i);
    for (let k = i; k < j; k++) pts[order[k]] = avg;
    i = j;
  }
  return pts;
}

async function playFFA(codes, names, mapId, seed) {
  const n = codes.length;
  const st = Eng.createMatch({
    mapId, timeLimit: TIME_LIMIT, seed,
    tanks: names.map((nm) => ({ name: nm }))
  });
  const errs = [];
  const hooks = { onError: (e) => errs.push(e) };
  const runners = codes.map((c) => SB.createRunner(c, hooks));
  await Promise.all(runners.map((r) => r.ready));
  let ticks = 0, maxMs = 0;
  while (!st.finished && ticks < 60 * (TIME_LIMIT + 1)) {
    const t0 = process.hrtime.bigint();
    const acts = await Promise.all(runners.map((r, i) => st.tanks[i].alive ? r.decide(Eng.snapshot(st, i)) : null));
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (ms > maxMs) maxMs = ms;
    const actions = new Array(n);
    for (let i = 0; i < n; i++) if (acts[i]) actions[i] = acts[i];
    Eng.step(st, actions);
    st.events.length = 0;
    ticks++;
  }
  runners.forEach((r) => r.destroy());
  return { st, errs, maxMs };
}

function combos(arr, k) {
  const out = [];
  (function rec(start, cur) {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i < arr.length; i++) { cur.push(arr[i]); rec(i + 1, cur); cur.pop(); }
  })(0, []);
  return out;
}

(async () => {
  // 按 id 排序，保证组合顺序与 seed 分配和 bots.js 数组顺序无关
  const bots = Sample.bots.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((b) => ({ id: b.id, name: b.name, code: b.code, rec: b.record || {} }));
  const t0 = Date.now();

  // ---------- 1. 单人赛得分（来自 48 场 1v1 基准战绩） ----------
  bots.forEach((b) => {
    const r = b.rec;
    const games = (r.w || 0) + (r.d || 0) + (r.l || 0);
    b.solo = games ? n2(((r.w || 0) + 0.5 * (r.d || 0)) / games * 100) : 0;
    b.games = games;
  });

  // ---------- 2. 混战得分（全部 5 车组合各 1 场） ----------
  const list = combos(bots, 5);
  const mPts = {}, mGames = {};
  bots.forEach((b) => { mPts[b.id] = 0; mGames[b.id] = 0; });
  let worst = 0, allErrs = 0, timeouts = 0, draws = 0;
  for (let ci = 0; ci < list.length; ci++) {
    const combo = list[ci];
    const mapId = MAPS[ci % MAPS.length];
    const seed = (0x51ed270b + ci * 2654435761) >>> 0;
    const r = await playFFA(combo.map((b) => b.code), combo.map((b) => b.name), mapId, seed);
    const res = r.st.result;
    if (res.reason === 'time') timeouts++;
    if (res.reason === 'draw') draws++;
    allErrs += r.errs.length;
    worst = Math.max(worst, r.maxMs);
    const pts = placementPoints(r.st);
    combo.forEach((b, i) => { mPts[b.id] += pts[i]; mGames[b.id]++; });
  }
  bots.forEach((b) => {
    b.melee = n2(mPts[b.id] / (mGames[b.id] * 5) * 100);
    b.total = n2((b.solo + b.melee) / 2);
  });
  const sorted = bots.slice().sort((a, b) => b.total - a.total || b.solo - a.solo || (a.id < b.id ? -1 : 1));

  console.log(`天梯基准赛（单人赛取 48 场 1v1 基准战绩；混战 = C(7,5)=${list.length} 种 5 车组合各 1 场，共 ${list.length} 场混战）`);
  console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · 超时判定 ${timeouts} · 平局 ${draws} · 最慢单帧 ${worst.toFixed(1)}ms · 报错 ${allErrs}\n`);
  console.log('名次  AI              单人赛得分  混战得分   总分    单人战绩    混战场次');
  sorted.forEach((b, k) => {
    console.log(String(k + 1).padStart(2) + '   ' + b.name.padEnd(13) +
      String(b.solo.toFixed(1)).padStart(9) + String(b.melee.toFixed(1)).padStart(10) + String(b.total.toFixed(1)).padStart(9) + '     ' +
      `${b.rec.w || 0}-${b.rec.d || 0}-${b.rec.l || 0}`.padEnd(11) + String(mGames[b.id]).padStart(3));
  });
  const byId = {};
  sorted.forEach((b) => { byId[b.id] = { solo: b.solo, melee: b.melee, total: b.total }; });
  console.log('\nLADDER_JSON=' + JSON.stringify(byId));
  if (allErrs > 0) process.exitCode = 1;
})().catch((e) => { console.error('FAILED', e); process.exit(1); });
