'use strict';
/* 混战引擎自检：2–8 辆坦克 × 4 张地图的出生点合法性、换向缓冲、贴墙不滑行、快照兼容性、随机动作跑完对局 */
const E = require('../js/engine.js');
const H = E.helpers, T = E.TANK;
let bad = 0;

const poolKey = new Set(E.SPAWN_SPOTS.map((p) => p.x + ',' + p.y));
const inPool = (t) => poolKey.has(t.x + ',' + t.y);

for (const m of E.MAPS) {
  for (let n = 2; n <= 8; n++) {
    const st = E.createMatch({ mapId: m.id, tanks: Array.from({ length: n }, (_, i) => ({ name: 'T' + (i + 1) })) });
    const used = new Set();
    for (let i = 0; i < n; i++) {
      const t = st.tanks[i];
      if (t.x < T.RADIUS || t.y < T.RADIUS || t.x > 1000 - T.RADIUS || t.y > 700 - T.RADIUS) {
        console.log('OOB', m.id, n, i, t.x.toFixed(1), t.y.toFixed(1)); bad++;
      }
      for (const w of st.walls) {
        if (H.circleHitsRect(t.x, t.y, T.RADIUS + 1, w)) { console.log('INWALL', m.id, n, i, t.x.toFixed(1), t.y.toFixed(1)); bad++; }
      }
      if (!inPool(t)) { console.log('NOT FIXED SPOT', m.id, n, i, t.x, t.y); bad++; }
      const key = t.x + ',' + t.y;
      if (used.has(key)) { console.log('DUP SPOT', m.id, n, i, key); bad++; }
      used.add(key);
      // 车头朝场地中心
      const want = Math.atan2(350 - t.y, 500 - t.x);
      if (Math.abs(H.wrapAngle(t.angle - want)) > 1e-6) { console.log('NOT FACING CENTER', m.id, n, i); bad++; }
    }
    const snap = E.snapshot(st, 0);
    if (snap.enemies.length !== n - 1) { console.log('ENEMIES LEN', m.id, n, snap.enemies.length); bad++; }
    // enemy 必须是最近的存活对手
    const me = st.tanks[0];
    let best = -1, bestD = Infinity;
    for (let j = 1; j < n; j++) {
      const d = Math.hypot(st.tanks[j].x - me.x, st.tanks[j].y - me.y);
      if (d < bestD - 1e-6) { bestD = d; best = j; }
    }
    if (!snap.enemy || snap.enemy.index !== best) { console.log('ENEMY NOT NEAREST', m.id, n, snap.enemy && snap.enemy.index, best); bad++; }
  }
}

/* ---------- 换向缓冲：前进⇄倒车先停 0.2s（12 帧） ---------- */
const acts = (mv, extra) => [
  Object.assign({ move: mv, turn: 0, fire: false }, extra || {}),
  { move: 0, turn: 0, fire: false }
];
function fresh(mapId) {
  const st = E.createMatch({ mapId: mapId || 'crossroads', seed: 1, tanks: [{ name: 'A' }, { name: 'B' }] });
  const a = st.tanks[0], b = st.tanks[1];
  a.x = 75; a.y = 350; a.angle = 0; a.moveDir = 0; a.shiftLeft = 0; a.shiftTo = 0; a.vx = 0; a.vy = 0; a.cooldown = 0;
  b.x = 900; b.y = 650; b.angle = Math.PI; b.moveDir = 0; b.shiftLeft = 0;
  return st;
}
{
  const st = fresh(), a = st.tanks[0];
  for (let k = 0; k < 10; k++) { E.step(st, acts(1)); st.events.length = 0; }
  if (!(a.x > 95)) { console.log('FWD NOT MOVING', a.x); bad++; }
  const xf = a.x;
  let blocked = 0, firstMove = -1;
  for (let k = 1; k <= 20; k++) {
    E.step(st, acts(-1)); st.events.length = 0;
    if (Math.abs(a.x - xf) < 1e-9) {
      blocked++;
      if (Math.abs(a.vx) > 1e-9) { console.log('VX NOT ZERO DURING BUFFER', k, a.vx); bad++; }
    } else if (firstMove < 0) firstMove = k;
  }
  if (blocked !== 12 || firstMove !== 13) { console.log('SHIFT BUFFER TIMING', blocked, firstMove, '(expect 12, 13)'); bad++; }
  if (a.moveDir !== -1) { console.log('MOVEDIR AFTER SHIFT', a.moveDir); bad++; }
  if (a.x >= xf) { console.log('REVERSE NOT MOVING', a.x, xf); bad++; }

  // 缓冲中反悔回到原方向：立即前进
  const st2 = fresh(), b2 = st2.tanks[0];
  for (let k = 0; k < 5; k++) { E.step(st2, acts(1)); st2.events.length = 0; }
  E.step(st2, acts(-1)); st2.events.length = 0;
  const xb = b2.x;
  E.step(st2, acts(-1)); st2.events.length = 0;
  if (b2.shiftLeft <= 0) { console.log('BUFFER NOT ACTIVE'); bad++; }
  E.step(st2, acts(1)); st2.events.length = 0;
  if (!(b2.x > xb)) { console.log('CANCEL BUFFER NOT IMMEDIATE', b2.x, xb); bad++; }

  // 换向缓冲期间仍可转向、开火
  const st3 = fresh(), c3 = st3.tanks[0];
  for (let k = 0; k < 3; k++) { E.step(st3, acts(1)); st3.events.length = 0; }
  const ang0 = c3.angle, shots0 = c3.stats.shots;
  E.step(st3, [{ move: -1, turn: 0.6, fire: true }, { move: 0, turn: 0, fire: false }]);
  st3.events.length = 0;
  if (c3.shiftLeft <= 0) { console.log('SHIFT NOT BLOCKING'); bad++; }
  if (Math.abs(c3.angle - ang0) < 1e-4) { console.log('TURN BLOCKED DURING SHIFT'); bad++; }
  if (c3.stats.shots !== shots0 + 1) { console.log('FIRE BLOCKED DURING SHIFT'); bad++; }

  // 快照暴露 moveDir / shiftLeft
  const sn = E.snapshot(st3, 0);
  if (!('moveDir' in sn.me) || !('shiftLeft' in sn.me) || sn.me.shiftLeft <= 0) { console.log('SNAP MISSING SHIFT FIELDS', sn.me); bad++; }
}

