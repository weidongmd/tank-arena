#!/usr/bin/env node
/*!
 * TANK ARENA · 云端联机服务（零依赖，只需要 Node.js 18+）
 *
 *   node server.js                 启动在 http://localhost:8787
 *   PORT=9000 node server.js       换端口
 *   ADMIN_TOKEN=secret node server.js   允许通过 X-Admin-Token 删除代码库里的 AI
 *   DATA_FILE=/path/state.json node server.js   指定数据文件（默认 ./data/state.json）
 *   ALLOW_ORIGIN=https://a.example node server.js   CORS 允许的来源（默认 *）
 *
 * 提供：
 *   - 静态站点（index.html / css / js）
 *   - GET  /api/state          代码库 + ELO + 天梯得分
 *   - POST /api/bots           提交 / 更新 AI：{ id?, name, author, code }
 *   - POST /api/matches        上报 1v1 对局并结算 ELO：{ a, b, scoreA }
 *   - POST /api/ladder         上报一场天梯赛（单人赛得分 + 混战得分，0–100）：{ updates: [{ id, solo, melee }] }
 *   - DEL  /api/bots/:id       管理员删除（需要 X-Admin-Token）
 * 数据保存在 data/state.json；前端检测到 /api/state 可用会自动切换到「云端联机」模式。
 * 已开启 CORS：GitHub Pages 等纯静态前端可跨域调用本服务的 /api/*。
 * 注意：对局仍在访问者浏览器里运行，赛果由浏览器上报，适合娱乐性赛事，不适合严肃排名。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const DATA_FILE = process.env.DATA_FILE || path.join(DATA_DIR, 'state.json');
const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || '*';

const K_FACTOR = 32;
const INIT_ELO = 1200;
const MAX_BOTS = 300;
const MAX_BODY = 256 * 1024;
const MAX_CODE = 64 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

/* 内置示例 AI（复用浏览器端 js/bots.js） */
let SampleBots = [];
try {
  const mod = require('./js/bots.js');
  SampleBots = (mod && mod.bots) || [];
} catch (e) {
  console.warn('未能加载内置示例 AI：' + e.message);
}

let data = { bots: [], updatedAt: 0 };

/* ---------------------------- 数据读写 ---------------------------- */

function scoreNum(v) {
  return (typeof v === 'number' && isFinite(v) && v >= 0) ? Math.round(Math.min(100, v) * 10) / 10 : null;
}

function seedBots() {
  return SampleBots.map(function (b) {
    var rec = b.record || {};
    return {
      id: b.id, name: b.name, author: b.author || '系统 AI', tag: b.tag || '', code: b.code,
      builtin: true,
      elo: Number(b.elo) || INIT_ELO,
      wins: Number(rec.w) || 0, draws: Number(rec.d) || 0, losses: Number(rec.l) || 0,
      soloScore: scoreNum(b.soloScore), meleeScore: scoreNum(b.meleeScore),
      createdAt: 0
    };
  });
}

function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.bots)) data = parsed;
    }
  } catch (e) {
    console.warn('读取 data/state.json 失败，将使用空数据：' + e.message);
  }
  let changed = false;
  seedBots().forEach(function (b) {
    const cur = data.bots.filter(function (x) { return x.id === b.id; })[0];
    if (!cur) { data.bots.push(b); changed = true; return; }
    // 内置 AI 的代码/名字随版本升级（保留服务器上已累计的 ELO 与战绩）
    if (cur.code !== b.code || cur.name !== b.name || cur.tag !== b.tag || cur.author !== b.author || !cur.builtin) {
      cur.name = b.name; cur.tag = b.tag; cur.author = b.author; cur.code = b.code; cur.builtin = true;
      changed = true;
    }
    // 老数据迁移：种子上还没有天梯得分字段（从未打过新赛制）→ 写入基准得分
    if (scoreNum(cur.soloScore) === null && scoreNum(cur.meleeScore) === null && scoreNum(b.soloScore) !== null) {
      cur.soloScore = b.soloScore; cur.meleeScore = b.meleeScore;
      changed = true;
    }
  });
  if (changed) saveData();
}

function saveData() {
  data.updatedAt = Date.now();
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, DATA_FILE);
}

/* ---------------------------- HTTP 工具 ---------------------------- */

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function fail(res, status, message) { sendJson(res, status, { error: message }); }

