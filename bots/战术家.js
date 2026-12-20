/* ============================================================
 * 战术家 · 智谋（v2）
 * 整段粘贴到蓝方或红方编辑框即可（不用改任何东西）。
 *
 * 五个能力：
 *   1. 攻击   ：按「对手速度 + 车头转向角速度」预判走向，迭代解算飞行时间；炮口对正才开火
 *   2. 弹道   ：shotBlocked 做「弹径 + 余量」整条弹道的厚线遮挡判定，擦墙 / 枪口顶墙 / 掩体挡路都不空放
 *   3. 躲子弹 ：扫描来袭弹道，模拟「转向 + 前进/倒车」找出真能躲开的方向；躲的时候也能顺手还击
 *   4. 绕障碍 ：20px 网格 A* 寻路 + 视线捷径平滑，卡死自动倒车脱困
 *   5. 用掩体 ：残血（≤40）又轮到我装填、对手马上能开火时，侧移一小步缩到墙角后，
 *              炮口隔着墙预先对准对手，装填一好倒车探头就打（利用障碍物挡子弹）
 * ============================================================ */

const T_RATE = TANK.TURN_RATE, SPD_F = TANK.SPEED_F, SPD_B = TANK.SPEED_B;
const R_TANK = TANK.RADIUS, R_BUL = TANK.BULLET_RADIUS, V_BUL = TANK.BULLET_SPEED;
const CELL = 20, COLS = 50, ROWS = 35, NAV_R = 19;
const PAD = R_BUL + 0.8;                 // 弹道安全余量（子弹半径 + 0.8px）
const IDLE = { move: 0, turn: 0, fire: false };
let __pred = null;                       // 本帧的对手走向预判（think 开头更新，整帧决策共用）

/* ============================ 几何 ============================ */

function circleRect(x, y, r, w) {
  const nx = x < w.x ? w.x : (x > w.x + w.w ? w.x + w.w : x);
  const ny = y < w.y ? w.y : (y > w.y + w.h ? w.y + w.h : y);
  const dx = x - nx, dy = y - ny;
  return dx * dx + dy * dy < r * r;
}

/** 坦克中心站在 (x,y) 是否合法（不出界、不压掩体） */
function canStand(state, x, y, r) {
  const A = state.arena, R = r || R_TANK + 2;
  if (x < R || y < R || x > A.w - R || y > A.h - R) return false;
  const ws = state.walls;
  for (let i = 0; i < ws.length; i++) if (circleRect(x, y, R, ws[i])) return false;
  return true;
}

/** 车体（半径 r 的圆）从 (x1,y1) 直线开到 (x2,y2) 是否全程畅通 */
function laneFree(state, x1, y1, x2, y2, r) {
  const dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy);
  if (L < 0.5) return canStand(state, x2, y2, r);
  const n = Math.ceil(L / 9), ux = dx / L, uy = dy / L;
  for (let i = 1; i <= n; i++) {
    const t = i * L / n;
    if (!canStand(state, x1 + ux * t, y1 + uy * t, r)) return false;
  }
  return true;
}

/* ============================ 网格 A* ============================ */

function buildGrid(state) {
  const open = new Uint8Array(COLS * ROWS);
  for (let cy = 0; cy < ROWS; cy++) {
    for (let cx = 0; cx < COLS; cx++) {
      open[cy * COLS + cx] = canStand(state, cx * CELL + CELL / 2, cy * CELL + CELL / 2, NAV_R) ? 1 : 0;
    }
  }
  return open;
}

function nearestOpenCell(grid, x, y) {
  const cx0 = clamp(Math.floor(x / CELL), 0, COLS - 1), cy0 = clamp(Math.floor(y / CELL), 0, ROWS - 1);
  let best = -1, bd = Infinity;
  for (let r = 0; r <= 4 && best < 0; r++) {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const cx = cx0 + dx, cy = cy0 + dy;
        if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) continue;
        if (!grid[cy * COLS + cx]) continue;
        const d = (cx * CELL + 10 - x) * (cx * CELL + 10 - x) + (cy * CELL + 10 - y) * (cy * CELL + 10 - y);
        if (d < bd) { bd = d; best = cy * COLS + cx; }
      }
    }
  }
  return best;
}

