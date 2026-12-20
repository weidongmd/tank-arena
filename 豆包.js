// ===== 进阶坦克 AI：攻防一体型 =====
// 核心能力：预判射击 | 子弹规避 | 障碍绕行 | 掩体利用
// 决策优先级：紧急避弹 > 战术掩体 > 交战输出

// ------------------------------
// 工具函数：计算最具威胁的子弹
// ------------------------------
function getMostThreateningBullet(me, bullets, tankRadius) {
  let minHitTime = Infinity;
  let threat = null;
  const safetyMargin = tankRadius * 1.3; // 碰撞安全余量

  for (const bullet of bullets) {
    const dx = bullet.x - me.x;
    const dy = bullet.y - me.y;
    const vx = bullet.vx;
    const vy = bullet.vy;

    // 二次方程求解子弹命中时间
    const a = vx * vx + vy * vy;
    if (a === 0) continue;
    const b = 2 * (dx * vx + dy * vy);
    const c = dx * dx + dy * dy - safetyMargin * safetyMargin;
    const delta = b * b - 4 * a * c;
    if (delta < 0) continue; // 轨迹不相交，无威胁

    const sqrtDelta = Math.sqrt(delta);
    const t1 = (-b - sqrtDelta) / (2 * a);
    const t2 = (-b + sqrtDelta) / (2 * a);

    // 取最早的有效命中时间（忽略已经贴脸的子弹）
    let hitTime = Infinity;
    if (t1 > 0.05) hitTime = t1;
    if (t2 > 0.05 && t2 < hitTime) hitTime = t2;

    if (hitTime < minHitTime) {
      minHitTime = hitTime;
      threat = { bullet, timeToHit: hitTime };
    }
  }
  return threat;
}

// ------------------------------
// 工具函数：寻找最近的可用掩体
// ------------------------------
function findNearestCover(me, foe, walls) {
  let bestPos = null;
  let minDist = Infinity;
  const offsetFromWall = 45; // 与掩体保持的距离

  for (const wall of walls) {
    // 计算掩体中心点
    const cx = wall.x + wall.w / 2;
    const cy = wall.y + wall.h / 2;
    // 计算「敌人→掩体」的方向，反方向就是掩体后方
    const angleFoeToWall = angleTo(foe, { x: cx, y: cy });
    // 掩体后方的安全点
    const coverX = cx + Math.cos(angleFoeToWall) * (wall.w / 2 + offsetFromWall);
    const coverY = cy + Math.sin(angleFoeToWall) * (wall.h / 2 + offsetFromWall);

    // 验证：站在该点确实会被墙挡住敌人视线
    if (lineBlocked(foe.x, foe.y, coverX, coverY, walls)) {
      const distToCover = dist(me, { x: coverX, y: coverY });
      // 筛选：距离合适，不是无意义的近点
      if (distToCover < minDist && distToCover > 30) {
        minDist = distToCover;
        bestPos = { x: coverX, y: coverY };
      }
    }
  }
  return bestPos;
}