function readBody(req) {
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', function () {
      if (!chunks.length) { resolve({}); return; }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(Object.assign(new Error('JSON 解析失败'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function newId() { return 'u-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'); }

function cleanText(v, max, fallback) {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
  return s || fallback;
}

function expectedScore(ra, rb) { return 1 / (1 + Math.pow(10, (rb - ra) / 400)); }

/* ---------------------------- API ---------------------------- */

async function handleApi(req, res, url) {
  const p = url.pathname.replace(/^\/api\/?/, '');
  const method = (req.method || 'GET').toUpperCase();

  if (p === 'state' && method === 'GET') {
    return sendJson(res, 200, { bots: data.bots, updatedAt: data.updatedAt });
  }

  if (p === 'bots' && method === 'POST') {
    const body = await readBody(req);
    const name = cleanText(body.name, 24, '未命名 AI');
    const author = cleanText(body.author, 24, '匿名');
    const code = typeof body.code === 'string' ? body.code : '';
    if (!code.trim()) return fail(res, 400, '代码不能为空');
    if (Buffer.byteLength(code, 'utf8') > MAX_CODE) return fail(res, 413, '代码太长了（上限 64KB）');

    let bot = null;
    if (typeof body.id === 'string' && body.id) {
      const existing = data.bots.find(function (b) { return b.id === body.id; });
      // 只允许原作者用同一个 id 覆盖（轻量防误改；不是严格鉴权）
      if (existing && !existing.builtin && existing.author === author) bot = existing;
    } else {
      bot = data.bots.find(function (b) { return !b.builtin && b.name === name && b.author === author; }) || null;
    }

    if (bot) {
      bot.name = name;
      bot.code = code;
    } else {
      if (data.bots.length >= MAX_BOTS) return fail(res, 409, '代码库已满（' + MAX_BOTS + ' 个），请联系管理员清理');
      bot = {
        id: newId(), name: name, author: author, tag: '', code: code, builtin: false,
        elo: INIT_ELO, wins: 0, losses: 0, draws: 0, soloScore: null, meleeScore: null, createdAt: Date.now()
      };
      data.bots.push(bot);
    }
    saveData();
    return sendJson(res, 200, { bot: bot, bots: data.bots });
  }

  if (p.indexOf('bots/') === 0 && method === 'DELETE') {
    if (!ADMIN_TOKEN || req.headers['x-admin-token'] !== ADMIN_TOKEN) {
      return fail(res, 403, '需要管理员令牌（启动服务时设置 ADMIN_TOKEN 环境变量）');
    }
    const id = decodeURIComponent(p.slice(5));
    const bot = data.bots.find(function (b) { return b.id === id; });
    if (!bot) return fail(res, 404, '找不到该 AI');
    if (bot.builtin) return fail(res, 400, '内置示例不可删除');
    data.bots = data.bots.filter(function (b) { return b.id !== id; });
    saveData();
    return sendJson(res, 200, { bots: data.bots });
  }

  if (p === 'matches' && method === 'POST') {
    const body = await readBody(req);
    const a = data.bots.find(function (b) { return b.id === body.a; });
    const b = data.bots.find(function (b) { return b.id === body.b; });
    if (!a || !b || a === b) return fail(res, 404, '对战双方不存在');
    let scoreA = Number(body.scoreA);
    scoreA = scoreA >= 0.75 ? 1 : (scoreA >= 0.25 ? 0.5 : 0);
    const ea = expectedScore(a.elo, b.elo);
    const d = K_FACTOR * (scoreA - ea);
    a.elo = Math.round((a.elo + d) * 10) / 10;
    b.elo = Math.round((b.elo - d) * 10) / 10;
    if (scoreA === 1) { a.wins++; b.losses++; }
    else if (scoreA === 0) { b.wins++; a.losses++; }
    else { a.draws++; b.draws++; }
    saveData();
    return sendJson(res, 200, { bots: data.bots });
  }

  if (p === 'ladder' && method === 'POST') {
    const body = await readBody(req);
    const list = Array.isArray(body.updates) ? body.updates.slice(0, 32) : [];
    const updated = [];
    list.forEach(function (u) {
      if (!u || typeof u.id !== 'string') return;
      const bot = data.bots.find(function (b) { return b.id === u.id; });
      const solo = scoreNum(u.solo), melee = scoreNum(u.melee);
      if (!bot || solo === null || melee === null) return;
      bot.soloScore = solo;
      bot.meleeScore = melee;
      updated.push({ id: bot.id, solo: solo, melee: melee });
    });
    if (!updated.length) return fail(res, 400, '没有有效的天梯成绩（需要 updates: [{ id, solo, melee }]）');
    saveData();
    return sendJson(res, 200, { bots: data.bots, updated: updated });
  }

  return fail(res, 404, '接口不存在');
}

/* ---------------------------- 静态文件 ---------------------------- */

const BLOCKED_PREFIXES = ['data/', '.git/', 'tests/', 'node_modules/'];
const BLOCKED_FILES = ['server.js', 'README.md', 'package.json', 'package-lock.json'];

function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch (e) { return fail(res, 400, '路径编码错误'); }
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(ROOT, rel));
  if (filePath !== ROOT && filePath.indexOf(ROOT + path.sep) !== 0) return fail(res, 403, '禁止访问');
  const relPosix = path.relative(ROOT, filePath).split(path.sep).join('/');
  if (BLOCKED_FILES.indexOf(relPosix) >= 0 || BLOCKED_PREFIXES.some(function (p) { return relPosix.indexOf(p) === 0; }) || relPosix.split('/').some(function (seg) { return seg.charAt(0) === '.'; })) {
    return fail(res, 403, '禁止访问');
  }
  fs.stat(filePath, function (err, st) {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    if ((req.method || 'GET').toUpperCase() === 'HEAD') { res.end(); return; }
    fs.createReadStream(filePath).pipe(res);
  });
}

/* ---------------------------- 启动 ---------------------------- */

const server = http.createServer(function (req, res) {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { return fail(res, 400, '非法请求'); }

  // 跨域：GitHub Pages（或任意静态前端）可以直接 fetch 本服务的 /api/*
  res.setHeader('Access-Control-Allow-Origin', ALLOW_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Token');
  res.setHeader('Access-Control-Max-Age', '86400');
  if ((req.method || '').toUpperCase() === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url.pathname.indexOf('/api/') === 0) {
    handleApi(req, res, url).catch(function (err) {
      if (res.headersSent) { res.end(); return; }
      fail(res, err.status || 500, err.message || '服务器内部错误');
    });
    return;
  }
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return fail(res, 405, '方法不允许');
  serveStatic(req, res, url);
});

loadData();
server.listen(PORT, HOST, function () {
  console.log('TANK ARENA 已启动');
  console.log('  本机访问: http://localhost:' + PORT + '   （局域网其他设备用本机 IP 访问）');
  console.log('  数据文件: ' + DATA_FILE + '  · 当前 AI 数: ' + data.bots.length);
  if (!ADMIN_TOKEN) console.log('  提示: 未设置 ADMIN_TOKEN，DELETE /api/bots/:id 返回 403，前端也不显示删除按钮');
});