/* ---------- 斜着顶墙：整步停住，不沿墙滑行；平行贴墙照常行驶 ---------- */
{
  const st = fresh();
  const a = st.tanks[0];
  const wall = st.walls.find((w) => w.x === 330 && w.y === 250);
  a.x = wall.x - T.RADIUS - 2; a.y = wall.y + 50; a.angle = 0.5;
  const px = a.x, py = a.y;
  for (let k = 0; k < 30; k++) { E.step(st, acts(1)); st.events.length = 0; }
  if (Math.abs(a.x - px) > 1e-9 || Math.abs(a.y - py) > 1e-9) {
    console.log('DIAGONAL SLIDING ALONG WALL', (a.x - px).toFixed(3), (a.y - py).toFixed(3)); bad++;
  }
  a.angle = Math.PI / 2; a.shiftLeft = 0; a.moveDir = 0;   // 平行于墙向下走
  const py2 = a.y;
  for (let k = 0; k < 10; k++) { E.step(st, acts(1)); st.events.length = 0; }
  if (!(a.y - py2 > 20) || Math.abs(a.x - px) > 1e-9) { console.log('PARALLEL WALL MOVE FAILED', a.x - px, a.y - py2); bad++; }
}

/* ---------- 随机动作乱斗：全部能结束 ---------- */
function rnd() { return { move: Math.random() * 2 - 1, turn: Math.random() * 2 - 1, fire: Math.random() < 0.3 }; }
for (const n of [2, 3, 4, 6, 8]) {
  for (const m of E.MAPS) {
    const st = E.createMatch({ mapId: m.id, tanks: Array.from({ length: n }, () => ({})) });
    let guard = 0;
    while (!st.finished && guard++ < 60 * 50) {
      E.step(st, st.tanks.map(() => rnd()));
      st.events.length = 0;
      if (!st.finished) {
        for (let i = 0; i < n; i++) {
          const alive = st.tanks.filter((t) => t.alive).length;
          if (alive > 1) {
            const sn = E.snapshot(st, i);
            if (st.tanks[i].alive && (!sn.enemy || !sn.enemy.alive)) { console.log('DEAD ENEMY', m.id, n, i); bad++; }
          }
        }
      }
    }
    if (!st.finished) { console.log('NOT FINISHED', n, m.id); bad++; }
    else if (st.tanks.filter((t) => t.alive).length > 1 && st.result.reason !== 'time' && st.result.reason !== 'draw') {
      console.log('BAD END', n, m.id, st.result); bad++;
    }
  }
}

/* ---------- 固定点位随机分配：同图同阵容连续开局应有差异；同 seed 可复现 ---------- */
for (const m of E.MAPS) {
  for (const n of [2, 4, 6]) {
    const mk = (opts) => E.createMatch(Object.assign({ mapId: m.id, tanks: Array.from({ length: n }, () => ({})) }, opts || {}));
    const sig = (st) => st.tanks.map((t) => t.x + ',' + t.y + ',' + t.angle.toFixed(3)).join('|');
    const sigs = new Set();
    for (let k = 0; k < 12; k++) sigs.add(sig(mk()));
    if (sigs.size < 2) { console.log('NO VARIATION', m.id, n); bad++; }
    const s1 = mk({ seed: 12345 }), s2 = mk({ seed: 12345 }), s3 = mk({ seed: 54321 });
    if (sig(s1) !== sig(s2)) { console.log('SEED NOT REPRODUCIBLE', m.id, n); bad++; }
    if (sig(s1) === sig(s3)) { console.log('SEED NO EFFECT', m.id, n); bad++; }
  }
}
console.log(bad ? 'FAILED bad=' + bad : 'ALL OK');
process.exit(bad ? 1 : 0);
