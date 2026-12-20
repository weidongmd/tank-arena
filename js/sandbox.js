/*!
 * Tank Arena · AI 沙箱 Runner
 * - 每个 AI 运行在独立 Web Worker 中：主线程每帧发一次状态快照，Worker 返回一次操作；
 * - 单帧决策超过 DECISION_TIMEOUT 毫秒（死循环）→ 直接终止 Worker 并判负；
 * - 运行时报错累计超过 MAX_ERRORS 次 → 判负；偶发报错只记日志，按“无操作”处理；
 * - 无法创建 Worker 时退回主线程直跑（DirectRunner，无超时保护）。
 */
(function (global) {
  'use strict';

  var Eng = global.TankEngine;
  var T = Eng.TANK;
  var H = Eng.helpers;

  var DECISION_TIMEOUT = 150;   // 单帧决策超时（ms）
  var MAX_ERRORS = 30;          // 累计报错上限
  var LOGS_PER_SECOND = 20;     // 每个 AI 的 console 输出限流

  function idle() { return { move: 0, turn: 0, fire: false }; }

  function errText(err) { return String(err && err.message ? err.message : err); }

  /** 把 AI 返回的东西规整成合法操作（自包含，会被原样注入 Worker） */
  function sanitizeAction(a) {
    if (!a || typeof a !== 'object') return { move: 0, turn: 0, fire: false };
    var move = Number(a.move), turn = Number(a.turn);
    if (!isFinite(move)) move = 0;
    if (!isFinite(turn)) turn = 0;
    move = Math.max(-1, Math.min(1, move));
    turn = Math.max(-1, Math.min(1, turn));
    if (Math.abs(move) < 0.015) move = 0;
    if (Math.abs(turn) < 0.015) turn = 0;
    return { move: move, turn: turn, fire: !!a.fire };
  }

  /**
   * 把一段用户代码编译成 think(state, memory) 函数（Worker 与主线程共用）。
   * 支持：function think / const think = ... / function strategy / function bot /
   *      module.exports = think / exports.think / 裸箭头函数 (state, memory) => ({...})
   */
  function buildBot(code, consoleObj, env) {
    env = env || {};
    var stubModule = { exports: {} };
    var tail = [
      '',
      ';if (typeof think === "function") return think;',
      'if (typeof strategy === "function") return strategy;',
      'if (typeof bot === "function") return bot;',
      'if (typeof module !== "undefined" && module && typeof module.exports === "function") return module.exports;',
      'if (typeof module !== "undefined" && module && module.exports && typeof module.exports.think === "function") return module.exports.think;',
      'if (typeof exports !== "undefined" && exports && typeof exports.think === "function") return exports.think;',
      'return null;'
    ].join('\n');
    var names = ['console', 'module', 'exports', 'fetch', 'XMLHttpRequest', 'WebSocket', 'importScripts', 'indexedDB',
      'TANK', 'dist', 'angleTo', 'wrapAngle', 'lineBlocked', 'clamp', 'pointBlocked', 'pathFree', 'pickHeading',
      'muzzlePos', 'shotBlocked'];
    var values = [consoleObj, stubModule, stubModule.exports, undefined, undefined, undefined, undefined, undefined,
      env.TANK, env.dist, env.angleTo, env.wrapAngle, env.lineBlocked, env.clamp, env.pointBlocked, env.pathFree, env.pickHeading,
      env.muzzlePos, env.shotBlocked];

    var factory = Function.apply(null, names.concat(['"use strict";\n' + code + tail]));
    var fn = factory.apply(null, values);
    if (typeof fn === 'function') return fn;

    // 兜底：整段代码就是一个裸函数表达式，例如 (state, memory) => ({ move: 1, turn: 0, fire: true })
    try {
      var exprFactory = Function.apply(null, names.concat(['"use strict"; return (' + code + ');']));
      var fn2 = exprFactory.apply(null, values);
      if (typeof fn2 === 'function') return fn2;
    } catch (e) { /* 落到下面统一报错 */ }

    throw new Error('未找到 AI 函数：请定义 function think(state, memory) { ... return { move, turn, fire }; }');
  }

  /** 规范化代码：去 BOM / 统一换行 / 拆掉整段 markdown 代码围栏 / 拆掉 ES Module 导出语法 */
  function normalizeCode(code) {
    if (typeof code !== 'string') return '';
    var s = code.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '').trim();
    var fence = s.match(/^```[a-zA-Z0-9_-]*[ \t]*\n([\s\S]*?)\n?```$/);
    if (fence) s = fence[1].trim();
    s = s.replace(/^[ \t]*export\s+default\s+/m, 'const think = ');
    s = s.replace(/^[ \t]*export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '');
    return s;
  }

  /** 轻量语法检查：只编译不执行 */
  function checkSyntax(code) {
    var s = normalizeCode(code);
    if (!s) return { ok: false, message: '代码为空' };
    try {
      Function('"use strict";\n' + s);
    } catch (err) {
      return { ok: false, message: errText(err) };
    }
    return { ok: true, message: '语法检查通过' };
  }

  /* ============================ Worker 源码 ============================ */

  var WORKER_TAIL = [
    'var __think = null;',
    'var __memory = {};',
    'var __errors = 0;',
    'function __sendLog(level) {',
    '  return function () {',
    '    var parts = [];',
    '    for (var i = 0; i < arguments.length; i++) {',
    '      var v = arguments[i];',
    '      if (typeof v === "string") parts.push(v);',
    '      else { try { parts.push(JSON.stringify(v)); } catch (e) { parts.push(String(v)); } }',
    '    }',
    '    self.postMessage({ type: "log", level: level, text: parts.join(" ").slice(0, 300) });',
    '  };',
    '}',
    'var __console = { log: __sendLog("log"), info: __sendLog("info"), warn: __sendLog("warn"), error: __sendLog("error"), debug: __sendLog("log") };',
    'self.onmessage = function (e) {',
    '  var msg = e.data;',
    '  if (msg.type === "init") {',
    '    try {',
    '      __think = buildBot(msg.code, __console, { TANK: TANK, dist: dist, angleTo: angleTo, wrapAngle: wrapAngle, lineBlocked: lineBlocked, clamp: clamp, pointBlocked: pointBlocked, pathFree: pathFree, pickHeading: pickHeading, muzzlePos: muzzlePos, shotBlocked: shotBlocked });',
    '      __memory = {}; __errors = 0;',
    '      self.postMessage({ type: "ready" });',
    '    } catch (err) {',
    '      self.postMessage({ type: "initError", message: String(err && err.message ? err.message : err) });',
    '    }',
    '    return;',
    '  }',
    '  if (msg.type === "tick") {',
    '    var action = null, error = null;',
    '    try {',
    '      action = __think(msg.state, __memory);',
    '    } catch (err) {',
    '      __errors++;',
    '      error = String(err && err.message ? err.message : err);',
    '    }',
    '    if (action && typeof action.then === "function") {',
    '      action = null; __errors++;',
    '      error = "think 必须是同步函数，不能返回 Promise";',
    '    }',
    '    self.postMessage({ type: "tickResult", seq: msg.seq, action: sanitizeAction(action), error: error, errors: __errors });',
    '  }',
    '};'
  ].join('\n');

  var WORKER_SRC = [
    '/* Tank Arena sandbox worker (auto-generated) */',
    'var TANK = ' + JSON.stringify(T) + ';',
    'var clamp = ' + H.clamp.toString() + ';',
    'var wrapAngle = ' + H.wrapAngle.toString() + ';',
    'var dist = ' + H.dist.toString() + ';',
    'var angleTo = ' + H.angleTo.toString() + ';',
    'var segmentHitsRect = ' + H.segmentHitsRect.toString() + ';',
    'var lineBlocked = ' + H.lineBlocked.toString() + ';',
    'var pointBlocked = ' + H.pointBlocked.toString() + ';',
    'var pathFree = ' + H.pathFree.toString() + ';',
    'var pickHeading = ' + H.pickHeading.toString() + ';',
    'var muzzlePos = ' + H.muzzlePos.toString() + ';',
    'var shotBlocked = ' + H.shotBlocked.toString() + ';',
    buildBot.toString(),
    sanitizeAction.toString(),
    WORKER_TAIL
  ].join('\n');

  /* ============================ 日志限流 ============================ */

  function makeThrottle(hooks) {
    var count = 0, resetAt = 0;
    return function (level, text) {
      var now = Date.now();
      if (now > resetAt) { resetAt = now + 1000; count = 0; }
      if (count >= LOGS_PER_SECOND) return;
      count++;
      if (hooks.onLog) hooks.onLog(level, text);
    };
  }

  /* ============================ WorkerRunner ============================ */

  function WorkerRunner(code, hooks) {
    hooks = hooks || {};
    this.code = normalizeCode(code);
    this.hooks = hooks;
    this.dead = false;
    this.worker = null;
    this._isReady = false;
    this._seq = 0;
    this._pending = null;
    this._url = null;
    this._emitLog = makeThrottle(hooks);
    this._init();
  }

  WorkerRunner.prototype._init = function () {
    var self = this;
    try {
      this._url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
      this.worker = new Worker(this._url);
    } catch (err) {
      this.dead = true;
      this.ready = Promise.reject(err);
      return;
    }
    this.ready = new Promise(function (resolve, reject) {
      var settled = false;
      self._resolveReady = function () { if (!settled) { settled = true; resolve(); } };
      self._rejectReady = function (err) { if (!settled) { settled = true; reject(err); } };
    });
    this.worker.onmessage = function (e) { self._onMessage(e.data || {}); };
    this.worker.onerror = function (e) {
      var err = new Error((e && e.message) ? e.message : 'AI 运行环境异常（Worker 错误）');
      if (!self._isReady) {
        self._cleanup();
        self.dead = true;
        self._rejectReady(err);
      } else {
        self._crash(err);
      }
    };
    this.worker.postMessage({ type: 'init', code: this.code });
  };

  WorkerRunner.prototype._onMessage = function (msg) {
    if (msg.type === 'ready') {
      this._isReady = true;
      this._cleanupUrl();
      this._resolveReady();
    } else if (msg.type === 'initError') {
      this._cleanup();
      this.dead = true;
      this._rejectReady(new Error(msg.message || 'AI 初始化失败'));
    } else if (msg.type === 'log') {
      this._emitLog(msg.level || 'log', msg.text || '');
    } else if (msg.type === 'tickResult') {
      var p = this._pending;
      if (p && p.seq === msg.seq) p.settle(msg.action, msg.error || null, msg.errors || 0);
    }
  };

  WorkerRunner.prototype._cleanupUrl = function () {
    if (this._url) { try { URL.revokeObjectURL(this._url); } catch (e) {} this._url = null; }
  };

  WorkerRunner.prototype._cleanup = function () {
    if (this.worker) { try { this.worker.terminate(); } catch (e) {} this.worker = null; }
    this._cleanupUrl();
  };

  WorkerRunner.prototype._crash = function (err) {
    if (this.dead) return;
    this.dead = true;
    this._cleanup();
    if (this.hooks.onCrash) this.hooks.onCrash(err);
  };

  /** 请求一次决策。永远 resolve 成合法操作（崩溃后返回空操作）。 */
  WorkerRunner.prototype.decide = function (state) {
    var self = this;
    if (this.dead || !this._isReady || !this.worker) return Promise.resolve(idle());
    return new Promise(function (resolve) {
      var seq = ++self._seq;
      var finished = false;
      var timer = setTimeout(function () {
        if (finished) return;
        finished = true;
        self._pending = null;
        var err = new Error('单帧决策超时（超过 ' + DECISION_TIMEOUT + ' ms），疑似死循环');
        err.code = 'TIMEOUT';
        self._crash(err);
        resolve(idle());
      }, DECISION_TIMEOUT);
      self._pending = {
        seq: seq,
        settle: function (action, error, errors) {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          if (self._pending && self._pending.seq === seq) self._pending = null;
          if (errors >= MAX_ERRORS) {
            var err = new Error('运行时报错 ' + errors + ' 次，判负（最后一次：' + (error || '未知错误') + '）');
            err.code = 'ERRORS';
            self._crash(err);
          } else if (error && self.hooks.onError) {
            self.hooks.onError(error);
          }
          resolve(action || idle());
        }
      };
      try {
        self.worker.postMessage({ type: 'tick', seq: seq, state: state });
      } catch (err) {
        clearTimeout(timer);
        finished = true;
        self._pending = null;
        resolve(idle());
      }
    });
  };

  /** 主动释放（不触发 onCrash） */
  WorkerRunner.prototype.destroy = function () {
    this.dead = true;
    this._pending = null;
    this._cleanup();
    if (this._rejectReady) this._rejectReady(new Error('对局已取消'));
  };

  /* ============================ DirectRunner（兜底） ============================ */

  function DirectRunner(code, hooks) {
    hooks = hooks || {};
    this.code = normalizeCode(code);
    this.hooks = hooks;
    this.dead = false;
    this._ready = false;
    this._errors = 0;
    this.memory = {};
    var self = this;
    var emitLog = makeThrottle(hooks);
    var sandboxConsole = {};
    ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
      sandboxConsole[level] = function () {
        var parts = [];
        for (var i = 0; i < arguments.length; i++) {
          var v = arguments[i];
          parts.push(typeof v === 'string' ? v : (function () { try { return JSON.stringify(v); } catch (e) { return String(v); } })());
        }
        emitLog(level, parts.join(' ').slice(0, 300));
      };
    });
    this.ready = new Promise(function (resolve, reject) {
      try {
        self.think = buildBot(self.code, sandboxConsole, {
          TANK: T, dist: H.dist, angleTo: H.angleTo, wrapAngle: H.wrapAngle, lineBlocked: H.lineBlocked,
          clamp: H.clamp, pointBlocked: H.pointBlocked, pathFree: H.pathFree, pickHeading: H.pickHeading,
          muzzlePos: H.muzzlePos, shotBlocked: H.shotBlocked
        });
        self._ready = true;
        resolve();
      } catch (err) {
        self.dead = true;
        reject(err);
      }
    });
  }

  DirectRunner.prototype.decide = function (state) {
    if (this.dead || !this._ready) return Promise.resolve(idle());
    var action = null, error = null;
    try {
      action = this.think(state, this.memory);
    } catch (err) {
      this._errors++;
      error = errText(err);
    }
    if (action && typeof action.then === 'function') {
      action = null; this._errors++;
      error = 'think 必须是同步函数，不能返回 Promise';
    }
    if (this._errors >= MAX_ERRORS) {
      var e = new Error('运行时报错 ' + this._errors + ' 次，判负（最后一次：' + (error || '未知错误') + '）');
      e.code = 'ERRORS';
      this.dead = true;
      if (this.hooks.onCrash) this.hooks.onCrash(e);
    } else if (error && this.hooks.onError) {
      this.hooks.onError(error);
    }
    return Promise.resolve(action ? sanitizeAction(action) : idle());
  };

  DirectRunner.prototype.destroy = function () { this.dead = true; };

  /* ============================ 对外接口 ============================ */

  global.TankSandbox = {
    DECISION_TIMEOUT: DECISION_TIMEOUT,
    MAX_ERRORS: MAX_ERRORS,
    normalizeCode: normalizeCode,
    sanitizeAction: sanitizeAction,
    checkSyntax: checkSyntax,
    WORKER_SRC: WORKER_SRC,
    createRunner: function (code, hooks) {
      if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
        return new DirectRunner(code, hooks || {});
      }
      return new WorkerRunner(code, hooks || {});
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
