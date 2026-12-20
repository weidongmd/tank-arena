/*!
 * Tank Arena · 对战回顾（Replay）
 * 引擎是确定性的：只要记住「地图 + seed + 坦克顺序 + 每帧每辆坦克的操作」，就能 100% 重演一整场。
 * 这里把每帧操作压成 4 字节/辆（move int16，turn 15bit + fire 1bit），量化误差 < 1e-4 → 重放与原局一致；
 * base64 后存 localStorage 最近 6 场。
 * 暴露：global.TankReplay { init, begin, recordFrame, finish, cancel, list, get, decode, actionAt, summary, exportText }
 */
(function (global) {
  'use strict';

  var KEY = 'tank_arena_replays_v1';
  var MAX_ITEMS = 6;
  var MAX_FRAMES = 60 * 50;          // 单场最多录 50 秒（单局限时 45 秒）
  var MAX_STORE_CHARS = 1400000;     // localStorage 只存到约 1.4MB 字符

  function bytesToB64(u8) {
    var CH = 0x8000, out = '';
    for (var i = 0; i < u8.length; i += CH) {
      out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(u8.length, i + CH)));
    }
    return btoa(out);
  }

  function b64ToBytes(str) {
    var bin = atob(str), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtWhen(ts) {
    var d = new Date(ts);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  var Replay = {
    list: [],          // 最新在前
    _cur: null,        // 正在录制的这一场
    _memOnly: [],      // localStorage 写满时的内存兜底（只会保留最近几条）

    init: function () {
      this.list = [];
      try {
        var raw = global.localStorage.getItem(KEY);
        if (raw) {
          var arr = JSON.parse(raw);
          if (Array.isArray(arr)) {
            this.list = arr.filter(function (e) {
              return e && e.v === 1 && Array.isArray(e.tanks) && typeof e.data === 'string' && e.frames > 0;
            }).slice(0, MAX_ITEMS);
          }
        }
      } catch (e) { this.list = []; }
      return this.list;
    },

    /** 新对局开始录制。meta: { mode, mapId, mapName, seed, timeLimit, tanks:[{name,author,color}] } */
    begin: function (meta) {
      var n = (meta.tanks || []).length;
      if (!n || n > 8) { this._cur = null; return; }
      var copy = meta.tanks.map(function (t) { return { name: t.name, author: t.author || '', color: t.color || '#22d3ee' }; });
      this._cur = {
        meta: {
          mode: meta.mode === 'ladder' ? 'ladder' : 'warmup',
          mapId: meta.mapId, mapName: meta.mapName, seed: (meta.seed >>> 0),
          timeLimit: meta.timeLimit || 45, tanks: copy
        },
        n: n, frames: 0,
        buf: new Uint8Array(MAX_FRAMES * n * 4)
      };
    },

    /** 每帧把「所有坦克本帧的最终操作」记下来（与 state.tanks 下标对齐） */
    recordFrame: function (actions) {
      var c = this._cur;
      if (!c || c.frames >= MAX_FRAMES) return;
      var base = c.frames * c.n * 4, buf = c.buf;
      for (var i = 0; i < c.n; i++) {
        var a = actions && actions[i];
        var mv = a && typeof a.move === 'number' && isFinite(a.move) ? a.move : 0;
        var tn = a && typeof a.turn === 'number' && isFinite(a.turn) ? a.turn : 0;
        // move: int16；turn: 15 bit 有符号（-16384..16383）+ 最低位存 fire
        var mq = Math.max(-32767, Math.min(32767, Math.round(Math.max(-1, Math.min(1, mv)) * 32767)));
        var tq = Math.max(-16384, Math.min(16383, Math.round(Math.max(-1, Math.min(1, tn)) * 16384)));
        var tf = ((tq << 1) | (a && a.fire ? 1 : 0)) & 0xffff;
        var o = base + i * 4;
        buf[o] = mq & 0xff; buf[o + 1] = (mq >> 8) & 0xff;
        buf[o + 2] = tf & 0xff; buf[o + 3] = (tf >> 8) & 0xff;
      }
      c.frames++;
    },

    /** 对局结束：封包存入列表。result: state.result；stats: [{hits,shots,dmg,kills}] */
    finish: function (result, stats) {
      var c = this._cur;
      this._cur = null;
      if (!c || c.frames < 2) return null;
      var used = c.buf.subarray(0, c.frames * c.n * 4);
      var res = null;
      if (result) {
        res = {
          winner: (result.winner === null || result.winner === undefined) ? null : result.winner,
          reason: result.reason || '',
          time: Math.round((result.time || 0) * 100) / 100,
          hp: (result.hp || []).slice()
        };
      }
      var entry = {
        v: 1,
        id: 'rp-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 46656).toString(36),
        createdAt: Date.now(),
        mode: c.meta.mode, mapId: c.meta.mapId, mapName: c.meta.mapName,
        seed: c.meta.seed, timeLimit: c.meta.timeLimit,
        tanks: c.meta.tanks, frames: c.frames, fps: 60,
        data: bytesToB64(used),
        result: res,
        stats: stats ? stats.map(function (s) {
          return { hits: s.hits | 0, shots: s.shots | 0, dmg: s.dmg | 0, kills: s.kills | 0 };
        }) : null
      };
      this.list.unshift(entry);
      while (this.list.length > MAX_ITEMS) this.list.pop();
      this._persist();
      return entry;
    },

    /** 重置 / 新对局顶替时丢弃未完成的录制 */
    cancel: function () { this._cur = null; },

    _persist: function () {
      try {
        var s = JSON.stringify(this.list);
        while (this.list.length > 1 && s.length > MAX_STORE_CHARS) {
          this.list.pop();
          s = JSON.stringify(this.list);
        }
        global.localStorage.setItem(KEY, s);
      } catch (e) {
        // 隐私模式 / 配额不足：保留在内存里照样能回看，只是刷新后丢失
        this._memOnly = this.list.slice(0, 3);
      }
    },

    get: function (id) {
      for (var i = 0; i < this.list.length; i++) if (this.list[i].id === id) return this.list[i];
      return null;
    },

    /** 解码一条回放为逐帧读取器 */
    decode: function (entry) {
      var u8 = b64ToBytes(entry.data);
      return { u8: u8, n: entry.tanks.length, frames: entry.frames };
    },

    /** 取第 frame 帧所有坦克的操作数组（与 state.tanks 对齐） */
    actionAt: function (dec, frame) {
      var out = new Array(dec.n), n = dec.n, u8 = dec.u8;
      for (var i = 0; i < n; i++) {
        var o = (frame * n + i) * 4;
        var mq = u8[o] | (u8[o + 1] << 8); if (mq >= 0x8000) mq -= 0x10000;
        var tf = u8[o + 2] | (u8[o + 3] << 8); if (tf >= 0x8000) tf -= 0x10000;
        out[i] = { move: mq / 32767, turn: (tf >> 1) / 16384, fire: (tf & 1) === 1 };
      }
      return out;
    },

    reasonText: function (entry) {
      var r = entry.result;
      if (!r) return '';
      if (r.winner === null || r.winner === undefined) return r.reason === 'draw' ? '平局' : '同归于尽';
      var w = entry.tanks[r.winner];
      var name = w ? w.name : ('坦克' + (r.winner + 1));
      if (r.reason === 'crash') return name + ' 获胜（对手崩溃）';
      if (r.reason === 'time') return name + ' 血量领先获胜';
      return name + ' 击毁全部对手';
    },

    /** 摘要：模式、地图、时间、胜者 */
    summary: function (entry) {
      var r = entry.result;
      var winner = r && r.winner !== null && r.winner !== undefined && entry.tanks[r.winner] ? entry.tanks[r.winner].name : null;
      return {
        modeText: entry.mode === 'ladder' ? '天梯赛' : '热身测试',
        when: fmtWhen(entry.createdAt),
        mapName: entry.mapName || '',
        count: entry.tanks.length,
        winner: winner,
        reason: this.reasonText(entry),
        seconds: r ? r.time : entry.frames / 60
      };
    },

    exportText: function (entry) { return JSON.stringify(entry); },

    MAX_ITEMS: MAX_ITEMS,
    MAX_FRAMES: MAX_FRAMES,
    KEY: KEY
  };

  global.TankReplay = Replay;
})(typeof globalThis !== 'undefined' ? globalThis : this);
