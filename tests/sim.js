/*!
 * 引擎 / 示例 AI 冒烟测试（Node 直跑，不需要浏览器）
 * 用法： node tests/sim.js
 */
'use strict';
const path = require('path');
globalThis.TankEngine = require(path.join(__dirname, '..', 'js', 'engine.js'));
require(path.join(__dirname, '..', 'js', 'sandbox.js'));
const SampleBots = require(path.join(__dirname, '..', 'js', 'bots.js'));
const Eng = globalThis.TankEngine;
const SB = globalThis.TankSandbox;

/* ---------- 1. 地图合法性检查 ---------- */
function checkMaps() {
  let bad = 0;
  for (const map of Eng.MAPS) {
    const st = Eng.createMatch({ mapId: map.id, tanks: [{ name: 'A' }, { name: 'B' }] });
    // 掩体在场地内 & 不重叠
    for (let i = 0; i < st.walls.length; i++) {
      const w = st.walls[i];
      if (w.x < 0 || w.y < 0 || w.x + w.w > Eng.ARENA.w || w.y + w.h > Eng.ARENA.h) { console.log('  [BAD] 掩体越界', map.id, w); bad++; }
      if (w.w < 40 || w.h < 40) { console.log('  [BAD] 掩体过薄', map.id, w); bad++; }
      for (let j = i + 1; j < st.walls.length; j++) {
        const o = st.walls[j];
        const ox = Math.min(w.x + w.w, o.x + o.w) - Math.max(w.x, o.x);
        const oy = Math.min(w.y + w.h, o.y + o.h) - Math.max(w.y, o.y);
        if (ox > 0 && oy > 0) { console.log('  [BAD] 掩体重叠', map.id, w, o); bad++; }
      }
    }
    // 出生点不压墙、不出界，且两车不重叠
    for (const t of st.tanks) {
      const r = Eng.TANK.RADIUS;
      if (t.x < r || t.y < r || t.x > Eng.ARENA.w - r || t.y > Eng.ARENA.h - r) { console.log('  [BAD] 出生点越界', map.id, t.x, t.y); bad++; }
      for (const w of st.walls) {
        if (Eng.helpers.circleHitsRect(t.x, t.y, r + 1, w)) { console.log('  [BAD] 出生点压墙', map.id, t.x, t.y, w); bad++; }
      }
    }
    const d = Math.hypot(st.tanks[0].x - st.tanks[1].x, st.tanks[0].y - st.tanks[1].y);
    if (d < Eng.TANK.RADIUS * 2 + 20) { console.log('  [BAD] 出生点距离过近', map.id, d); bad++; }
    // 连通性：把“坦克中心可占据的位置”按 4px 栅格做 BFS，看双方出生点是否连通
    const r = Eng.TANK.RADIUS, stepPx = 4, W = Eng.ARENA.w, H = Eng.ARENA.h;
    const cols = Math.floor(W / stepPx) + 1, rows = Math.floor(H / stepPx) + 1;
    const isFree = (ci, cj) => {
      const x = ci * stepPx, y = cj * stepPx;
      if (x < r || y < r || x > W - r || y > H - r) return false;
      for (const w of st.walls) if (Eng.helpers.circleHitsRect(x, y, r, w)) return false;
      return true;
    };
    const seen = new Uint8Array(cols * rows);
    const si = Math.round(st.tanks[0].x / stepPx), sj = Math.round(st.tanks[0].y / stepPx);
    const queue = [si * rows + sj]; seen[queue[0]] = 1;
    let freeCount = 0, reach = 0;
    for (let cj = 0; cj < cols; cj++) for (let ci = 0; ci < rows; ci++) if (isFree(cj, ci)) freeCount++;
    while (queue.length) {
      const cur = queue.pop(); reach++;
      const ci = Math.floor(cur / rows), cj = cur % rows;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = ci + di, nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nk = ni * rows + nj;
        if (seen[nk]) continue;
        // 走一步要两端都可占据（避免斜穿薄墙缝）
        if (!isFree(ni, nj)) continue;
        seen[nk] = 1; queue.push(nk);
      }
    }
    const bi = Math.round(st.tanks[1].x / stepPx), bj = Math.round(st.tanks[1].y / stepPx);
    const conn = !!seen[bi * rows + bj];
    if (!conn) { console.log('  [BAD] 双方出生点不连通！', map.id); bad++; }
    const openRatio = freeCount ? reach / freeCount : 0;
    if (openRatio < 0.58) { console.log(`  [WARN] 场地碎片化，从出生点可达 ${(openRatio * 100).toFixed(0)}% 的空地`, map.id); }
    // 点对称校验：墙体集合关于中心点对称
    const key = (w) => `${w.x},${w.y},${w.w},${w.h}`;
    const set = new Set(st.walls.map(key));
    for (const w of st.walls) {
      const m = { x: Eng.ARENA.w - w.x - w.w, y: Eng.ARENA.h - w.y - w.h, w: w.w, h: w.h };
      if (!set.has(key(m))) { console.log('  [BAD] 地图非点对称', map.id, w); bad++; }
    }
    console.log(`地图 ${map.id.padEnd(11)} 掩体 ${String(st.walls.length).padStart(2)} 个 · 出生 A(${st.tanks[0].x},${st.tanks[0].y}) B(${st.tanks[1].x},${st.tanks[1].y}) · 连通 ${conn ? '是' : '否'} · 可达空地 ${(openRatio * 100).toFixed(0)}% ${bad ? '' : 'OK'}`);
  }
  return bad;
}

