// ===== 灵活战术坦克 AI（360° 评分器 / 相对速度多弹避让 / 动态伸缩炮）=====
function think(state, memory) {
  const me = state.me;
  if (!me || me.alive === false) return { move: 0, turn: 0, fire: false };

  if (memory.tick === undefined) {
    memory.tick = 0;
    memory.lastFireTick = -100;
    memory.strafeDir = 1;
    memory.strafeTimer = 0;
    memory.flankDir = 1;
    memory.flankTimer = 0;
    memory.lastHeading = me.angle;
    memory.moveSign = 1;
    memory.stuckTicks = 0;
    memory.unstuckTicks = 0;
    memory.lastX = me.x;
    memory.lastY = me.y;
    memory.prevTargetId = null;
    memory.prevVx = 0;
    memory.prevVy = 0;
  }
  memory.tick++;

  // 1. 目标选择（兼容 1v1 与多目标）
  const enemies = (state.enemies && state.enemies.length)
    ? state.enemies.filter(e => e && e.alive)
    : (state.enemy && state.enemy.alive ? [state.enemy] : []);
  if (enemies.length === 0) return { move: 0, turn: 0, fire: false };

  let foe = enemies[0];
  let bestTargetScore = Infinity;
  for (const e of enemies) {
    const ed = dist(me, e);
    const eLos = !lineBlocked(me.x, me.y, e.x, e.y, state.walls);
    const hpBonus = (typeof e.hp === "number") ? e.hp * 2 : 0;
    const score = ed + (eLos ? 0 : 170) + hpBonus;
    if (score < bestTargetScore) {
      bestTargetScore = score;
      foe = e;
    }
  }

  const d = dist(me, foe);
  const bulletSpeed = (typeof TANK !== "undefined" && TANK.BULLET_SPEED) ? TANK.BULLET_SPEED : 450;
  const estMoveSpeed = (typeof TANK !== "undefined" && TANK.SPEED) ? TANK.SPEED : 150;

  // 2. 迭代弹道预判 + 防墙角空放
  const foeId = foe.id ?? 0;
  let ax = 0, ay = 0;
  if (memory.prevTargetId === foeId) {
    ax = clamp((foe.vx - memory.prevVx) * 60, -260, 260);
    ay = clamp((foe.vy - memory.prevVy) * 60, -260, 260);
  }
  memory.prevTargetId = foeId;
  memory.prevVx = foe.vx || 0;
  memory.prevVy = foe.vy || 0;

  let t = Math.min(0.45, d / bulletSpeed);
  let aim = { x: foe.x, y: foe.y };
  for (let i = 0; i < 3; i++) {
    const tAcc = Math.min(t, 0.18);
    aim = {
      x: foe.x + (foe.vx || 0) * t + 0.5 * ax * tAcc * tAcc * 0.28,
      y: foe.y + (foe.vy || 0) * t + 0.5 * ay * tAcc * tAcc * 0.28
    };
    t = Math.min(0.5, dist(me, aim) / bulletSpeed);
  }

  const los = !lineBlocked(me.x, me.y, foe.x, foe.y, state.walls);
  // 若视线通畅但预判点甩进墙后，折半回退预判量，防止打在掩体角上
  if (los && lineBlocked(me.x, me.y, aim.x, aim.y, state.walls)) {
    const halfAim = { x: (foe.x + aim.x) * 0.5, y: (foe.y + aim.y) * 0.5 };
    aim = lineBlocked(me.x, me.y, halfAim.x, halfAim.y, state.walls)
      ? { x: foe.x, y: foe.y }
      : halfAim;
  }

  const aimAngle = angleTo(me, aim);
  const toFoeAngle = angleTo(me, foe);
  const diff = wrapAngle(aimAngle - me.angle);

  const checkDist = Math.min(d, 65);
  const barrelBlocked = lineBlocked(
    me.x, me.y,
    me.x + Math.cos(me.angle) * checkDist,
    me.y + Math.sin(me.angle) * checkDist,
    state.walls
  );

  // 3. 卡墙检测与脱困
  const moved = Math.hypot(me.x - memory.lastX, me.y - memory.lastY);
  if (memory.tick % 12 === 0) {
    if (moved < 3 && Math.abs(memory.lastMove || 0) > 0.35) {
      memory.stuckTicks++;
    } else {
      memory.stuckTicks = 0;
    }
    memory.lastX = me.x;
    memory.lastY = me.y;
  }

  if (memory.stuckTicks >= 2 && memory.unstuckTicks <= 0) {
    memory.unstuckTicks = 20;
    memory.stuckTicks = 0;
    memory.strafeDir *= -1;
    memory.flankDir *= -1;
    memory.flankTimer = 140;
  }

  if (memory.unstuckTicks > 0) {
    memory.unstuckTicks--;
    return {
      move: -1,
      turn: memory.strafeDir * 0.9,
      fire: los && !barrelBlocked && Math.abs(diff) < 0.1
    };
  }

  // 4. 收集所有需要规避的敌方来袭子弹
  const threats = [];
  let minThreatTime = Infinity;
  if (Array.isArray(state.bullets)) {
    for (const b of state.bullets) {
      if (!b) continue;
      const isMine =
        (me.id !== undefined && b.ownerId !== undefined && b.ownerId === me.id) ||
        (me.team !== undefined && b.team !== undefined && b.team === me.team) ||
        (b.owner === me);
      if (isMine) continue;

      const bvx = (b.vx !== undefined) ? b.vx : Math.cos(b.angle || 0) * (b.speed || bulletSpeed);
      const bvy = (b.vy !== undefined) ? b.vy : Math.sin(b.angle || 0) * (b.speed || bulletSpeed);
      const bSpeedSq = bvx * bvx + bvy * bvy;
      if (bSpeedSq < 1) continue;

      const rx = me.x - b.x;
      const ry = me.y - b.y;
      const proj = (rx * bvx + ry * bvy) / bSpeedSq;
      if (proj <= 0.01 || proj > 0.85) continue;

      const missNow = Math.hypot(rx - bvx * proj, ry - bvy * proj);
      if (missNow > 95) continue; // 明显偏离很远的子弹忽略
      if (lineBlocked(b.x, b.y, me.x, me.y, state.walls)) continue;

      threats.push({ bx: b.x, by: b.y, bvx, bvy });
      if (missNow < 50 && proj < minThreatTime) {
        minThreatTime = proj;
      }
    }
  }
  const hasUrgentBullet = minThreatTime < 0.42;

  // 5. 动态节奏：冷却期、血量优势、敌方枪口威胁
  const sinceFire = memory.tick - memory.lastFireTick;
  const onCooldown = sinceFire < 25;   // 刚开火，偏躲避与找掩体
  const readyToFire = sinceFire >= 25; // 即将/已经装好，偏探头与开火

  // 血量优势时更积极拉近，劣势时更偏向保距卡掩体
  let hpAdvantage = 0;
  if (typeof me.hp === "number" && typeof foe.hp === "number") {
    hpAdvantage = clamp((me.hp - foe.hp) / Math.max(me.hp, foe.hp, 1), -1, 1);
  }
  const idealDist = 250 - hpAdvantage * 65;

  // 检测敌人炮口是否正对着自己（用于提前预判躲弹）
  const foeAimingAtMe = los && typeof foe.angle === "number" &&
    Math.abs(wrapAngle(angleTo(foe, me) - foe.angle)) < 0.28;

  if (los) {
    memory.flankTimer = 0;
    memory.strafeTimer--;
    if (memory.strafeTimer <= 0) {
      memory.strafeDir *= -1;
      memory.strafeTimer = (foeAimingAtMe ? 24 : 38) + ((memory.tick * 13) % 30);
    }
  } else {
    memory.flankTimer--;
    // 无视线时锁定一个能更快绕出去的侧翼方向
    if (memory.flankTimer <= 0) {
      let bestSide = memory.flankDir;
      let bestSideScore = -Infinity;
      for (const side of [1, -1]) {
        let s = 0;
        for (const off of [0.6, 1.0, 1.4, 1.8]) {
          const ang = wrapAngle(toFoeAngle + side * off);
          for (const pd of [85, 145]) {
            const px = me.x + Math.cos(ang) * pd;
            const py = me.y + Math.sin(ang) * pd;
            if (!lineBlocked(me.x, me.y, px, py, state.walls)) {
              s += 12;
              if (!lineBlocked(px, py, foe.x, foe.y, state.walls)) {
                s += 110 - off * 18;
              }
            }
          }
        }
        if (s > bestSideScore) {
          bestSideScore = s;
          bestSide = side;
        }
      }
      memory.flankDir = bestSide;
      memory.flankTimer = 140;
    }
  }

  // 6. 360° 候选方向统一评分器
  const candidateCount = 16;
  let bestAngle = toFoeAngle;
  let bestScore = -Infinity;

  for (let i = 0; i < candidateCount; i++) {
    const ang = wrapAngle(toFoeAngle + (i * Math.PI * 2) / candidateCount);
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const mvx = cosA * estMoveSpeed;
    const mvy = sinA * estMoveSpeed;

    let score = 0;

    // (a) 地形通畅度：短步/中步是否撞墙
    const nearX = me.x + cosA * 55, nearY = me.y + sinA * 55;
    const farX = me.x + cosA * 105, farY = me.y + sinA * 105;
    const nearClear = !lineBlocked(me.x, me.y, nearX, nearY, state.walls);
    const farClear = nearClear && !lineBlocked(me.x, me.y, farX, farY, state.walls);
    if (!nearClear) score -= 260;
    else if (!farClear) score -= 55;
    else score += 20;

    // (b) 相对速度多弹避让（核心灵活性：同时躲多颗子弹）
    for (const th of threats) {
      const rx = me.x - th.bx;
      const ry = me.y - th.by;
      const rvx = th.bvx - mvx;
      const rvy = th.bvy - mvy;
      const rSq = rvx * rvx + rvy * rvy;
      if (rSq < 1) continue;
      const tRel = (rx * rvx + ry * rvy) / rSq;
      if (tRel <= 0 || tRel > 0.78) continue;
      const missRel = Math.hypot(rx - rvx * tRel, ry - rvy * tRel);
      if (missRel < 44) {
        score -= (420 * (1 - tRel / 0.85) + 180) * (1 - missRel / 50);
      } else {
        score += Math.min(45, (missRel - 44) * 0.9);
      }
    }

    // (c) 掩体与视线价值（伸缩炮）
    if (nearClear) {
      const pX = farClear ? farX : nearX;
      const pY = farClear ? farY : nearY;
      const pLos = !lineBlocked(pX, pY, foe.x, foe.y, state.walls);

      if (onCooldown || hasUrgentBullet || foeAimingAtMe) {
        // 冷却期/被瞄准/被子弹威胁时：有掩体遮挡大大加分
        if (!pLos) score += onCooldown ? 95 : 60;
      } else {
        // 装好弹时：能拉出视线攻击敌人大大加分
        if (pLos) score += 90;
      }
    }

    // (d) 距离与蛇皮横向机动
    const rel = wrapAngle(ang - toFoeAngle); // 0=贴脸, PI=远离, ±PI/2=横向
    const radialMove = Math.cos(rel);
    const tangentMove = Math.sin(rel);

    if (los) {
      // 平滑距离控制：太远想靠近，太近想拉开
      const distErr = clamp((d - idealDist) / 140, -1, 1);
      score += radialMove * distErr * (onCooldown ? 28 : 42);
      // 横向蛇皮（被敌人瞄准时更倾向横向移动）
      const strafeWeight = foeAimingAtMe ? 62 : (onCooldown ? 46 : 32);
      score += tangentMove * memory.strafeDir * strafeWeight;
    } else {
      // 无视线时沿着锁定的绕行侧果断切出
      const flankIdeal = memory.flankDir * 1.1;
      score -= Math.abs(wrapAngle(rel - flankIdeal)) * 45;
      score += radialMove * 18;
    }

    // (e) 转向代价与动作连贯性（兼顾前进与倒车）
    const fwdTurn = Math.abs(wrapAngle(ang - me.angle));
    const bwdTurn = Math.abs(wrapAngle(ang - (me.angle + Math.PI)));
    score -= Math.min(fwdTurn, bwdTurn) * 14;
    score -= Math.abs(wrapAngle(ang - memory.lastHeading)) * 10;

    if (score > bestScore) {
      bestScore = score;
      bestAngle = ang;
    }
  }

  memory.lastHeading = bestAngle;
  const safeHeading = pickHeading(state, me, bestAngle);

  // 7. 平滑执行转向与油门
  let move = 0;
  let turn = 0;

  const fwdDiff = wrapAngle(safeHeading - me.angle);
  const bwdDiff = wrapAngle(safeHeading - (me.angle + Math.PI));
  // 带迟滞的前/倒车选择，避免在 90° 临界处抽搐
  const preferBackward = (memory.moveSign < 0)
    ? Math.abs(bwdDiff) < Math.abs(fwdDiff) + 0.25
    : Math.abs(bwdDiff) + 0.25 < Math.abs(fwdDiff);

  if (hasUrgentBullet || (!los && readyToFire)) {
    // 紧急避弹 或 装好弹急需绕出掩体：机动优先（倒车更快就直接倒车）
    if (preferBackward) {
      turn = clamp(bwdDiff / 0.25, -1, 1);
      move = Math.abs(bwdDiff) < 1.15 ? -1 : -0.15;
      memory.moveSign = -1;
    } else {
      turn = clamp(fwdDiff / 0.25, -1, 1);
      move = Math.abs(fwdDiff) < 1.15 ? 1 : 0.15;
      memory.moveSign = 1;
    }
  } else if (onCooldown || !los) {
    // 装弹期躲掩体/走位，或无视线绕墙
    if (preferBackward) {
      turn = clamp(bwdDiff / 0.26, -1, 1);
      move = Math.abs(bwdDiff) < 1.1 ? -1 : 0;
      memory.moveSign = -1;
    } else {
      turn = clamp(fwdDiff / 0.26, -1, 1);
      move = Math.abs(fwdDiff) < 1.1 ? 1 : 0.15;
      memory.moveSign = 1;
    }
  } else {
    // 视线通畅且即将/已装好弹：炮口稳锁预判点，油门顺着最佳方向前后拉扯
    turn = clamp(diff / 0.22, -1, 1);
    const alignMove = Math.cos(wrapAngle(safeHeading - me.angle));
    if (Math.abs(diff) > 0.35) {
      move = Math.abs(alignMove) > 0.4 ? Math.sign(alignMove) * 0.45 : 0;
    } else {
      move = Math.abs(alignMove) > 0.2 ? Math.sign(alignMove) : 0;
    }
    if (move !== 0) memory.moveSign = Math.sign(move);
  }

  // 8. 开火判断：即使在机动/躲弹途中，只要炮口扫过目标就果断开炮
  const fireTol = d < 140 ? 0.16 : (d < 300 ? 0.11 : 0.085);
  const canFire = los && !barrelBlocked && Math.abs(diff) < fireTol;

  if (canFire && sinceFire >= 36) {
    memory.lastFireTick = memory.tick;
  }
  memory.lastMove = move;

  return { move, turn, fire: canFire };
}