function findPath(state, grid, sx, sy, gx, gy) {
  const s = nearestOpenCell(grid, sx, sy), g = nearestOpenCell(grid, gx, gy);
  if (s < 0 || g < 0) return null;
  const N = COLS * ROWS;
  const gs = new Float64Array(N).fill(Infinity);
  const from = new Int32Array(N).fill(-1);
  const closed = new Uint8Array(N);
  const open = [s];
  const gx0 = g % COLS, gy0 = (g / COLS) | 0;
  function h(i) {
    const dx = Math.abs(i % COLS - gx0), dy = Math.abs(((i / COLS) | 0) - gy0);
    return dx + dy + (Math.SQRT2 - 2) * Math.min(dx, dy);
  }
  gs[s] = 0;
  while (open.length) {
    let bi = 0, bf = Infinity;
    for (let k = 0; k < open.length; k++) {
      const f = gs[open[k]] + h(open[k]);
      if (f < bf) { bf = f; bi = k; }
    }
    const cur = open[bi];
    open[bi] = open[open.length - 1];
    open.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === g) break;
    const cx = cur % COLS, cy = (cur / COLS) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= COLS || ny >= ROWS) continue;
        const ni = ny * COLS + nx;
        if (closed[ni] || !grid[ni]) continue;
        if (dx && dy && (!grid[cy * COLS + nx] || !grid[ny * COLS + cx])) continue; // 不切墙角
        const ng = gs[cur] + (dx && dy ? Math.SQRT2 : 1);
        if (ng < gs[ni]) { gs[ni] = ng; from[ni] = cur; open.push(ni); }
      }
    }
  }
  if (g !== s && from[g] < 0) return null;
  const pts = [];
  for (let cur = g; cur !== -1; cur = from[cur]) {
    pts.push({ x: (cur % COLS) * CELL + CELL / 2, y: ((cur / COLS) | 0) * CELL + CELL / 2 });
  }
  pts.reverse();
  const last = pts[pts.length - 1];
  if (canStand(state, gx, gy, NAV_R) && laneFree(state, last.x, last.y, gx, gy, R_TANK + 2)) {
    pts.push({ x: gx, y: gy });
  }
  return pts;
}

/* ============================ 移动 ============================ */

/** 朝目标点走：对准了才给油；rev=true 时倒车过去（不用掉头） */
function gotoPoint(state, me, gx, gy, rev) {
  const dir = angleTo(me, { x: gx, y: gy });
  const want = rev ? wrapAngle(dir + Math.PI) : dir;
  const diff = wrapAngle(want - me.angle);
  const ok = rev ? Math.abs(diff) < 0.22 : Math.abs(diff) < 0.85;
  return { move: ok ? (rev ? -1 : 1) : 0, turn: clamp(diff / 0.24, -1, 1), fire: false };
}

/** 直线朝目标摸（无路径时的兜底） */
function steerToward(state, me, gx, gy) {
  const heading = pickHeading(state, me, angleTo(me, { x: gx, y: gy }));
  const diff = wrapAngle(heading - me.angle);
  return { move: Math.abs(diff) < 0.85 ? 1 : 0, turn: clamp(diff / 0.25, -1, 1), fire: false };
}

/** 沿 A* 路径朝目标 (gx,gy) 前进一帧（带缓存、捷径平滑、卡死脱困） */
function navStep(state, m, gx, gy) {
  const me = state.me, now = state.tick;
  let nav = m.nav;
  if (!nav) nav = m.nav = { gx: 1e9, gy: 1e9, path: null, at: -999, idx: 0 };
  const moved = Math.abs(nav.gx - gx) + Math.abs(nav.gy - gy) > 36;
  if (!nav.path || moved || now - nav.at > 50) {
    if (!m.grid) m.grid = buildGrid(state);
    const p = findPath(state, m.grid, me.x, me.y, gx, gy);
    nav.path = (p && p.length) ? p : null;
    nav.gx = gx; nav.gy = gy; nav.at = now; nav.idx = 0;
  }
  if (!nav.path) return steerToward(state, me, gx, gy);

  const path = nav.path;
  while (nav.idx < path.length - 1 && dist(me, path[nav.idx]) < 18) nav.idx++;
  let target = path[nav.idx];
  for (let j = Math.min(path.length - 1, nav.idx + 6); j > nav.idx; j--) {   // 可直达的更远路点直接跳过去
    if (laneFree(state, me.x, me.y, path[j].x, path[j].y, R_TANK + 1.5)) { nav.idx = j; target = path[j]; break; }
  }

  const diff = wrapAngle(angleTo(me, target) - me.angle);
  const aligned = Math.abs(diff) < 0.8;

  // 卡死检测：该走却走不动 → 倒车 0.33 秒并强制重新寻路
  const sp = Math.sqrt(me.vx * me.vx + me.vy * me.vy);
  if (aligned && sp < 22) m.stuck = (m.stuck || 0) + 1; else m.stuck = 0;
  if (m.stuck > 24) {
    m.stuck = 0; m.unstickUntil = now + 20;
    nav.path = null;
  }
  if (now < (m.unstickUntil || 0)) {
    return { move: -1, turn: clamp(diff / 0.25, -1, 1), fire: false };
  }

  const arrived = nav.idx === path.length - 1 && dist(me, target) < 15;
  return { move: aligned && !arrived ? 1 : 0, turn: clamp(diff / 0.25, -1, 1), fire: false };
}

