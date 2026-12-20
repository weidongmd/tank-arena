/*!
 * Tank Arena · 坦克对战引擎
 * 纯逻辑、确定性、60Hz 固定步长，不依赖任何 DOM（浏览器与 Node 均可运行）。
 * 坐标系：原点在左上角，x 向右、y 向下；angle=0 朝右，角度增大为顺时针（向右转）。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.TankEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ============================== 常量 ============================== */

  var TANK = Object.freeze({
    RADIUS: 17,            // 碰撞半径（px，圆形碰撞体，所以原地转向永远不会卡墙）
    SPEED_F: 175,          // 前进速度 px/s
    SPEED_B: 105,          // 后退速度 px/s
    TURN_RATE: 2.7,        // 转向角速度 rad/s
    FIRE_CD: 0.6,          // 开火冷却 s
    BULLET_SPEED: 640,     // 子弹速度 px/s
    BULLET_LIFE: 2.2,      // 子弹存活 s
    BULLET_RADIUS: 4,      // 子弹碰撞半径
    DAMAGE: 20,            // 单发伤害（5 发击毁）
    MAX_HP: 100,
    SHIFT_DELAY: 0.2       // 前进⇄倒车换向缓冲（秒）：换向时先停 0.2s 再反向行驶
  });

  var STEP = 1 / 60;
  var ARENA = Object.freeze({ w: 1000, h: 700 });
  var DEFAULT_TIME_LIMIT = 45;

  // 混战支持 2–8 辆坦克；颜色按阵容下标依次取用，保证同场每辆坦克配色可区分
  var MAX_TANKS = 8;
  var COLORS = Object.freeze([
    '#22d3ee', '#fb7185', '#fbbf24', '#a78bfa',
    '#34d399', '#fb923c', '#60a5fa', '#e879f9'
  ]);

  // 固定出生点位（8 个，关于场地中心点对称，四张地图上都不压掩体）；
  // 每场对位次做洗牌，每辆坦克随机分到互不相同的点位、车头朝场地中心
  var SPAWN_SPOTS = Object.freeze([
    { x: 70, y: 70 }, { x: 500, y: 70 }, { x: 930, y: 70 },
    { x: 930, y: 350 }, { x: 930, y: 630 }, { x: 500, y: 630 },
    { x: 70, y: 630 }, { x: 70, y: 350 }
  ]);

  /* ============================== 几何工具 ============================== */

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function wrapAngle(a) {
    a = (a + Math.PI) % (Math.PI * 2);
    if (a < 0) a += Math.PI * 2;
    return a - Math.PI;
  }

  function dist(a, b) {
    var dx = a.x - b.x, dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function angleTo(a, b) { return Math.atan2(b.y - a.y, b.x - a.x); }

  /** 圆与轴对齐矩形是否相交 */
  function circleHitsRect(cx, cy, cr, r) {
    var nx = cx < r.x ? r.x : (cx > r.x + r.w ? r.x + r.w : cx);
    var ny = cy < r.y ? r.y : (cy > r.y + r.h ? r.y + r.h : cy);
    var dx = cx - nx, dy = cy - ny;
    return dx * dx + dy * dy < cr * cr;
  }

  /** 线段与矩形是否相交（Liang–Barsky 裁剪）；退化线段即“点是否在墙内” */
  function segmentHitsRect(x1, y1, x2, y2, r) {
    var dx = x2 - x1, dy = y2 - y1;
    var p = [-dx, dx, -dy, dy];
    var q = [x1 - r.x, r.x + r.w - x1, y1 - r.y, r.y + r.h - y1];
    var t0 = 0, t1 = 1;
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) {
        if (q[i] < 0) return false;      // 平行且在外侧
      } else {
        var t = q[i] / p[i];
        if (p[i] < 0) {
          if (t > t1) return false;
          if (t > t0) t0 = t;
        } else {
          if (t < t0) return false;
          if (t < t1) t1 = t;
        }
      }
    }
    return true;
  }

  /** 线段是否被任意掩体挡住（bot 里用于视线 / 探路） */
  function lineBlocked(x1, y1, x2, y2, walls) {
    if (!walls) return false;
    for (var i = 0; i < walls.length; i++) {
      if (segmentHitsRect(x1, y1, x2, y2, walls[i])) return true;
    }
    return false;
  }

  /**
   * 沿 angle 方向走 len 距离是否畅通：用“车体扫掠”近似——中心线 + 左右平移一个车身半径的两条平行线，
   * 因此贴着墙平行行驶、从墙角擦过都能正确判定为可通行。
   * @param {{walls:Array, arena:{w:number,h:number}}} state
   * @param {{x:number,y:number}} me
   */
  function pathFree(state, me, angle, len) {
    var walls = state.walls, arena = state.arena;
    var ca = Math.cos(angle), sa = Math.sin(angle);
    var nx = -sa, ny = ca;                       // 行驶方向的法向（左侧为正）
    // 侧线取车身半径 + 微量余量：判定为“通”的方向，实车整步移动就走得通（不会贴墙被卡死）
    var half = TANK.RADIUS + 0.35;
    var laterals = [0, half, -half];
    for (var i = 0; i < laterals.length; i++) {
      var ox = me.x + nx * laterals[i], oy = me.y + ny * laterals[i];
      var x2 = ox + ca * len, y2 = oy + sa * len;
      if (arena && (x2 < TANK.RADIUS || y2 < TANK.RADIUS || x2 > arena.w - TANK.RADIUS || y2 > arena.h - TANK.RADIUS)) return false;
      if (lineBlocked(ox, oy, x2, y2, walls)) return false;
    }
    return true;
  }

  /**
   * 选一个“尽量接近 desired、但走得通”的行驶朝向。
   * 做法：若 desired 本身走得通直接返回；否则在 ±π 内按 0.1 rad 采样所有可通行方向，
   * 取代价最小者：
   *   代价 = 从当前车头转过去要花的弧度 + 0.25 × 偏离 desired 的弧度
   * 关键是「不先到先得」：墙边 desired 被挡时，左右两侧往往在不同偏移量才同时可行，
   * 旧实现谁先被扫到就用谁，会选到要掉头 150° 的一侧、下一帧几何一变又翻回另一侧，
   * 于是车头逐帧左右横跳（看起来就是贴墙转弯卡顿）。现在按“离当前车头最近”选，
   * 一旦朝某侧转起来就会一直沿着那一侧绕出去，转向连续不抖。
   */
  function pickHeading(state, me, desired) {
    desired = wrapAngle(desired);
    if (pathFree(state, me, desired, 56)) return desired;
    var best = null;
    for (var k = 1; k <= 32; k++) {
      var off = k * 0.1;
      for (var s = 0; s < 2; s++) {
        var a = wrapAngle(desired + (s === 0 ? off : -off));
        if (!pathFree(state, me, a, 56)) continue;
        var cost = Math.abs(wrapAngle(a - me.angle)) + off * 0.25;
        if (!best || cost < best.cost - 1e-9) best = { a: a, cost: cost };
      }
    }
    return best ? best.a : desired;
  }

  /** 点是否落在任意掩体内 */
  function pointBlocked(x, y, walls) {
    if (!walls) return false;
    for (var i = 0; i < walls.length; i++) {
      var w = walls[i];
      if (x >= w.x && x <= w.x + w.w && y >= w.y && y <= w.y + w.h) return true;
    }
    return false;
  }

  /** 炮口（出膛点）位置：车心沿车头方向 (RADIUS + 7) px，与 step 的开火逻辑一致 */
  function muzzlePos(t) {
    var d = TANK.RADIUS + 7;
    return { x: t.x + Math.cos(t.angle) * d, y: t.y + Math.sin(t.angle) * d };
  }

  /**
   * 弹道遮挡判定：线段 (x1,y1)-(x2,y2) 是否会被掩体挡住。
   * 把每块掩体按 pad 向外膨胀（近似子弹半径 + 余量；默认 BULLET_RADIUS + 0.8）再判相交，
   * 因此擦着掩体边、贴着墙角的弹道也算被挡（比中心线 lineBlocked 更保守，适合开火前自检）。
   * 传入起点=终点（x1===x2 && y1===y2）可用来判断某点是否离掩体不足 pad（如枪口顶墙）。
   */
  function shotBlocked(x1, y1, x2, y2, walls, pad) {
    if (!walls || !walls.length) return false;
    var r = (pad === undefined || pad === null) ? (TANK.BULLET_RADIUS + 0.8) : pad;
    for (var i = 0; i < walls.length; i++) {
      var w = walls[i];
      if (segmentHitsRect(x1, y1, x2, y2, { x: w.x - r, y: w.y - r, w: w.w + 2 * r, h: w.h + 2 * r })) return true;
    }
    return false;
  }

  /* ============================== 地图 ============================== */
  // 每张图只写“左半边（含中点对称的中央掩体）”，右半边由点对称 (W-x-w, H-y-h) 自动生成，
  // 保证蓝红双方 100% 公平；红方出生点 = 蓝方出生点的点对称位置、朝向相反。

  var MAP_DEFS = [
    {
      id: 'crossroads',
      name: '十字路口',
      desc: '中央掩体 + 四角立柱，正面对枪的经典图。',
      spawn: { x: 70, y: 350, a: 0 },
      half: [
        { x: 480, y: 290, w: 40, h: 120 },
        { x: 120, y: 80, w: 120, h: 120 },
        { x: 120, y: 500, w: 120, h: 120 },
        { x: 330, y: 250, w: 60, h: 200 }
      ]
    },
    {
      id: 'pinwheel',
      name: '风车',
      desc: '错落的掩体像风车叶片，绕圈卡位是王道。',
      spawn: { x: 80, y: 350, a: 0 },
      half: [
        { x: 300, y: 100, w: 220, h: 46 },
        { x: 200, y: 250, w: 46, h: 180 },
        { x: 430, y: 230, w: 70, h: 70 },
        { x: 80, y: 520, w: 70, h: 70 }
      ]
    },
    {
      id: 'corridor',
      name: '回廊',
      desc: '长墙与窄缝，考验走位与绕后。',
      spawn: { x: 70, y: 350, a: 0 },
      half: [
        { x: 220, y: 80, w: 46, h: 200 },
        { x: 360, y: 170, w: 230, h: 46 },
        { x: 470, y: 300, w: 60, h: 100 },
        { x: 80, y: 120, w: 84, h: 84 },
        { x: 360, y: 560, w: 90, h: 80 }
      ]
    },
    {
      id: 'openfield',
      name: '旷野',
      desc: '掩体稀少、对角线出生，纯拼火力与预判。',
      spawn: { x: 80, y: 80, a: Math.PI / 4 },
      half: [
        { x: 450, y: 300, w: 100, h: 100 },
        { x: 230, y: 150, w: 60, h: 60 },
        { x: 230, y: 490, w: 60, h: 60 },
        { x: 120, y: 80, w: 100, h: 40 }
      ]
    }
  ];

  function mirrorHalf(half) {
    var out = [];
    for (var i = 0; i < half.length; i++) {
      var w = half[i];
      out.push({ x: w.x, y: w.y, w: w.w, h: w.h });
      var mx = ARENA.w - w.x - w.w, my = ARENA.h - w.y - w.h;
      if (mx !== w.x || my !== w.y) out.push({ x: mx, y: my, w: w.w, h: w.h });
    }
    return out;
  }

  function getMap(id) {
    for (var i = 0; i < MAP_DEFS.length; i++) if (MAP_DEFS[i].id === id) return MAP_DEFS[i];
    return MAP_DEFS[0];
  }

  /** 出生点是否压到边界或掩体 */
  function spawnBlocked(walls, x, y, r) {
    var pad = r + 5;
    if (x < pad || y < pad || x > ARENA.w - pad || y > ARENA.h - pad) return true;
    for (var i = 0; i < walls.length; i++) if (circleHitsRect(x, y, pad, walls[i])) return true;
    return false;
  }

  /**
   * 生成 n 辆坦克的出生点：从固定点位池 SPAWN_SPOTS 中洗牌，
   * 每辆坦克随机分到一个互不相同的点位，车头一律朝向场地中心；
   * rng 由对局 seed 驱动（同 seed 完全复现）。被掩体挡住的点位会跳过。
   */
  function computeSpawns(walls, n, rng) {
    var cx = ARENA.w / 2, cy = ARENA.h / 2;
    var pool = [];
    for (var s = 0; s < SPAWN_SPOTS.length; s++) {
      var p = SPAWN_SPOTS[s];
      if (!spawnBlocked(walls, p.x, p.y, TANK.RADIUS)) pool.push({ x: p.x, y: p.y });
    }
    if (rng) {
      // Fisher–Yates 洗牌
      for (var i = pool.length - 1; i > 0; i--) {
        var j = Math.floor(rng() * (i + 1));
        var tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
    }
    var out = [];
    for (var q = 0; q < n; q++) {
      var pt = pool[q] || SPAWN_SPOTS[q % SPAWN_SPOTS.length];
      out.push({ x: pt.x, y: pt.y, a: Math.atan2(cy - pt.y, cx - pt.x) });
    }
    return out;
  }

  /* ============================== 随机数 ============================== */

  /** mulberry32：给定 seed 完全可复现；不传 seed 时用时间 + Math.random 取种 */
  function createRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      var t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomSeed() {
    var t = Date.now() >>> 0;
    var r = (typeof Math.random === 'function') ? ((Math.random() * 0x100000000) >>> 0) : 0;
    var s = (t ^ r ^ ((t << 13) >>> 0) ^ (r << 7)) >>> 0;
    return s || 1;
  }

  /* ============================== 对局 ============================== */

  /**
   * 创建一场 2–8 辆坦克的混战（自由混战：除自己外所有坦克都是敌人）。
   * 每场默认用随机 seed 给「固定出生点位池」洗牌：每辆坦克随机分到一个互不相同的点位、
   * 车头朝场地中心，因此同图同阵容连打不会每次同一剧本；传入 seed 可完全复现。
   * @param {{mapId?:string, timeLimit?:number, tanks:Array, seed?:number}} opts
   */
  function createMatch(opts) {
    opts = opts || {};
    var list = opts.tanks || [];
    if (list.length < 2 || list.length > MAX_TANKS) {
      throw new Error('createMatch 支持 2–' + MAX_TANKS + ' 辆坦克（传入 ' + list.length + ' 辆）');
    }
    var map = getMap(opts.mapId);
    // 深拷贝一份，避免引擎内部状态改动地图定义
    var walls = mirrorHalf(map.half);
    var seed = (opts.seed !== undefined && opts.seed !== null) ? (Number(opts.seed) >>> 0) : randomSeed();
    var spawns = computeSpawns(walls, list.length, createRng(seed));
    var tanks = list.map(function (cfg, i) {
      var sp = spawns[i];
      return {
        id: cfg.id || ('t' + i),
        name: cfg.name || ('坦克' + (i + 1)),
        color: cfg.color || COLORS[i % COLORS.length],
        x: sp.x, y: sp.y, angle: sp.a, vx: 0, vy: 0,
        hp: TANK.MAX_HP, maxHp: TANK.MAX_HP, cooldown: 0, alive: true,
        moveDir: 0, shiftTo: 0, shiftLeft: 0,   // 当前挂挡方向 / 换向目标 / 换向缓冲剩余秒
        stats: { shots: 0, hits: 0, dmg: 0, kills: 0 }
      };
    });
    return {
      mapId: map.id, mapName: map.name,
      seed: seed,
      arena: { w: ARENA.w, h: ARENA.h },
      walls: walls,
      tanks: tanks,
      bullets: [],
      nextBulletId: 1,
      tick: 0,
      time: 0,
      timeLimit: opts.timeLimit || DEFAULT_TIME_LIMIT,
      timeLeft: opts.timeLimit || DEFAULT_TIME_LIMIT,
      events: [],
      finished: false,
      result: null
    };
  }

  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }

  /** 某辆坦克能否占据 (x,y)：不出界、不压掩体、不压其它存活坦克 */
  function canOccupy(state, x, y, selfIdx) {
    var r = TANK.RADIUS, W = state.arena.w, H = state.arena.h;
    if (x < r || y < r || x > W - r || y > H - r) return false;
    var walls = state.walls;
    for (var i = 0; i < walls.length; i++) {
      if (circleHitsRect(x, y, r, walls[i])) return false;
    }
    var tanks = state.tanks;
    var minD = r * 2 - 0.02;
    for (var j = 0; j < tanks.length; j++) {
      if (j === selfIdx) continue;
      var t = tanks[j];
      if (!t.alive) continue;
      var dx = x - t.x, dy = y - t.y;
      if (dx * dx + dy * dy < minD * minD) return false;
    }
    return true;
  }

  /**
   * 推进一帧（1/60 s）。
   * @param {object} state
   * @param {Array<{move?:number,turn?:number,fire?:boolean}>} actions 与 state.tanks 对齐
   */
  function step(state, actions) {
    if (state.finished) return state;
    var dt = STEP;
    var W = state.arena.w, H = state.arena.h;
    var tanks = state.tanks, walls = state.walls, events = state.events;
    var i, j, t, a;

    /* ---------- 1. 操作坦克 ---------- */
    for (i = 0; i < tanks.length; i++) {
      t = tanks[i];
      if (!t.alive) { t.vx = 0; t.vy = 0; continue; }
      a = (actions && actions[i]) || {};
      var turn = clamp(num(a.turn, 0), -1, 1);
      var move = clamp(num(a.move, 0), -1, 1);
      if (Math.abs(turn) < 0.015) turn = 0;

      var px = t.x, py = t.y;
      if (turn !== 0) t.angle = wrapAngle(t.angle + turn * TANK.TURN_RATE * dt);

      /* 换向缓冲：前进⇄倒车不能瞬间切换，先停 SHIFT_DELAY 秒再反向；
         同向继续给油、缓冲中反悔回原方向都立即生效，转向与开火不受影响。 */
      var wantDir = move >= 0.015 ? 1 : (move <= -0.015 ? -1 : 0);
      if (t.shiftLeft > 0) {
        t.shiftLeft -= dt;
        if (t.shiftLeft <= 1e-9) { t.shiftLeft = 0; t.moveDir = t.shiftTo; }
      }
      if (wantDir !== 0) {
        if (wantDir === t.moveDir) {
          t.shiftLeft = 0;                        // 同向 / 缓冲中反悔：立即生效
        } else if (t.moveDir === 0) {
          t.moveDir = wantDir;                    // 开局第一次挂挡直接走
        } else if (t.shiftLeft <= 0) {
          t.shiftLeft = TANK.SHIFT_DELAY;         // 开始换向缓冲
          t.shiftTo = wantDir;
        }
      }
      var driving = wantDir !== 0 && wantDir === t.moveDir && t.shiftLeft <= 0;
      if (driving) {
        var sp = move * (wantDir > 0 ? TANK.SPEED_F : TANK.SPEED_B);
        var nx = t.x + Math.cos(t.angle) * sp * dt;
        var ny = t.y + Math.sin(t.angle) * sp * dt;
        // 整步碰撞：车身整体能进才移动；斜着顶到墙/其他坦克就停住，不再分轴沿障碍滑行
        if (canOccupy(state, nx, ny, i)) { t.x = nx; t.y = ny; }
      }
      // 实际速度（被挡住 / 换向缓冲中为 0），供 AI 预判
      t.vx = (t.x - px) / dt;
      t.vy = (t.y - py) / dt;

      if (t.cooldown > 0) t.cooldown = Math.max(0, t.cooldown - dt);

      if (a.fire && t.cooldown <= 0) {
        t.cooldown = TANK.FIRE_CD;
        var ca = Math.cos(t.angle), sa = Math.sin(t.angle);
        var bx = t.x + ca * (TANK.RADIUS + 7);
        var by = t.y + sa * (TANK.RADIUS + 7);
        t.stats.shots++;
        var inWall = bx < 0 || by < 0 || bx > W || by > H;
        if (!inWall) {
          for (j = 0; j < walls.length; j++) {
            if (circleHitsRect(bx, by, TANK.BULLET_RADIUS, walls[j])) { inWall = true; break; }
          }
        }
        if (inWall) {
          // 枪口顶进墙里：子弹直接熄灭，不能贴墙穿射
          events.push({ t: 'fizzle', x: bx, y: by, owner: i });
        } else {
          state.bullets.push({
            id: state.nextBulletId++, owner: i,
            x: bx, y: by, vx: ca * TANK.BULLET_SPEED, vy: sa * TANK.BULLET_SPEED,
            life: TANK.BULLET_LIFE
          });
          events.push({ t: 'shot', x: bx, y: by, a: t.angle, owner: i });
        }
      }
    }

    /* ---------- 2. 子弹 ---------- */
    var bullets = state.bullets;
    var hasDead = false;
    for (i = 0; i < bullets.length; i++) {
      var b = bullets[i];
      if (b.dead) { hasDead = true; continue; }
      b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt;

      if (b.life <= 0) { b.dead = true; hasDead = true; continue; }

      if (b.x < 0 || b.y < 0 || b.x > W || b.y > H) {
        b.dead = true; hasDead = true;
        events.push({ t: 'blocked', x: clamp(b.x, 0, W), y: clamp(b.y, 0, H), owner: b.owner, kind: 'edge' });
        continue;
      }

      var hitWall = false;
      for (j = 0; j < walls.length; j++) {
        if (circleHitsRect(b.x, b.y, TANK.BULLET_RADIUS, walls[j])) { hitWall = true; break; }
      }
      if (hitWall) {
        b.dead = true; hasDead = true;
        events.push({ t: 'blocked', x: b.x, y: b.y, owner: b.owner, kind: 'wall' });
        continue;
      }

      for (j = 0; j < tanks.length; j++) {
        if (j === b.owner) continue;              // 自己的子弹永远不会伤到自己
        var tg = tanks[j];
        if (!tg.alive) continue;
        var dx = b.x - tg.x, dy = b.y - tg.y;
        var rr = TANK.RADIUS + TANK.BULLET_RADIUS;
        if (dx * dx + dy * dy <= rr * rr) {
          b.dead = true; hasDead = true;
          tg.hp = Math.max(0, tg.hp - TANK.DAMAGE);
          var ownerTank = tanks[b.owner];
          if (ownerTank) { ownerTank.stats.hits++; ownerTank.stats.dmg += TANK.DAMAGE; }
          events.push({ t: 'hit', x: b.x, y: b.y, target: j, owner: b.owner, dmg: TANK.DAMAGE, hp: tg.hp });
          if (tg.hp <= 0) {
            tg.alive = false; tg.vx = 0; tg.vy = 0;
            if (ownerTank) ownerTank.stats.kills++;
            events.push({ t: 'kill', x: tg.x, y: tg.y, target: j, owner: b.owner, color: tg.color, crash: false });
          }
          break;
        }
      }
    }
    if (hasDead) state.bullets = bullets.filter(function (x) { return !x.dead; });

    /* ---------- 3. 计时与胜负 ---------- */
    state.tick++;
    state.time += dt;
    state.timeLeft = Math.max(0, state.timeLimit - state.time);
    checkEnd(state);

    // 事件队列只保留本帧新增（调用方每帧消费），同时防止异常情况下无限增长
    if (events.length > 300) events.splice(0, events.length - 300);
    return state;
  }

  function aliveIndices(state) {
    var out = [];
    for (var i = 0; i < state.tanks.length; i++) if (state.tanks[i].alive) out.push(i);
    return out;
  }

  function checkEnd(state) {
    if (state.finished) return;
    var alive = aliveIndices(state);
    if (alive.length <= 1) {
      if (alive.length === 1) finish(state, alive[0], 'kill');
      else finish(state, null, 'draw');
      return;
    }
    if (state.time >= state.timeLimit - 1e-9) {
      var best = -1, winner = null, tie = false;
      for (var k = 0; k < alive.length; k++) {
        var hp = state.tanks[alive[k]].hp;
        if (hp > best) { best = hp; winner = alive[k]; tie = false; }
        else if (hp === best) tie = true;
      }
      finish(state, tie ? null : winner, tie ? 'draw' : 'time');
    }
  }

  function finish(state, winner, reason) {
    state.finished = true;
    state.result = {
      winner: winner,   // 0 / 1，平局为 null
      reason: reason,   // 'kill' | 'time' | 'draw' | 'crash'
      time: state.time,
      hp: state.tanks.map(function (t) { return t.hp; })
    };
  }

  /** 外部强制判负（AI 崩溃 / 超时 / 违规） */
  function eliminate(state, index, reason) {
    if (state.finished) return;
    var t = state.tanks[index];
    if (!t || !t.alive) return;
    t.hp = 0; t.alive = false; t.vx = 0; t.vy = 0;
    state.events.push({
      t: 'kill', x: t.x, y: t.y, target: index, owner: -1,
      color: t.color, crash: true, reason: reason || 'crash'
    });
    checkEnd(state);
    if (state.result) {
      state.result.crash = index;
      state.result.reason = 'crash';
    }
  }

  /* ============================== 快照（提供给 AI） ============================== */

  function round(v, n) {
    var m = Math.pow(10, n);
    return Math.round(v * m) / m;
  }

  function tankView(t, idx, isMe) {
    return {
      index: idx, id: t.id, name: t.name,
      x: round(t.x, 2), y: round(t.y, 2), angle: round(t.angle, 4),
      vx: round(t.vx, 2), vy: round(t.vy, 2),
      hp: t.hp, maxHp: t.maxHp,
      cooldown: round(t.cooldown, 3), ready: t.cooldown <= 0,
      moveDir: t.moveDir, shiftLeft: round(t.shiftLeft, 3),
      alive: t.alive, isMe: !!isMe
    };
  }

  /**
   * 生成给第 selfIdx 辆坦克的 AI 的状态快照（纯数据，可结构化克隆）。
   * 混战兼容：enemies 是除自己外的全部坦克（含已阵亡的）；
   *           enemy 指向“最近的存活对手”（1v1 时就是唯一的对手），旧 1v1 代码无需修改。
   */
  function snapshot(state, selfIdx) {
    var enemies = [];
    var meT = state.tanks[selfIdx];
    var nearest = null, nearestD = Infinity;
    for (var i = 0; i < state.tanks.length; i++) {
      if (i === selfIdx) continue;
      var t = state.tanks[i];
      var view = tankView(t, i, false);
      enemies.push(view);
      if (t.alive && meT) {
        var ddx = t.x - meT.x, ddy = t.y - meT.y;
        var d2 = ddx * ddx + ddy * ddy;
        if (d2 < nearestD - 1e-6) { nearestD = d2; nearest = view; }
      }
    }
    var bullets = [];
    for (var k = 0; k < state.bullets.length; k++) {
      var b = state.bullets[k];
      bullets.push({
        x: round(b.x, 2), y: round(b.y, 2),
        vx: round(b.vx, 2), vy: round(b.vy, 2),
        owner: b.owner, mine: b.owner === selfIdx
      });
    }
    var walls = [];
    for (var w = 0; w < state.walls.length; w++) {
      var wl = state.walls[w];
      walls.push({ x: wl.x, y: wl.y, w: wl.w, h: wl.h });
    }
    return {
      tick: state.tick,
      time: round(state.time, 3),
      timeLeft: round(Math.max(0, state.timeLimit - state.time), 3),
      arena: { w: state.arena.w, h: state.arena.h },
      walls: walls,
      me: tankView(state.tanks[selfIdx], selfIdx, true),
      enemies: enemies,
      enemy: nearest || enemies[0] || null,   // 最近的存活对手（没有存活对手时退回第一个）
      bullets: bullets
    };
  }

  return {
    TANK: TANK,
    STEP: STEP,
    ARENA: ARENA,
    MAPS: MAP_DEFS,
    getMap: getMap,
    MAX_TANKS: MAX_TANKS,
    COLORS: COLORS,
    SPAWN_SPOTS: SPAWN_SPOTS,
    createMatch: createMatch,
    step: step,
    eliminate: eliminate,
    snapshot: snapshot,
    finish: finish,
    helpers: {
      clamp: clamp,
      wrapAngle: wrapAngle,
      dist: dist,
      angleTo: angleTo,
      circleHitsRect: circleHitsRect,
      segmentHitsRect: segmentHitsRect,
      lineBlocked: lineBlocked,
      pointBlocked: pointBlocked,
      pathFree: pathFree,
      pickHeading: pickHeading,
      muzzlePos: muzzlePos,
      shotBlocked: shotBlocked
    }
  };
});