/* ---------- 2. 对局 ---------- */
async function play(a, b, mapId, timeLimit) {
  const state = Eng.createMatch({ mapId, timeLimit: timeLimit || 45, tanks: [{ name: a.name }, { name: b.name }] });
  const ra = SB.createRunner(a.code, {});
  const rb = SB.createRunner(b.code, {});
  await Promise.all([ra.ready, rb.ready]);
  let steps = 0;
  while (!state.finished && steps < 20000) {
    const [aa, ab] = await Promise.all([ra.decide(Eng.snapshot(state, 0)), rb.decide(Eng.snapshot(state, 1))]);
    Eng.step(state, [aa, ab]);
    steps++;
  }
  ra.destroy(); rb.destroy();
  return state;
}

function reasonText(r) {
  if (!r) return '未结束';
  if (r.reason === 'kill') return '击毁';
  if (r.reason === 'crash') return '崩溃判负';
  if (r.reason === 'time') return '时间到·血量';
  return '平局';
}

async function main() {
  console.log('=== 地图检查 ===');
  const bad = checkMaps();
  if (bad) { console.log('地图检查失败'); process.exitCode = 1; return; }

  console.log('\n=== 模板 AI 可运行性 ===');
  const tpl = { name: '模板', code: SampleBots.template };
  const tRes = await play(tpl, SampleBots.bots[0], 'crossroads');
  console.log(`模板 vs 莽夫 → ${reasonText(tRes.result)}，用时 ${tRes.time.toFixed(1)}s，模板命中 ${tRes.tanks[0].stats.hits}/${tRes.tanks[0].stats.shots}，血量 ${tRes.tanks.map(t => t.hp).join(' / ')}`);

  console.log('\n=== 示例 AI 循环赛（4 张图 × 主客各 1 场） ===');
  const bots = SampleBots.bots;
  const table = {};
  bots.forEach(b => table[b.id] = { name: b.name, w: 0, d: 0, l: 0, elo: 1200, hpLeft: 0, games: 0, hits: 0, shots: 0 });
  const t0 = Date.now();
  let matchCount = 0, draws = 0, timeouts = 0, crashes = 0;
  for (let i = 0; i < bots.length; i++) {
    for (let j = i + 1; j < bots.length; j++) {
      for (const map of Eng.MAPS) {
        for (const order of [[i, j], [j, i]]) {
          const A = bots[order[0]], B = bots[order[1]];
          const st = await play(A, B, map.id);
          matchCount++;
          if (!st.finished) { console.log('  [WARN] 对局未结束', A.name, B.name, map.id); continue; }
          const res = st.result;
          if (res.reason === 'draw') draws++;
          if (res.reason === 'time') timeouts++;
          if (res.reason === 'crash') crashes++;
          const sA = res.winner === 0 ? 1 : res.winner === 1 ? 0 : 0.5;
          const ea = 1 / (1 + Math.pow(10, (table[B.id].elo - table[A.id].elo) / 400));
          const d = 32 * (sA - ea);
          table[A.id].elo = Math.round((table[A.id].elo + d) * 10) / 10;
          table[B.id].elo = Math.round((table[B.id].elo - d) * 10) / 10;
          if (sA === 1) { table[A.id].w++; table[B.id].l++; } else if (sA === 0) { table[B.id].w++; table[A.id].l++; } else { table[A.id].d++; table[B.id].d++; }
          table[A.id].games++; table[B.id].games++;
          table[A.id].hpLeft += res.hp[0]; table[B.id].hpLeft += res.hp[1];
          table[A.id].hits += st.tanks[0].stats.hits; table[A.id].shots += st.tanks[0].stats.shots;
          table[B.id].hits += st.tanks[1].stats.hits; table[B.id].shots += st.tanks[1].stats.shots;
        }
      }
    }
  }
  const rows = Object.values(table).sort((a, b) => b.elo - a.elo);
  console.log(`共 ${matchCount} 场，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s · 平局 ${draws} · 超时判定 ${timeouts} · 崩溃 ${crashes}\n`);
  console.log('排名  名称          ELO    胜  平  负   胜率    均剩血  命中率');
  rows.forEach((r, k) => {
    const wr = r.games ? ((r.w + r.d * 0.5) / r.games * 100).toFixed(0) + '%' : '-';
    const acc = r.shots ? (r.hits / r.shots * 100).toFixed(0) + '%' : '-';
    console.log(`${String(k + 1).padStart(2)}   ${r.name.padEnd(10)}  ${r.elo.toFixed(1).padStart(7)}  ${String(r.w).padStart(2)}  ${String(r.d).padStart(2)}  ${String(r.l).padStart(2)}   ${wr.padStart(4)}   ${(r.hpLeft / r.games).toFixed(1).padStart(5)}   ${acc.padStart(5)}`);
  });

  // 逐对明细（折成一张矩阵：行 vs 列 的胜场）
  console.log('\n=== 对阵矩阵（行 AI 对列 AI 的 胜-平-负，4 图×主客共 8 场） ===');
  const cell = {};
  for (const A of bots) for (const B of bots) cell[A.id + '|' + B.id] = { w: 0, d: 0, l: 0 };
  for (let i = 0; i < bots.length; i++) for (let j = 0; j < bots.length; j++) {
    if (i === j) continue;
    const A = bots[i], B = bots[j];
    for (const map of Eng.MAPS) {
      const st = await play(A, B, map.id);
      const res = st.result;
      if (res.winner === 0) { cell[A.id + '|' + B.id].w++; cell[B.id + '|' + A.id].l++; }
      else if (res.winner === 1) { cell[A.id + '|' + B.id].l++; cell[B.id + '|' + A.id].w++; }
      else { cell[A.id + '|' + B.id].d++; cell[B.id + '|' + A.id].d++; }
    }
  }
  console.log('              ' + bots.map(b => b.name.slice(0, 6).padEnd(9)).join(''));
  for (const A of bots) {
    let line = A.name.padEnd(12) + '  ';
    for (const B of bots) {
      if (A === B) { line += '   -     '; continue; }
      const c = cell[A.id + '|' + B.id];
      line += `${c.w}-${c.d}-${c.l}`.padEnd(9);
    }
    console.log(line);
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