/* ============================ 子弹闪避 ============================ */

/** 扫描来袭子弹：轨迹会真的打到车身（容差 22.5px）、时间在 0.95s 内、且不会先撞墙 → 威胁 */
function scanThreats(state, me) {
  const out = [], walls = state.walls;
  for (let i = 0; i < state.bullets.length; i++) {
    const b = state.bullets[i];
    if (b.mine) continue;
    const rx = me.x - b.x, ry = me.y - b.y;
    const vv = b.vx * b.vx + b.vy * b.vy;
    if (vv < 1) continue;
    const t = (rx * b.vx + ry * b.vy) / vv;
    if (t < 0 || t > 0.95) continue;
    const mx = rx - b.vx * t, my = ry - b.vy * t;
    if (mx * mx + my * my > 22.5 * 22.5) continue;   // 只会擦身（>22.5px）的子弹不用理它，站着开火就行
    if (lineBlocked(b.x, b.y, b.x + b.vx * t, b.y + b.vy * t, walls)) continue; // 先撞墙，不用怕
    out.push({ t: t });
  }
  out.sort(function (p, q) { return p.t - q.t; });
  return out;
}

/** 模拟：以朝向 h（rev 时倒车）持续操作约 1 秒，所有来袭子弹都没碰到我 → true */
function simulateEscape(state, me, h, rev, bullets) {
  let x = me.x, y = me.y, a = me.angle;
  const dt = 1 / 60, A = state.arena, walls = state.walls;
  const bs = [];
  for (let i = 0; i < bullets.length; i++) {
    const b = bullets[i];
    bs.push({ x: b.x, y: b.y, vx: b.vx, vy: b.vy, on: true });
  }
  const HIT = R_TANK + R_BUL + 0.8;                 // 真实命中半径 21px，只留 0.8px 余量，不然会白白放过能躲的子弹
  for (let s = 0; s < 62; s++) {
    const diff = wrapAngle(h - a);
    const ad = Math.abs(diff);
    a = wrapAngle(a + clamp(diff / 0.25, -1, 1) * T_RATE * dt);
    if (ad < (rev ? 0.22 : 1.15)) {
      const mv = (rev ? -SPD_B : SPD_F) * dt;
      const nx = x + Math.cos(a) * mv, ny = y + Math.sin(a) * mv;
      if (canStand(state, nx, y, R_TANK + 0.6)) x = nx;
      if (canStand(state, x, ny, R_TANK + 0.6)) y = ny;
    }
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (!b.on) continue;
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (b.x < 0 || b.y < 0 || b.x > A.w || b.y > A.h) { b.on = false; continue; }
      let hitWall = false;
      for (let w = 0; w < walls.length; w++) if (circleRect(b.x, b.y, R_BUL, walls[w])) { hitWall = true; break; }
      if (hitWall) { b.on = false; continue; }
      const dx = b.x - x, dy = b.y - y;
      if (dx * dx + dy * dy < HIT * HIT) return false;
    }
  }
  return true;
}

