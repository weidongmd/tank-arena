/*!
 * Tank Arena · Canvas 战场渲染器
 * 负责把引擎状态画成霓虹风战场：掩体、坦克、子弹、粒子、爆炸、震屏、飘字。
 * 逻辑坐标固定为 1000×700（与引擎一致），按画布尺寸自适应缩放。
 */
(function (global) {
  'use strict';

  var Eng = global.TankEngine;
  var TAU = Math.PI * 2;

  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  var colorCache = {};
  function hexA(hex, a) {
    var key = hex + '|' + a.toFixed(2);
    if (colorCache[key]) return colorCache[key];
    var h = (hex || '#ffffff').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    var out = 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a.toFixed(2) + ')';
    colorCache[key] = out;
    return out;
  }

  function rand(a, b) { return a + Math.random() * (b - a); }
  function pick(arr) { return arr[(Math.random() * arr.length) | 0]; }

  function ArenaView(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.scale = 1;
    this.offX = 0;
    this.offY = 0;
    this.particles = [];
    this.texts = [];
    this.shake = 0;
    this.flash = 0;
    this.time = 0;
    this.resize();
    var self = this;
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(function () { self.resize(); });
      this._ro.observe(canvas);
    }
    global.addEventListener('resize', function () { self.resize(); });
  }

  ArenaView.prototype.resize = function () {
    var cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    if (!cw || !ch) return;
    var dpr = Math.min(global.devicePixelRatio || 1, 2);
    var pw = Math.round(cw * dpr), ph = Math.round(ch * dpr);
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
    }
    this.dpr = dpr;
    this.scale = Math.min(pw / Eng.ARENA.w, ph / Eng.ARENA.h);
    this.offX = (pw - Eng.ARENA.w * this.scale) / 2;
    this.offY = (ph - Eng.ARENA.h * this.scale) / 2;
  };

  ArenaView.prototype.reset = function () {
    this.particles.length = 0;
    this.texts.length = 0;
    this.shake = 0;
    this.flash = 0;
  };

  /* ---------------------------- 事件 → 特效 ---------------------------- */

  ArenaView.prototype._spark = function (x, y, vx, vy, life, size, color, drag) {
    this.particles.push({ type: 'spark', x: x, y: y, vx: vx, vy: vy, life: life, max: life, size: size, color: color, drag: drag === undefined ? 2.4 : drag });
  };
  ArenaView.prototype._glow = function (x, y, size, life, color) {
    this.particles.push({ type: 'glow', x: x, y: y, vx: 0, vy: 0, life: life, max: life, size: size, color: color, drag: 0 });
  };
  ArenaView.prototype._ring = function (x, y, r0, r1, life, size, color) {
    this.particles.push({ type: 'ring', x: x, y: y, vx: 0, vy: 0, life: life, max: life, size: size, r0: r0, r1: r1, color: color, drag: 0 });
  };
  ArenaView.prototype._smoke = function (x, y, size, life, color) {
    this.particles.push({ type: 'smoke', x: x, y: y, vx: rand(-18, 18), vy: rand(-26, -6), life: life, max: life, size: size, color: color, drag: 1.2 });
  };
  ArenaView.prototype._text = function (x, y, text, color, size) {
    this.texts.push({ x: x, y: y, text: text, color: color, size: size || 15, life: 0.85, max: 0.85, vy: -38 });
  };

  ArenaView.prototype.handleEvents = function (events, state) {
    var i, a, sp, color;
    for (var e = 0; e < events.length; e++) {
      var ev = events[e];
      var ownerTank = ev.owner >= 0 ? state.tanks[ev.owner] : null;
      color = ownerTank ? ownerTank.color : '#94a3b8';
      if (ev.t === 'shot') {
        this._glow(ev.x, ev.y, 18, 0.1, '#fef3c7');
        for (i = 0; i < 5; i++) {
          a = ev.a + rand(-0.5, 0.5); sp = rand(110, 300);
          this._spark(ev.x, ev.y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.1, 0.2), 2, i % 2 ? '#ffffff' : color, 3);
        }
      } else if (ev.t === 'hit') {
        var target = state.tanks[ev.target];
        var ang = ownerTank && target ? Math.atan2(target.y - ownerTank.y, target.x - ownerTank.x) : rand(0, TAU);
        for (i = 0; i < 12; i++) {
          a = ang + Math.PI + rand(-1.0, 1.0); sp = rand(70, 330);
          this._spark(ev.x, ev.y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.18, 0.42), rand(1.4, 2.8), pick(['#ffffff', '#fde68a', '#fdba74', color]), 2.6);
        }
        this._ring(ev.x, ev.y, 4, 26, 0.28, 3, '#fde68a');
        this._glow(ev.x, ev.y, 26, 0.16, '#fb923c');
        this._text(ev.x + rand(-6, 6), ev.y - 12, '-' + ev.dmg, '#fbbf24', 16);
        this.shake = Math.min(10, this.shake + 4);
      } else if (ev.t === 'blocked') {
        for (i = 0; i < 6; i++) {
          a = rand(0, TAU); sp = rand(40, 190);
          this._spark(ev.x, ev.y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.12, 0.3), 1.8, pick(['#fde68a', '#cbd5e1', '#93c5fd']), 3);
        }
        this._glow(ev.x, ev.y, 12, 0.1, '#e2e8f0');
      } else if (ev.t === 'fizzle') {
        this._smoke(ev.x, ev.y, 6, 0.35, '#64748b');
      } else if (ev.t === 'kill') {
        var cols = ['#ffffff', '#fde68a', '#fb923c', '#f87171', ev.color || '#94a3b8'];
        for (i = 0; i < 40; i++) {
          a = rand(0, TAU); sp = rand(40, 430);
          this._spark(ev.x, ev.y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.35, 0.95), rand(1.5, 3.6), pick(cols), 1.9);
        }
        for (i = 0; i < 8; i++) this._smoke(ev.x + rand(-14, 14), ev.y + rand(-14, 14), rand(10, 20), rand(0.6, 1.1), i % 2 ? '#475569' : '#1e293b');
        this._ring(ev.x, ev.y, 8, 130, 0.5, 6, '#fdba74');
        this._ring(ev.x, ev.y, 4, 80, 0.7, 4, ev.color || '#ffffff');
        this._glow(ev.x, ev.y, 80, 0.3, '#f97316');
        this._glow(ev.x, ev.y, 46, 0.22, '#fef3c7');
        this._text(ev.x, ev.y - 26, ev.crash ? 'AI 崩溃' : '击毁', ev.crash ? '#f87171' : '#fde68a', 22);
        this.shake = 18;
        this.flash = 0.55;
      }
    }
    if (this.particles.length > 1000) this.particles.splice(0, this.particles.length - 1000);
  };

  ArenaView.prototype._update = function (dt) {
    var i;
    for (i = this.particles.length - 1; i >= 0; i--) {
      var p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) { this.particles.splice(i, 1); continue; }
      if (p.drag) {
        var d = Math.max(0, 1 - p.drag * dt);
        p.vx *= d; p.vy *= d;
      }
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    for (i = this.texts.length - 1; i >= 0; i--) {
      var tx = this.texts[i];
      tx.life -= dt;
      if (tx.life <= 0) { this.texts.splice(i, 1); continue; }
      tx.y += tx.vy * dt;
      tx.vy *= Math.max(0, 1 - 2.2 * dt);
    }
    this.shake = Math.max(0, this.shake - dt * 42);
    this.flash = Math.max(0, this.flash - dt * 2.4);
  };

  /* ---------------------------- 绘制 ---------------------------- */

  ArenaView.prototype._drawBackdrop = function (ctx) {
    var W = Eng.ARENA.w, H = Eng.ARENA.h;
    var g = ctx.createRadialGradient(500, 350, 40, 500, 350, 760);
    g.addColorStop(0, '#0d1a33');
    g.addColorStop(0.55, '#070e1c');
    g.addColorStop(1, '#03050b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    var gl = ctx.createRadialGradient(0, 350, 10, 0, 350, 520);
    gl.addColorStop(0, 'rgba(34,211,238,0.11)');
    gl.addColorStop(1, 'rgba(34,211,238,0)');
    ctx.fillStyle = gl;
    ctx.fillRect(0, 0, W, H);
    gl = ctx.createRadialGradient(1000, 350, 10, 1000, 350, 520);
    gl.addColorStop(0, 'rgba(129,140,248,0.12)');
    gl.addColorStop(1, 'rgba(129,140,248,0)');
    ctx.fillStyle = gl;
    ctx.fillRect(0, 0, W, H);

    // 网格
    ctx.strokeStyle = 'rgba(96,165,250,0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var x = 50; x < W; x += 50) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (var y = 50; y < H; y += 50) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();

    // 中圈刻度
    ctx.strokeStyle = 'rgba(96,165,250,0.08)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(W / 2, H / 2, 120, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W / 2 - 16, H / 2); ctx.lineTo(W / 2 + 16, H / 2);
    ctx.moveTo(W / 2, H / 2 - 16); ctx.lineTo(W / 2, H / 2 + 16);
    ctx.stroke();

    // 内边框
    ctx.strokeStyle = 'rgba(56,189,248,0.26)';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, W - 2, H - 2);

    // 四角括号
    ctx.strokeStyle = 'rgba(125,211,252,0.75)';
    ctx.lineWidth = 4;
    ctx.lineCap = 'square';
    var L = 36, o = 3;
    var corners = [[o, o, 1, 1], [W - o, o, -1, 1], [o, H - o, 1, -1], [W - o, H - o, -1, -1]];
    for (var i = 0; i < corners.length; i++) {
      var c = corners[i];
      ctx.beginPath();
      ctx.moveTo(c[0] + c[2] * L, c[1] + c[3] * 2);
      ctx.lineTo(c[0] + c[2] * 2, c[1] + c[3] * 2);
      ctx.lineTo(c[0] + c[2] * 2, c[1] + c[3] * L);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  };

  ArenaView.prototype._drawWalls = function (ctx, state) {
    var walls = state.walls;
    for (var i = 0; i < walls.length; i++) {
      var w = walls[i];
      // 投影
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      rr(ctx, w.x + 4, w.y + 6, w.w, w.h, 7);
      ctx.fill();
      // 墙体
      var wg = ctx.createLinearGradient(w.x, w.y, w.x, w.y + w.h);
      wg.addColorStop(0, '#1c2e50');
      wg.addColorStop(0.5, '#101d35');
      wg.addColorStop(1, '#0a1324');
      ctx.fillStyle = wg;
      rr(ctx, w.x, w.y, w.w, w.h, 7);
      ctx.fill();
      // 斜纹
      ctx.save();
      rr(ctx, w.x, w.y, w.w, w.h, 7);
      ctx.clip();
      ctx.strokeStyle = 'rgba(125,211,252,0.055)';
      ctx.lineWidth = 6;
      ctx.beginPath();
      for (var k = -w.h; k < w.w; k += 16) {
        ctx.moveTo(w.x + k, w.y + w.h);
        ctx.lineTo(w.x + k + w.h, w.y);
      }
      ctx.stroke();
      ctx.restore();
      // 描边 + 顶部高光
      ctx.strokeStyle = 'rgba(96,165,250,0.42)';
      ctx.lineWidth = 1.5;
      rr(ctx, w.x + 0.75, w.y + 0.75, w.w - 1.5, w.h - 1.5, 6.5);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(186,230,253,0.3)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(w.x + 8, w.y + 2.6);
      ctx.lineTo(w.x + w.w - 8, w.y + 2.6);
      ctx.stroke();
    }
  };

  ArenaView.prototype._drawTank = function (ctx, t) {
    var R = Eng.TANK.RADIUS;
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(t.angle);

    // 地面投影
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.beginPath();
    ctx.ellipse(3, 5, R * 1.12, R * 0.98, 0, 0, TAU);
    ctx.fill();

    // 履带
    ctx.fillStyle = '#0a1220';
    ctx.strokeStyle = hexA(t.color, 0.38);
    ctx.lineWidth = 1.2;
    rr(ctx, -R * 0.96, -R * 1.04, R * 1.92, R * 0.44, 3);
    ctx.fill(); ctx.stroke();
    rr(ctx, -R * 0.96, R * 0.6, R * 1.92, R * 0.44, 3);
    ctx.fill(); ctx.stroke();
    ctx.strokeStyle = 'rgba(148,197,255,0.2)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (var k = -R * 0.75; k <= R * 0.76; k += R * 0.5) {
      ctx.moveTo(k, -R * 1.0); ctx.lineTo(k, -R * 0.64);
      ctx.moveTo(k, R * 0.64); ctx.lineTo(k, R * 1.0);
    }
    ctx.stroke();

    // 车体
    ctx.shadowColor = t.color;
    ctx.shadowBlur = 18;
    var bg = ctx.createLinearGradient(-R, -R, R, R);
    bg.addColorStop(0, hexA(t.color, 0.55));
    bg.addColorStop(0.5, '#1b2c4c');
    bg.addColorStop(1, hexA(t.color, 0.3));
    ctx.fillStyle = bg;
    rr(ctx, -R * 0.82, -R * 0.66, R * 1.64, R * 1.32, 5);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = t.color;
    ctx.lineWidth = 1.6;
    rr(ctx, -R * 0.82, -R * 0.66, R * 1.64, R * 1.32, 5);
    ctx.stroke();

    // 炮塔
    ctx.fillStyle = '#0d192d';
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.48, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = t.color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = hexA(t.color, 0.95);
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.2, 0, TAU);
    ctx.fill();

    // 炮管
    ctx.shadowColor = t.color;
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#dbeafe';
    rr(ctx, R * 0.3, -3, R * 0.95, 6, 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = t.color;
    rr(ctx, R * 1.12, -3.8, 4, 7.6, 1.5);
    ctx.fill();

    ctx.restore();

    // 血条
    var bw = 46, bh = 5;
    var bx = t.x - bw / 2, by = t.y - R - 21;
    ctx.fillStyle = 'rgba(2,6,14,0.78)';
    rr(ctx, bx - 1, by - 1, bw + 2, bh + 2, 3);
    ctx.fill();
    var pct = Math.max(0, t.hp / t.maxHp);
    ctx.fillStyle = pct > 0.5 ? t.color : (pct > 0.25 ? '#fbbf24' : '#f87171');
    if (pct > 0) {
      rr(ctx, bx, by, Math.max(2, bw * pct), bh, 2.5);
      ctx.fill();
    }
    // 名字（混战时多辆车靠配色 + 名字标签辨认）
    ctx.font = '600 11px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillText(t.name, t.x + 1, by - 4);
    ctx.fillStyle = 'rgba(226,232,240,0.94)';
    ctx.fillText(t.name, t.x, by - 5);
  };

  ArenaView.prototype._drawBullets = function (ctx, state) {
    var bs = state.bullets;
    for (var i = 0; i < bs.length; i++) {
      var b = bs[i];
      var owner = state.tanks[b.owner];
      var color = owner ? owner.color : '#ffffff';
      var tx = b.x - b.vx * 0.03, ty = b.y - b.vy * 0.03;
      var grad = ctx.createLinearGradient(tx, ty, b.x, b.y);
      grad.addColorStop(0, hexA(color, 0));
      grad.addColorStop(1, hexA(color, 0.85));
      ctx.strokeStyle = grad;
      ctx.lineWidth = 3.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.shadowColor = color;
      ctx.shadowBlur = 12;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(b.x, b.y, 3.4, 0, TAU);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.lineCap = 'butt';
    }
  };

  ArenaView.prototype._drawParticles = function (ctx) {
    for (var i = 0; i < this.particles.length; i++) {
      var p = this.particles[i];
      var k = Math.max(0, p.life / p.max);
      if (p.type === 'spark') {
        ctx.strokeStyle = hexA(p.color, k);
        ctx.lineWidth = p.size;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x - p.vx * 0.022, p.y - p.vy * 0.022);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      } else if (p.type === 'ring') {
        var r = p.r0 + (p.r1 - p.r0) * (1 - k);
        ctx.strokeStyle = hexA(p.color, k * 0.9);
        ctx.lineWidth = p.size * k + 0.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, TAU);
        ctx.stroke();
      } else if (p.type === 'smoke') {
        ctx.fillStyle = hexA(p.color, k * 0.32);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1.7 - k * 0.7), 0, TAU);
        ctx.fill();
      } else if (p.type === 'glow') {
        ctx.fillStyle = hexA(p.color, k * 0.75);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.35 + (1 - k) * 0.65), 0, TAU);
        ctx.fill();
      }
    }
    ctx.lineCap = 'butt';
  };

  ArenaView.prototype._drawTexts = function (ctx) {
    for (var i = 0; i < this.texts.length; i++) {
      var t = this.texts[i];
      var k = Math.max(0, t.life / t.max);
      var a = k > 0.7 ? 1 : k / 0.7;
      ctx.font = '800 ' + t.size + 'px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(2,6,14,' + (0.8 * a).toFixed(2) + ')';
      ctx.strokeText(t.text, t.x, t.y);
      ctx.fillStyle = hexA(t.color, a);
      ctx.fillText(t.text, t.x, t.y);
    }
  };

  /** 主绘制入口：每帧调用一次（逻辑暂停时也调用，用于渲染静态战场与余烬） */
  ArenaView.prototype.draw = function (state, dt) {
    dt = Math.min(0.05, Math.max(0, dt || 0));
    this.time += dt;
    this._update(dt);

    var ctx = this.ctx;
    var W = this.canvas.width, H = this.canvas.height;
    if (!W || !H) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#03050b';
    ctx.fillRect(0, 0, W, H);

    // 世界坐标变换
    ctx.setTransform(this.scale, 0, 0, this.scale, this.offX, this.offY);
    this._drawBackdrop(ctx);

    ctx.save();
    if (this.shake > 0.05) {
      ctx.translate(rand(-1, 1) * this.shake, rand(-1, 1) * this.shake);
    }
    this._drawWalls(ctx, state);
    if (state) {
      this._drawBullets(ctx, state);
      for (var i = 0; i < state.tanks.length; i++) {
        if (state.tanks[i].alive) this._drawTank(ctx, state.tanks[i]);
      }
    }
    this._drawParticles(ctx);
    this._drawTexts(ctx);
    ctx.restore();

    // 爆炸白闪
    if (this.flash > 0.01) {
      ctx.fillStyle = 'rgba(255,240,220,' + (this.flash * 0.28).toFixed(3) + ')';
      ctx.fillRect(0, 0, Eng.ARENA.w, Eng.ARENA.h);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  };

  global.ArenaView = ArenaView;
})(typeof globalThis !== 'undefined' ? globalThis : this);
