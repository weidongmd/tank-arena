/*!
 * Tank Arena · 代码库与 ELO 存储
 * 双模式：
 *   local  —— 存在浏览器 localStorage（静态托管 / 直接打开文件时使用）
 *   remote —— 检测到同源 Node 服务（server.js）的 /api/state 时自动启用，数据存在服务器 data/state.json
 * 所有对外方法都返回 Promise，方便切换后端。
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'tank_arena_v1';
  var SEEDVER_KEY = 'tank_arena_seedver';
  var MINE_KEY = 'tank_arena_mine_v1';
  var SEED_VERSION = 3;          // 内置种子 AI 大版本：升级后重置这 7 个的初始 ELO / 战绩 / 天梯得分（用户自己的 AI 不动）
  var K_FACTOR = 32;
  var INIT_ELO = 1200;

  /**
   * 共享后端地址（跨域时使用）：
   *   1) window.TANK_API_BASE（可在脚本里覆盖）
   *   2) <meta name="tank-api-base" content="https://xxx/api/">（GitHub Pages 上指向托管的 server.js）
   *   3) 同源相对路径 api/（本地 node server.js 或同源托管，自动命中）
   */
  function resolveApiConfig() {
    var b = '', sc = '';
    try {
      if (typeof global.TANK_API_BASE === 'string' && global.TANK_API_BASE) b = global.TANK_API_BASE;
      if (typeof global.TANK_API_SHARECODE === 'string') sc = global.TANK_API_SHARECODE;
      if (global.document) {
        if (!b) {
          var m = global.document.querySelector('meta[name="tank-api-base"]');
          if (m) b = m.getAttribute('content') || '';
        }
        if (!sc) {
          var m2 = global.document.querySelector('meta[name="tank-api-sharecode"]');
          if (m2) sc = m2.getAttribute('content') || '';
        }
      }
    } catch (e) { b = ''; sc = ''; }
    // 调试 / 本地自建服务：?api=same 强制同源 api/；?api=https://host/api/ 指定后端并忽略 sharecode
    try {
      var q = String((global.location && global.location.search) || '');
      var mm = /[?&]api=([^&]*)/.exec(q);
      if (mm) {
        var v = decodeURIComponent(mm[1]);
        if (v === 'same' || v === '1' || v === '') { b = 'api/'; sc = ''; }
        else { b = v; sc = ''; }
      }
    } catch (e2) { /* ignore */ }
    var rawBase = String(b || '').trim();
    var explicit = !!rawBase;   // 是否显式配置了云端地址（meta / window / ?api=）→ 连接失败时可提示「重连云端」
    b = rawBase || 'api/';
    if (b.charAt(b.length - 1) !== '/') b += '/';
    return { base: b, sharecode: String(sc || '').trim(), explicit: explicit };
  }

  var API_CFG = resolveApiConfig();

  /** 拼接请求地址；托管后端需要 sharecode 查询参数才能访问 */
  function apiUrl(path) {
    var u = API_CFG.base + path;
    if (API_CFG.sharecode) u += (u.indexOf('?') >= 0 ? '&' : '?') + 'sharecode=' + encodeURIComponent(API_CFG.sharecode);
    return u;
  }

  /** ?local=1 强制本地模式（离线 / 自动化测试用，避免污染共享天梯） */
  function forceLocal() {
    try {
      if (global.TANK_FORCE_LOCAL) return true;
      var q = String((global.location && global.location.search) || '');
      return /[?&]local=1(?:&|$)/.test(q);
    } catch (e) { return false; }
  }

  var builtins = (global.SampleBots && global.SampleBots.bots) || [];

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function newId() { return 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6); }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
  function isBuiltinId(id) { return builtins.some(function (b) { return b.id === id; }); }

  /** 天梯得分字段：0–100 的数字；缺失 / 非法 → null（= 未参加天梯赛） */
  function scoreOrNull(v) {
    if (typeof v !== 'number' || !isFinite(v) || v < 0) return null;
    return Math.round(Math.min(100, v) * 10) / 10;
  }

  /** 总分 = 单人赛得分 × 50% + 混战得分 × 50%；两科都没成绩 → null */
  function totalScore(b) {
    if (!b) return null;
    var s = scoreOrNull(b.soloScore), m = scoreOrNull(b.meleeScore);
    if (s === null && m === null) return null;
    return Math.round(((s || 0) + (m || 0)) / 2 * 10) / 10;
  }

  /** 内置种子 AI 的出厂设定：带初始 ELO、基准战绩与基准天梯得分（在线版上线时的天梯前 7 名） */
  function makeSeedBot(b) {
    var rec = b.record || {};
    return {
      id: b.id, name: b.name, author: b.author || '系统 AI', tag: b.tag || '',
      code: b.code, builtin: true,
      elo: num(b.elo, INIT_ELO),
      wins: num(rec.w, 0), draws: num(rec.d, 0), losses: num(rec.l, 0),
      soloScore: scoreOrNull(b.soloScore), meleeScore: scoreOrNull(b.meleeScore),
      createdAt: 0
    };
  }

  function sanitizeBot(b) {
    if (!b || typeof b !== 'object' || typeof b.code !== 'string' || !b.code.trim()) return null;
    return {
      id: String(b.id || newId()),
      name: String(b.name || '未命名').slice(0, 24),
      author: String(b.author || '匿名').slice(0, 24),
      tag: b.tag ? String(b.tag).slice(0, 12) : '',
      code: b.code,
      builtin: !!b.builtin,
      elo: num(b.elo, INIT_ELO),
      wins: num(b.wins, 0),
      losses: num(b.losses, 0),
      draws: num(b.draws, 0),
      soloScore: scoreOrNull(b.soloScore),
      meleeScore: scoreOrNull(b.meleeScore),
      createdAt: num(b.createdAt, 0)
    };
  }

  function expectedScore(ra, rb) {
    return 1 / (1 + Math.pow(10, (rb - ra) / 400));
  }

  /** 纯 ELO 结算：就地修改 a、b 两个对象的 elo 与胜负场，返回本次分数变化 */
  function applyElo(a, b, scoreA) {
    var ea = expectedScore(a.elo, b.elo);
    var d = K_FACTOR * (scoreA - ea);
    a.elo = Math.round((a.elo + d) * 10) / 10;
    b.elo = Math.round((b.elo - d) * 10) / 10;
    if (scoreA === 1) { a.wins++; b.losses++; }
    else if (scoreA === 0) { b.wins++; a.losses++; }
    else { a.draws++; b.draws++; }
    return d;
  }

  /* ---------------------------- localStorage ---------------------------- */

  function readLocal() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var data = JSON.parse(raw);
      if (!data || !Array.isArray(data.bots)) return null;
      return data;
    } catch (e) { return null; }
  }

  function writeLocal() {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, bots: Store.bots, updatedAt: Date.now() }));
    } catch (e) { /* 隐私模式 / 配额不足时退化为仅内存保存 */ }
  }

  /* ---------------------------- 我的 AI（共享模式下区分自己与他人的 AI） ---------------------------- */

  function readMine() {
    try {
      var a = JSON.parse(global.localStorage.getItem(MINE_KEY) || '[]');
      return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string' && x; }) : [];
    } catch (e) { return []; }
  }

  function markMine(id) {
    if (!id) return;
    var a = readMine();
    if (a.indexOf(id) < 0) {
      a.push(String(id));
      try { global.localStorage.setItem(MINE_KEY, JSON.stringify(a.slice(-200))); } catch (e) { /* ignore */ }
    }
  }

  /* ---------------------------- 远端 API ---------------------------- */

  function api(method, path, body) {
    return fetch(apiUrl(path), {
      method: method,
      cache: 'no-store',
      headers: Object.assign({ 'Accept': 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
        return data;
      });
    });
  }

  var REMOTE_TIMEOUT = 6000;   // 云端托管后端偶发冷启动 / 网络抖动，探测超时放宽到 6 秒（太短会误判成本地模式 → 上传/天梯成绩只落 localStorage）

  function detectRemote() {
    if (forceLocal()) return Promise.resolve(null);
    if (typeof fetch !== 'function' || !global.location || global.location.protocol === 'file:') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (val) { if (!done) { done = true; clearTimeout(timer); resolve(val); } };
      var timer = setTimeout(function () { finish(null); }, REMOTE_TIMEOUT);
      fetch(apiUrl('state'), { headers: { 'Accept': 'application/json' }, cache: 'no-store' })
        .then(function (res) {
          var ct = (res.headers.get('content-type') || '').toLowerCase();
          if (!res.ok || ct.indexOf('json') < 0) throw new Error('not api');
          return res.json();
        })
        .then(function (data) {
          if (data && Array.isArray(data.bots)) finish(data);
          else finish(null);
        })
        .catch(function () { finish(null); });
    });
  }

  /* ---------------------------- Store ---------------------------- */

  var Store = {
    mode: 'local',
    bots: [],
    ready: false,
    adminToken: '',

    init: function () {
      return detectRemote().then(function (data) {
        if (data) {
          Store.mode = 'remote';
          Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
        } else {
          Store.mode = 'local';
          var local = readLocal();
          var bots = local ? local.bots.map(sanitizeBot).filter(Boolean) : [];
          var seedVer = 0;
          try { seedVer = Number(global.localStorage.getItem(SEEDVER_KEY)) || 0; } catch (e) { seedVer = 0; }
          var resetSeeds = seedVer !== SEED_VERSION;
          var changed = !local;
          builtins.forEach(function (b) {
            var cur = null;
            for (var q = 0; q < bots.length; q++) if (bots[q].id === b.id) { cur = bots[q]; break; }
            if (!cur) {
              bots.push(makeSeedBot(b));
              changed = true;
              return;
            }
            // 内置 AI 代码随版本升级（始终保持最新战术），但用户打出来的 ELO 战绩默认保留
            if (cur.code !== b.code || cur.name !== b.name || cur.tag !== (b.tag || '')) {
              cur.name = b.name; cur.tag = b.tag || ''; cur.code = b.code;
              cur.author = b.author || '系统 AI'; cur.builtin = true;
              changed = true;
            }
            if (resetSeeds) {
              var seed = makeSeedBot(b);
              cur.elo = seed.elo; cur.wins = seed.wins; cur.draws = seed.draws; cur.losses = seed.losses;
              cur.soloScore = seed.soloScore; cur.meleeScore = seed.meleeScore;
              changed = true;
            }
          });
          if (resetSeeds) {
            try { global.localStorage.setItem(SEEDVER_KEY, String(SEED_VERSION)); } catch (e) { /* ignore */ }
          }
          Store.bots = bots;
          if (changed) writeLocal();
        }
        Store.ready = true;
        return Store;
      });
    },

    /** 是否显式配置了云端后端：连接失败降级为本地模式后，界面据此提供「点此重连云端」 */
    canRetryRemote: function () {
      return !forceLocal() && Store.mode !== 'remote' && !!API_CFG.explicit;
    },

    /** 本地模式下重新探测云端后端；连上后切到 remote 并拉回共享代码库，返回是否成功 */
    retryRemote: function () {
      if (Store.mode === 'remote') return Promise.resolve(true);
      return detectRemote().then(function (data) {
        if (!data) return false;
        Store.mode = 'remote';
        Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
        return true;
      });
    },

    get: function (id) {
      for (var i = 0; i < Store.bots.length; i++) if (Store.bots[i].id === id) return Store.bots[i];
      return null;
    },

    /** 是否是本机用户自己的 AI：本地模式=所有非内置；共享模式=本浏览器上传/编辑过的 id */
    isMine: function (id) {
      var b = Store.get(id);
      if (!b || b.builtin) return false;
      if (Store.mode !== 'remote') return true;
      return readMine().indexOf(String(id)) >= 0;
    },

    markMine: markMine,

    /**
     * 按天梯总分从高到低排序的副本：
     * 有成绩（总分非 null）的排在未参赛的之前；总分相同看 ELO，再看胜场、名字。
     */
    sorted: function () {
      return Store.bots.slice().sort(function (a, b) {
        var ta = totalScore(a), tb = totalScore(b);
        if ((ta === null) !== (tb === null)) return ta === null ? 1 : -1;
        if (ta !== tb) return tb - ta;
        return b.elo - a.elo || b.wins - a.wins || a.name.localeCompare(b.name, 'zh');
      });
    },

    /** 保存 / 更新一个 AI。传入 id 且对应的是自己保存的 AI 时原地更新，否则新建。 */
    saveBot: function (info) {
      var name = String(info.name || '').trim().slice(0, 24) || '未命名 AI';
      var author = String(info.author || '').trim().slice(0, 24) || '匿名';
      var code = String(info.code || '');
      if (!code.trim()) return Promise.reject(new Error('代码为空，无法保存'));
      var editingId = (info.id && !isBuiltinId(info.id)) ? info.id : null;

      if (Store.mode === 'remote') {
        return api('POST', 'bots', { id: editingId || undefined, name: name, author: author, code: code })
          .then(function (data) {
            if (data && Array.isArray(data.bots)) Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
            var bot = data && data.bot ? sanitizeBot(data.bot) : null;
            if (bot && bot.id) markMine(bot.id);
            return bot || { id: (editingId || ''), name: name, author: author, code: code };
          });
      }

      var bot = editingId ? Store.get(editingId) : null;
      if (!bot) {
        bot = Store.bots.filter(function (b) { return !b.builtin && b.name === name; })[0] || null;
      }
      if (bot) {
        bot.name = name; bot.author = author; bot.code = code;
      } else {
        bot = sanitizeBot({
          id: newId(), name: name, author: author, code: code, builtin: false,
          elo: INIT_ELO, wins: 0, losses: 0, draws: 0, createdAt: Date.now()
        });
        Store.bots.push(bot);
      }
      writeLocal();
      if (bot && bot.id) markMine(bot.id);
      return Promise.resolve(bot);
    },

    deleteBot: function (id) {
      var bot = Store.get(id);
      if (!bot) return Promise.reject(new Error('找不到这个 AI'));
      if (bot.builtin) return Promise.reject(new Error('内置示例不可删除'));
      if (Store.mode === 'remote') {
        return api('DELETE', 'bots/' + encodeURIComponent(id), null).then(function (data) {
          if (data && Array.isArray(data.bots)) Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
          return true;
        });
      }
      Store.bots = Store.bots.filter(function (b) { return b.id !== id; });
      writeLocal();
      return Promise.resolve(true);
    },

    /**
     * 上报一次天梯赛（5 名参赛者的单人赛得分 + 混战得分，0–100）。
     * updates: [{ id, solo, melee }]；每场天梯赛覆盖这 5 个 AI 的旧得分。
     */
    reportLadder: function (updates) {
      var list = [];
      (Array.isArray(updates) ? updates : []).forEach(function (u) {
        if (!u || typeof u.id !== 'string') return;
        var solo = scoreOrNull(u.solo), melee = scoreOrNull(u.melee);
        if (solo === null || melee === null) return;
        list.push({ id: u.id, solo: solo, melee: melee });
      });
      if (!list.length) return Promise.reject(new Error('没有可结算的天梯成绩'));
      if (Store.mode === 'remote') {
        return api('POST', 'ladder', { updates: list }).then(function (data) {
          if (data && Array.isArray(data.bots)) Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
          return { bots: Store.bots };
        });
      }
      list.forEach(function (u) {
        var bot = Store.get(u.id);
        if (!bot) return;
        bot.soloScore = u.solo;
        bot.meleeScore = u.melee;
      });
      writeLocal();
      return Promise.resolve({ bots: Store.bots });
    },

    /** 上报一场对局结果并结算 ELO。scoreA 取 1 / 0.5 / 0。 */
    reportMatch: function (aId, bId, scoreA) {
      scoreA = scoreA >= 0.75 ? 1 : (scoreA >= 0.25 ? 0.5 : 0);
      if (Store.mode === 'remote') {
        return api('POST', 'matches', { a: aId, b: bId, scoreA: scoreA }).then(function (data) {
          if (data && Array.isArray(data.bots)) Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
          return { bots: Store.bots };
        });
      }
      var a = Store.get(aId), b = Store.get(bId);
      if (!a || !b || a === b) return Promise.reject(new Error('对战双方不存在'));
      applyElo(a, b, scoreA);
      writeLocal();
      return Promise.resolve({ a: a, b: b });
    },

    refresh: function () {
      if (Store.mode !== 'remote') return Promise.resolve(Store.bots);
      return api('GET', 'state', null).then(function (data) {
        if (data && Array.isArray(data.bots)) Store.bots = data.bots.map(sanitizeBot).filter(Boolean);
        return Store.bots;
      });
    },

    exportData: function () {
      return {
        app: 'tank-arena', version: 1, exportedAt: new Date().toISOString(),
        bots: Store.bots.map(function (b) { return clone(b); })
      };
    },

    importData: function (data) {
      if (Store.mode === 'remote') return Promise.reject(new Error('云端模式下不支持导入（避免污染公共代码库）'));
      if (!data || !Array.isArray(data.bots)) return Promise.reject(new Error('文件格式不正确：需要包含 bots 数组'));
      var added = 0, updated = 0;
      data.bots.forEach(function (raw) {
        var b = sanitizeBot(raw);
        if (!b) return;
        var existing = Store.get(b.id);
        if (existing) {
          if (existing.builtin) {
            b.id = newId(); b.builtin = false; b.createdAt = Date.now();
            Store.bots.push(b); added++;
          } else {
            existing.name = b.name; existing.author = b.author; existing.code = b.code;
            existing.elo = b.elo; existing.wins = b.wins; existing.losses = b.losses; existing.draws = b.draws;
            existing.soloScore = b.soloScore; existing.meleeScore = b.meleeScore;
            existing.tag = b.tag;
            updated++;
          }
        } else {
          b.builtin = isBuiltinId(b.id);
          Store.bots.push(b); added++;
        }
      });
      writeLocal();
      return Promise.resolve({ added: added, updated: updated });
    },

    /* 供测试或外部调用 */
    applyElo: applyElo,
    expectedScore: expectedScore,
    totalScore: totalScore,
    K_FACTOR: K_FACTOR,
    INIT_ELO: INIT_ELO
  };

  global.TankStore = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