/** 找出能躲开所有来袭子弹的走位（16 个方向 × 前进/倒车，取转向代价最小的） */
function evade(state, me) {
  const bullets = [];
  for (let i = 0; i < state.bullets.length; i++) if (!state.bullets[i].mine) bullets.push(state.bullets[i]);
  if (!bullets.length) return null;
  let best = null;
  for (let k = 0; k < 16; k++) {
    const h = k * Math.PI / 8;
    for (let rv = 0; rv < 2; rv++) {
      const cost = Math.abs(wrapAngle(h - me.angle)) / T_RATE + (rv ? 0.35 : 0);
      if (best && cost >= best.cost) continue;
      if (simulateEscape(state, me, h, rv === 1, bullets)) best = { h: h, rev: rv === 1, cost: cost };
    }
  }
  if (!best) return null;
  // 动作必须和模拟里的规则完全一致：转向 gate 用 ±1.15（倒车 0.22），否则模拟能躲、实走却没给油
  const diff = wrapAngle(best.h - me.angle);
  const ok = best.rev ? Math.abs(diff) < 0.22 : Math.abs(diff) < 1.15;
  return { move: ok ? (best.rev ? -1 : 1) : 0, turn: clamp(diff / 0.25, -1, 1), fire: false };
}

/** 装填好了、炮口这一帧正指着预判点、弹道又干净 → 可以开火（躲子弹时也顺手还击，不白丢输出） */
function readyShot(state, me, foe, d, los) {
  if (!los || !me.ready) return false;
  let ax = foe.x, ay = foe.y, ok = false;
  if (__pred && shotClear(state, me.x, me.y, __pred.x, __pred.y)) { ax = __pred.x; ay = __pred.y; ok = true; }
  else if (shotClear(state, me.x, me.y, foe.x, foe.y)) ok = true;
  if (!ok) return false;
  const diff = wrapAngle(angleTo(me, { x: ax, y: ay }) - me.angle);
  return Math.abs(diff) < clamp(9 / Math.max(120, d), 0.018, 0.07);
}
/* ============================ 掩体利用 ============================ */

/**
 * 预判对手走向（每帧只调用一次；会更新 memory._trk）：
 *   用「实测速度 + 车头朝向 + 转向角速度」外推 t 秒后的位置：
 *   对手在前进就沿车头方向推、倒车就沿车尾方向推；它正掰车头（omega）就走弧线；
 *   前方是掩体 / 边界就回退截断（它会被迫减速、改向）。
 * 返回 { x, y, t, curX, curY }：x,y 预计命中点，t 子弹飞到那儿的飞行时间。
 */
function predictFoe(state, memory, me, foe) {
  const A = state.arena, walls = state.walls;
  const trk = memory._trk;
  let omega = 0;
  if (trk && trk.id === foe.index && state.tick > trk.tick && state.tick - trk.tick <= 6) {
    omega = wrapAngle(foe.angle - trk.angle) / ((state.tick - trk.tick) / 60);
  }
  memory._trk = { id: foe.index, tick: state.tick, angle: foe.angle };

  const sp = Math.sqrt(foe.vx * foe.vx + foe.vy * foe.vy);
  const fwd = foe.vx * Math.cos(foe.angle) + foe.vy * Math.sin(foe.angle);   // >0 前进，<0 倒车
  const dir0 = fwd >= -4 ? foe.angle : foe.angle + Math.PI;
  const w = clamp(omega, -T_RATE, T_RATE) * 0.55;
  let t = clamp(dist(me, foe) / V_BUL, 0, 1.6);
  let ax = foe.x, ay = foe.y;
  for (let k = 0; k < 2; k++) {
    let px, py;
    if (sp > 18) {
      const dd = dir0 + w * t;
      const travel = sp * t * (0.94 - 0.12 * k);
      px = foe.x + Math.cos(dd) * travel;
      py = foe.y + Math.sin(dd) * travel;
      const fg = muzzlePos(foe);
      if (shotBlocked(fg.x, fg.y, px, py, walls, PAD)) {   // 它前面是掩体：会被迫减速 / 改向
        px = foe.x + foe.vx * t * 0.45; py = foe.y + foe.vy * t * 0.45;
      }
    } else {
      px = foe.x + foe.vx * t; py = foe.y + foe.vy * t;     // 停着或换向缓冲中：当它不动
    }
    ax = clamp(px, 18, A.w - 18); ay = clamp(py, 18, A.h - 18);
    t = clamp(dist(me, { x: ax, y: ay }) / V_BUL, 0, 1.6);
  }
  return { x: ax, y: ay, t: t, curX: foe.x, curY: foe.y };
}

