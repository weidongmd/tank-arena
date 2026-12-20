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
  var SEED_VERSION = 2;          // 内置种子 AI 大版本：升级后重置这 7 个的初始 ELO / 战绩（用户自己的 AI 不动）
  var API_BASE = 'api/';
  var K_FACTOR = 32;
  var INIT_ELO = 1200;

  var builtins = (global.SampleBots && global.SampleBots.bots) || [];

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function newId() { return 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6); }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
  function isBuiltinId(id) { return builtins.some(function (b) { return b.id === id; }); }

  /** 内置种子 AI 的出厂设定：带初始 ELO 与基准战绩（在线版上线时的天梯前 7 名） */
  function makeSeedBot(b) {
    var rec = b.record || {};
    return {
      id: b.id, name: b.name, author: b.author || '系统 AI', tag: b.tag || '',
      code: b.code, builtin: true,
      elo: num(b.elo, INIT_ELO),
      wins: num(rec.w, 0), draws: num(rec.d, 0), losses: num(rec.l, 0),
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

  /* ---------------------------- 远端 API ---------------------------- */

  function api(method, path, body) {
    return fetch(API_BASE + path, {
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

  function detectRemote() {
    if (typeof fetch !== 'function' || !global.location || global.location.protocol === 'file:') return Promise.resolve(null);
    return new Promise(function (resolve) {
      var done = false;
      var finish = function (val) { if (!done) { done = true; clearTimeout(timer); resolve(val); } };
      var timer = setTimeout(function () { finish(null); }, 1800);
      fetch(API_BASE + 'state', { headers: { 'Accept': 'application/json' }, cache: 'no-store' })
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

    get: function (id) {
      for (var i = 0; i < Store.bots.length; i++) if (Store.bots[i].id === id) return Store.bots[i];
      return null;
    },

    /** 按 ELO 从高到低排序的副本 */
    sorted: function () {
      return Store.bots.slice().sort(function (a, b) {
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
    K_FACTOR: K_FACTOR,
    INIT_ELO: INIT_ELO
  };

  global.TankStore = Store;
})(typeof globalThis !== 'undefined' ? globalThis : this);