// ------------------------------
// 主逻辑：每帧执行
// ------------------------------
function think(state, memory) {
  const me = state.me;
  const foe = state.enemy;
  if (!foe || !foe.alive) return { move: 0, turn: 0, fire: false };

  // ========== 常量配置 ==========
  const TANK_RADIUS = TANK.RADIUS || 20;
  const BULLET_EVADE_THRESHOLD = 1.1; // 子弹命中时间小于该值触发紧急规避（秒）
  const IDEAL_COMBAT_DIST = 320;      // 理想交战距离
  const STATE_COOLDOWN = 0.25;        // 状态切换冷却，防止频繁抖动

  // ========== 初始化记忆状态机 ==========
  if (!memory.initialized) {
    memory.state = 'combat'; // combat / evade / cover
    memory.stateDuration = 0;
    memory.initialized = true;
  }
  memory.stateDuration += 1 / 60;

  // ========== 1. 基础感知：敌情与瞄准 ==========
  const distToFoe = dist(me, foe);
  // 子弹飞行时间预判，距离越远提前量越大
  const flightTime = Math.min(0.5, distToFoe / TANK.BULLET_SPEED);
  // 预判敌人位置（考虑敌方移动速度）
  const predictPos = {
    x: foe.x + foe.vx * flightTime,
    y: foe.y + foe.vy * flightTime
  };
  const aimAngle = angleTo(me, predictPos);
  const aimDiff = wrapAngle(aimAngle - me.angle);
  const hasLOS = !lineBlocked(me.x, me.y, foe.x, foe.y, state.walls); // 视线是否畅通

  // ========== 2. 环境感知：子弹与掩体 ==========
  const bulletThreat = getMostThreateningBullet(me, state.bullets || [], TANK_RADIUS);
  const nearestCover = findNearestCover(me, foe, state.walls);

  // ========== 3. 决策与行为执行 ==========
  let targetHeading;
  let moveSpeed = 0;
  let shouldFire = false;

  // ---- 最高优先级：紧急规避子弹 ----
  if (bulletThreat && bulletThreat.timeToHit < BULLET_EVADE_THRESHOLD) {
    if (memory.state !== 'evade') {
      memory.state = 'evade';
      memory.stateDuration = 0;
    }

    // 子弹飞行方向
    const bulletDir = Math.atan2(bulletThreat.bullet.vy, bulletThreat.bullet.vx);
    // 生成左右两个垂直规避方向
    const evadeLeft = wrapAngle(bulletDir + Math.PI / 2);
    const evadeRight = wrapAngle(bulletDir - Math.PI / 2);
    // 用pickHeading筛选出不会撞墙的方向，选转向成本更低的一侧
    const headLeft = pickHeading(state, me, evadeLeft);
    const headRight = pickHeading(state, me, evadeRight);
    targetHeading = Math.abs(wrapAngle(headLeft - me.angle)) < Math.abs(wrapAngle(headRight - me.angle))
      ? headLeft : headRight;

    moveSpeed = 1; // 全速规避
  }

  // ---- 次优先级：利用掩体 ----
  else if (
    (memory.state === 'evade' && memory.stateDuration < STATE_COOLDOWN) ||
    (hasLOS && nearestCover && distToFoe < IDEAL_COMBAT_DIST * 1.6)
  ) {
    if (memory.state !== 'cover' && memory.state !== 'evade') {
      memory.state = 'cover';
      memory.stateDuration = 0;
    }

    // 朝掩体位置移动，接近时减速
    targetHeading = pickHeading(state, me, angleTo(me, nearestCover));
    const distToCover = dist(me, nearestCover);
    moveSpeed = distToCover > 50 ? 0.75 : 0.3;

    // 掩体边缘可以偷炮：如果还能看到敌人，就边靠掩体边开火
    if (hasLOS && Math.abs(aimDiff) < 0.1) {
      shouldFire = true;
    }
  }

  // ---- 基础状态：交战输出 ----
  else {
    if (memory.state !== 'combat') {
      memory.state = 'combat';
      memory.stateDuration = 0;
    }

    // 距离控制：太远前进，太近后退，保持理想交战距离
    const distOffset = distToFoe - IDEAL_COMBAT_DIST;
    targetHeading = pickHeading(state, me, aimAngle);

    if (Math.abs(distOffset) > 60) {
      moveSpeed = clamp(distOffset / 120, -0.8, 0.8);
    } else {
      moveSpeed = 0; // 距离合适，原地精准瞄准
    }

    // 开火条件：视线畅通 + 炮口偏差小
    shouldFire = hasLOS && Math.abs(aimDiff) < 0.08;
  }

  // ========== 4. 输出控制 ==========
  const headingDiff = wrapAngle(targetHeading - me.angle);
  const turnOutput = clamp(headingDiff / 0.3, -1, 1);
  // 大角度转向时不前进，原地转向更快对准目标
  const moveOutput = Math.abs(headingDiff) < 0.8 ? moveSpeed : 0;

  return {
    move: moveOutput,
    turn: turnOutput,
    fire: shouldFire
  };
}