/** 按对手预判走向的瞄准角（打提前量；__pred 由 think 每帧更新） */
function leadAngle(me, foe, d) {
  const p = __pred || { x: foe.x + foe.vx * clamp(d / V_BUL, 0, 1.6), y: foe.y + foe.vy * clamp(d / V_BUL, 0, 1.6) };
  return angleTo(me, p);
}

/**
 * 在附近搜一个「挪一小步就能躲进去、且能挡住对手视线」的掩体点。
 * 坦克只能沿车头方向进退，所以候选方向限定在瞄准方向 ±0.8rad 以内、转向不超过 0.35s，
 * 保证躲的这一下够快（装填 0.6s 内完成），不会为了藏起来白丢一轮输出。
 * 返回 { x, y, cost } 或 null。
 */
function pickCover(state, me, foe) {
  const walls = state.walls;
  const base = angleTo(me, foe);
  let best = null;
  for (let k = -4; k <= 4; k++) {
    const off = k * 0.2;
    const h = base + off;
    const turn = Math.abs(wrapAngle(h - me.angle)) / T_RATE;
    if (turn > 0.35) continue;
    for (let s = 24; s <= 92; s += 12) {
      const x = me.x + Math.cos(h) * s, y = me.y + Math.sin(h) * s;
      if (!canStand(state, x, y, R_TANK + 1.5) || !laneFree(state, me.x, me.y, x, y, R_TANK + 1)) break;
      if (!lineBlocked(foe.x, foe.y, x, y, walls)) continue;      // 必须真的挡住对手视线
      if (dist(foe, { x: x, y: y }) < 100) continue;              // 别蹭到对手脸上
      const cost = turn + s / SPD_F;
      if (!best || cost < best.cost) best = { x: x, y: y, cost: cost };
      break;
    }
  }
  return best && best.cost < 0.5 ? best : null;
}

/* ============================ 攻击与走位 ============================ */

/** 枪口是否被墙/边界堵住（与引擎同公式：出膛点 = 车心沿车头 24px，半径 4 的圆） */
function muzzleBlocked(state, me) {
  const g = muzzlePos(me), A = state.arena;
  if (g.x < 0 || g.y < 0 || g.x > A.w || g.y > A.h) return true;
  return shotBlocked(g.x, g.y, g.x, g.y, state.walls, R_BUL);
}

/** 弹道检查：从炮口出膛，把子弹半径（4px）+ 安全余量算进去，整条弹道不擦掩体才算打得通 */
function shotClear(state, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = Math.sqrt(dx * dx + dy * dy);
  const s0 = R_TANK + 7;
  if (L < 1e-6) return !muzzleBlocked(state, { x: x1, y: y1, angle: 0 });
  const ux = dx / L, uy = dy / L;
  // 出膛点（炮口）沿这条射线方向从车心前移 s0；太近的话直接用目标点
  const gx = x1 + ux * Math.min(s0, L), gy = y1 + uy * Math.min(s0, L);
  const A = state.arena;
  if (gx < 0 || gy < 0 || gx > A.w || gy > A.h) return false;
  if (shotBlocked(gx, gy, gx, gy, state.walls, R_BUL)) return false;     // 枪口顶墙：哑火
  return !shotBlocked(gx, gy, x2, y2, state.walls, PAD);                 // 整条弹道（厚线）不擦墙
}

/** 有视野时的战斗：车头锁住预判点，远推近退（别把距离交给对手） + 装填一好就开火 */
function brawl(state, m, me, foe, d, los) {
  // 优先打「走向预判点」，弹道不通再打当前位置；都不通说明掩体挡路 → 绕出去找射界
  let ax = foe.x, ay = foe.y, aimOk = false;
  if (__pred && shotClear(state, me.x, me.y, __pred.x, __pred.y)) { ax = __pred.x; ay = __pred.y; aimOk = true; }
  else if (shotClear(state, me.x, me.y, foe.x, foe.y)) aimOk = true;
  // 连对手当前位置都打不穿（贴着墙角只露了条缝）：别站桩对墙，绕出去找干净的射界
  if (!aimOk || muzzleBlocked(state, me)) return navStep(state, m, foe.x, foe.y);

  const diff = wrapAngle(angleTo(me, { x: ax, y: ay }) - me.angle);
  const ad = Math.abs(diff);
  const tol = clamp(9 / Math.max(120, d), 0.018, 0.07);   // 越远越要求对正，否则宁可不浪费这发
  const fire = me.ready && ad < tol;
  let move = 0;
  if (ad < 0.5) {
    if (d > 460 && pathFree(state, me, me.angle, 46)) move = 1;
    else if (d < 140 && pathFree(state, me, me.angle + Math.PI, 40)) move = -1;
  }
  return { move: move, turn: clamp(diff / 0.2, -1, 1), fire: fire };
}

/* ============================ 主循环 ============================ */

/**
 * 决策优先级：
 *   ① 子弹来了先躲（模拟验证过的走位，能还击就顺手还击）
 *   ② 残血（≤40）又轮到我装填、对手马上能开火 → 侧移一小步缩到墙角后，
 *      炮口隔着墙预瞄对手，装填一好倒车探头就打
 *   ③ 没视野 → A* 绕开障碍压向对手
 *   ④ 有视野 → 锁头预判 + 远推近退走位 + 装填一好立刻开火
 */
function think(state, memory) {
  const m = memory, me = state.me, foe = state.enemy;
  if (!me.alive || !foe || !foe.alive) return IDLE;

  const walls = state.walls;
  const d = dist(me, foe);
  const los = !lineBlocked(me.x, me.y, foe.x, foe.y, walls);
  __pred = predictFoe(state, memory, me, foe);     // 先算好对手走向预判，整帧决策共用

  // ① 看到子弹来袭：模拟出「真能躲开」的转向/前后走位，躲得掉就立刻躲
  if (scanThreats(state, me).length) {
    const act = evade(state, me);
    if (act) { m.mode = 'evade'; act.fire = readyShot(state, me, foe, d, los); return act; }
  }

  // ② 残血(≤40)、我还在装填、对手马上就能开火 → 侧移一小步藏到最近的墙角后，装填好了再探头
  let plan = m.plan && m.plan.type === 'cover' ? m.plan : null;
  const wantHide = los && me.hp <= 40 && me.cooldown > 0.3 && me.cooldown > foe.cooldown + 0.12;
  if (!plan && wantHide) {
    const c = pickCover(state, me, foe);
    if (c) plan = m.plan = { type: 'cover', phase: 'go', x: c.x, y: c.y, fx: me.x, fy: me.y, at: state.tick };
  }
  if (plan) {
    const aim = leadAngle(me, foe, d);
    if (plan.phase === 'back') {
      // 探头：倒车退回原位（车头仍锁着对手），一恢复视线立刻交回 ④ 开火
      if (los || state.tick - plan.at > 110) m.plan = null;
      else {
        m.mode = 'peek';
        const act = gotoPoint(state, me, plan.fx, plan.fy, true);
        act.fire = false;
        return act;
      }
    } else if (!los) {
      // 已经藏住：原地把炮口转回对手方向预瞄；算好倒车探头要多久，装填一满正好探出去开火
      const backT = Math.min(0.42, dist(me, { x: plan.fx, y: plan.fy }) / SPD_B + 0.06);
      if (me.cooldown > backT && state.tick - plan.at < 150) {
        m.mode = 'hide';
        return { move: 0, turn: clamp(wrapAngle(aim - me.angle) / 0.25, -1, 1), fire: false };
      }
      plan.phase = 'back'; plan.at = state.tick;
      m.mode = 'peek';
      const act = gotoPoint(state, me, plan.fx, plan.fy, true);
      act.fire = false;
      return act;
    } else if (state.tick - plan.at < 50) {
      m.mode = 'hide';
      const act = gotoPoint(state, me, plan.x, plan.y, false);
      act.fire = false;
      return act;
    } else {
      m.plan = null;   // 没躲进去（被挡/来不及）：放弃，照常对枪
    }
  }

  // ③ 没视野：A* 绕开障碍压向对手（或从掩体后探身出去）
  if (!los) { m.mode = 'nav'; return navStep(state, m, foe.x, foe.y); }

  // ④ 有视野：锁头预判瞄准 + 远推近退 + 装填一好就开火
  m.mode = 'brawl';
  return brawl(state, m, me, foe, d, los);
}
