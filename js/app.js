/*!
 * Tank Arena · 页面主逻辑（多车混战版）
 * 负责：参战模型（历史排行前 4 名只读 + 本次上传的模型可编辑）、代码编辑 / 只读查看弹窗、
 *       固定步长对战循环（N 车并行决策）、动态 HUD / 结算面板、战报日志、
 *       天梯赛（5 名：单人赛单循环 10 场 + 5 场混战，各占 50%；赛后给出本轮各模型具体成绩）、
 *       代码库渲染、导入导出、文档交互。页面载入后不自动开战，由用户点「开始对战 / 开始天梯赛」。
 */
(function (global) {
  'use strict';

  var Eng = global.TankEngine;
  var SB = global.TankSandbox;
  var Store = global.TankStore;
  var SampleBots = global.SampleBots;
  var Replay = global.TankReplay;
  var STEP = Eng.STEP;
  var TIME_LIMIT = 45;
  var MAX_TANKS = Eng.MAX_TANKS || 8;
  var MIN_TANKS = 2;
  var COLORS = Eng.COLORS || ['#22d3ee', '#fb7185', '#fbbf24', '#a78bfa', '#34d399', '#fb923c', '#60a5fa', '#e879f9'];
  var DEFAULT_MAP = Eng.MAPS[0].id;

  var $ = function (id) { return document.getElementById(id); };

  var app = {
    state: null,
    runners: [],          // 与 state.tanks 下标对齐，编译失败的为 null
    roster: [],           // 由 Store 派生：[{ botId, name, author, code, rank, isTop, editable, mine, fill }]
    running: false,
    starting: false,
    pumping: false,
    speed: 1,
    mapId: DEFAULT_MAP,
    matchSeq: 0,
    mode: 'casual',       // 'casual' | 'ladder'
    ladder: null,
    _doneWaiters: [],
    botErrCount: [],
    crashed: {},          // idx -> true（崩溃 / 编译失败）
    modal: { idx: -1, botId: '', challenge: false, readOnly: false },
    view: null,
    _chips: [],
    lastReplay: null,     // 刚刚结束的那一场的回放条目
    lastLadderSummary: null, // 最近一轮完成的天梯赛成绩明细（面板与弹窗共用）
    replay: null          // 回顾播放器（setupReplay 里初始化）
  };
  global.__arena = app; // 调试 / 自动化测试钩子

  var el = {};
  var toastTimer = null;
  var replay = null;   // 回顾播放器状态（setupReplay 里初始化，等同 app.replay）

  var ICON_PLAY = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
  var ICON_PAUSE = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';

  /* ============================ 小工具 ============================ */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function hexA(hex, a) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var n = parseInt(h, 16);
    if (!isFinite(n)) return 'rgba(148,163,184,' + a + ')';
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function fmtClock(sec) {
    var t = Math.max(0, Math.ceil((sec || 0) - 1e-6));
    var m = Math.floor(t / 60), s = t % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  function fmtT(sec) { return (sec || 0).toFixed(1) + 's'; }

  function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); }

  function nextFrame() {
    return new Promise(function (resolve) {
      var done = false;
      var fin = function () { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(fin);
      setTimeout(fin, 60); // 后台标签页 rAF 会暂停，用定时器兜底
    });
  }

  function redrawSync() {
    if (app.view && app.state) app.view.draw(app.state, 0);
  }

  function toast(msg, type) {
    var t = el.toast;
    t.textContent = msg;
    t.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 2600);
  }

  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 0);
  }

  function readFile(file, cb) {
    var reader = new FileReader();
    reader.onload = function () { cb(String(reader.result || '')); };
    reader.onerror = function () { toast('读取文件失败', 'err'); };
    reader.readAsText(file, 'utf-8');
  }

  function rosterColor(i) { return COLORS[i % COLORS.length]; }

  function isLadderLocked() { return !!(app.ladder && app.ladder.active); }

  /* ============================ 初始化 ============================ */

  function cacheEls() {
    ['modePill', 'modeText', 'btnQuick', 'tabsMeta', 'stage', 'overlay', 'ovKicker', 'ovTitle', 'ovReason', 'ovStats',
      'ovAgain', 'ovClose', 'ovReplay', 'ladderBanner', 'btnStart', 'btnReset', 'btnReplay', 'speedSeg', 'mapSel', 'log', 'timer', 'stateLabel',
      'hudRoster', 'rosterList', 'rosterCount', 'btnAddTank', 'btnLadder', 'btnLadderStop', 'btnRefresh',
      'btnExport', 'fileImport', 'ladderProgress', 'ladderResult', 'ladderBar', 'ladderText', 'ladderBody', 'libCount', 'libraryGrid',
      'tplCode', 'btnCopyTpl', 'btnDownloadTpl', 'toast', 'editorModal', 'modalBackdrop', 'modalClose', 'modalDot',
      'modalToolbar', 'modalTitle', 'modalSub', 'modalName', 'modalAuthor', 'modalPreset', 'modalFile', 'modalClear', 'modalCode',
      'modalGutter', 'modalStatus', 'modalCount', 'modalCancel', 'modalSave', 'modalApply',
      'ladderDoneModal', 'ladderDoneBackdrop', 'ladderDoneClose', 'ladderDoneOk', 'ladderDoneBody', 'ladderDoneSub', 'ladderDoneStatus',
      'replayModal', 'replayBackdrop', 'replayClose', 'replayDot', 'replayTitle', 'replaySub', 'replayCanvas', 'replayPlay',
      'replayRange', 'replayTime', 'replaySpeedSeg', 'replaySave', 'replayHistory', 'replayResult'
    ].forEach(function (id) { el[id] = $(id); });
    el.panel = document.querySelector('.panel');
    el.arenaCard = document.querySelector('.arena-card');
    el.modalCard = el.editorModal.querySelector('.modal-card');
  }

  async function init() {
    cacheEls();
    app.view = new ArenaView(el.stage);
    el.tplCode.textContent = SampleBots.template;

    initMaps();
    setupTabs();
    setupModal();
    setupReplay();
    bindArena();
    bindRoster();
    bindLadder();
    bindDocs();

    // 存储：优先尝试云端联机（server.js），否则本地 localStorage
    try {
      await Store.init();
    } catch (err) {
      // 极端情况：存储初始化失败也不阻塞页面
      console.error(err);
    }
    renderModePill();
    setupModePill();

    // 上场对战回顾（本地保存最近 6 场录像）
    try { Replay.init(); } catch (err) { console.error(err); }
    updateReplayButtons();

    renderLibrary();
    resetBoard();
    setupLiveSync();
    requestAnimationFrame(frameLoop);
    // 显式配置了云端地址却暂时没连上（托管冷启动 / 网络抖动）→ 先降级本地并在 2.5 秒后再试一次
    if (Store.canRetryRemote()) setTimeout(function () { tryReconnect(true); }, 2500);
  }

  function frameLoop(ts) {
    requestAnimationFrame(frameLoop);
    var dt = app._lastTs ? (ts - app._lastTs) / 1000 : 0;
    app._lastTs = ts;
    if (app.replay && app.replay.open) { stepReplay(Math.min(dt, 0.1)); return; }
    if (app.view && app.state) app.view.draw(app.state, dt);
  }

  /* ============================ 顶部 / 标签页 ============================ */

  function renderModePill() {
    var remote = Store.mode === 'remote';
    var retry = !remote && Store.canRetryRemote && Store.canRetryRemote();
    el.modePill.classList.toggle('remote', remote);
    el.modePill.classList.toggle('retry', retry);
    el.modeText.textContent = remote ? '云端联机' : (retry ? '本地模式 · 点此重连云端' : '本地模式');
    el.modePill.title = remote
      ? '共享云端：代码库与天梯存在公网服务器，所有访问者共享同一张实时天梯（约每 8 秒自动同步）'
      : (retry
        ? '未能连接云端共享后端（上传与天梯成绩现在只会记在本机）—— 点击重试连接云端'
        : '代码库与天梯成绩保存在本浏览器的 localStorage（可在天梯页导出 / 导入 JSON）');
  }

  /** 云端模式胶囊：本地降级且配置了云端地址时，点击可手动重连云端共享代码库 */
  function setupModePill() {
    el.modePill.addEventListener('click', function () {
      if (Store.mode === 'remote' || !Store.canRetryRemote()) return;
      tryReconnect(false);
    });
  }

  var reconnecting = false;
  function tryReconnect(silent) {
    if (reconnecting || Store.mode === 'remote' || !Store.canRetryRemote()) return;
    reconnecting = true;
    if (!silent) toast('正在重连云端共享后端…');
    Store.retryRemote().then(function (ok) {
      reconnecting = false;
      renderModePill();
      if (!ok) {
        if (!silent) toast('仍无法连接云端，当前为本地模式', 'warn');
        return;
      }
      renderLibrary();
      resetBoard();
      toast('已连接云端共享天梯：代码库与排行已同步');
    }).catch(function () {
      reconnecting = false;
      renderModePill();
      if (!silent) toast('重连云端失败，当前为本地模式', 'warn');
    });
  }

  /* 共享模式：定时向服务器拉取最新代码库与 ELO（天梯赛进行中 / 页面不可见时跳过） */
  var liveTimer = null;
  function setupLiveSync() {
    if (Store.mode !== 'remote') return;
    var busy = false;
    function tick() {
      if (busy || document.hidden || isLadderLocked() || app.starting) return;
      busy = true;
      Store.refresh().then(function () {
        renderLibrary();
      }).catch(function () { /* 网络抖动时静默，下一轮再试 */ }).then(function () { busy = false; });
    }
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = setInterval(tick, 8000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
  }

  function setupTabs() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (btn) {
      btn.addEventListener('click', function () {
        switchTab(btn.getAttribute('data-tab'));
        if (btn.classList.contains('btn')) {
          el.panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  function switchTab(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.pane'), function (p) {
      p.classList.toggle('active', p.id === 'pane-' + name);
    });
  }

  /* ============================ 参战模型（历史前 4 只读 + 本次上传的模型可编辑） ============================ */

  /** 本次上传的模型：自己的（非内置）AI 里最新创建的一个（本地模式 = 所有非内置） */
  function latestMine() {
    var mine = Store.bots.filter(function (b) { return !b.builtin && Store.isMine(b.id); });
    mine.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    return mine[0] || null;
  }

  /** 由代码库派生右侧参战名单：历史排行前 4 名（只读）+ 本次上传的模型（可编辑） */
  function buildRoster() {
    var sorted = Store.sorted();
    var top4 = sorted.slice(0, 4);
    var mine = latestMine();
    var out = top4.map(function (b, i) {
      var editable = !!mine && mine.id === b.id;   // 我的模型已闯进前 4：仍属于「本次上传」，可以编辑
      return { botId: b.id, name: b.name, author: b.author || '匿名', code: b.code,
               rank: i + 1, isTop: true, editable: editable, mine: editable, fill: false };
    });
    if (mine && top4.indexOf(mine) < 0) {
      out.push({ botId: mine.id, name: mine.name, author: mine.author || '匿名', code: mine.code,
                 rank: sorted.indexOf(mine) + 1, isTop: false, editable: true, mine: true, fill: false });
    } else if (mine && top4.indexOf(mine) >= 0 && sorted[4]) {
      // 本次上传已在前 4：第 5 名由当前排名顺位补足（只读）
      var f = sorted[4];
      out.push({ botId: f.id, name: f.name, author: f.author || '匿名', code: f.code,
                 rank: 5, isTop: false, editable: false, mine: false, fill: true });
    }
    app.roster = out;
    return out;
  }

  function renderRoster() {
    buildRoster();
    var locked = isLadderLocked();
    var mine = latestMine();
    el.rosterCount.textContent = app.roster.length + ' / 5';
    el.btnAddTank.disabled = locked;
    el.btnAddTank.textContent = mine ? '上传新的 AI 模型（替换本次上传）' : '上传我的 AI 模型（弹窗贴代码）';
    el.btnAddTank.title = mine
      ? '本次上传的「' + mine.name + '」可点卡片上的「编辑」修改；也可以上传一个新模型，由它接替「本次上传」的第 5 名位置'
      : '上传你的 AI 模型：存入代码库（云端联机时写入云端）后成为第 5 名，与历史前 4 名一起出战天梯赛';

    var html = '';
    app.roster.forEach(function (r, i) {
      var color = rosterColor(i);
      var chk = SB.checkSyntax(r.code);
      var lines = r.code.split('\n').length;
      var st = chk.ok
        ? '<span class="st-ok" title="语法检查通过（运行时还会检查是否定义了 think 函数）">✓ 语法通过</span>'
        : '<span class="st-bad" title="' + esc(chk.message) + '">✗ ' + esc(chk.message) + '</span>';
      var role = r.editable
        ? '<span class="badge mine">本次上传 · 可编辑</span>'
        : (r.fill ? '<span class="badge">第 5 位 · 排名补位 · 只读</span>' : '<span class="badge">历史第 ' + r.rank + ' 名 · 只读</span>');
      var ops = r.editable
        ? '<button class="btn tiny primary-line" data-act="edit" data-idx="' + i + '" type="button"' + (locked ? ' disabled' : '') + '>编辑</button>'
        : '<span class="roster-lock" title="历史排行前 4 名只读锁定，不可修改；只有本次上传的模型可以编辑">只读</span>';
      html += '<div class="roster-item' + (r.editable ? ' mine' : '') + (chk.ok ? '' : ' bad') + '" data-idx="' + i + '" data-bot="' + esc(r.botId) + '" style="--tc:' + color + '">' +
        '<div class="roster-order">' + (i + 1) + '</div>' +
        '<div class="roster-main">' +
          '<div class="roster-title"><span class="roster-name">' + esc(r.name) + '</span>' + role + '</div>' +
          '<div class="roster-meta"><span>' + esc(r.author) + '</span><span>·</span>' + st + '<span>·</span><span>' + lines + ' 行</span></div>' +
        '</div>' +
        '<div class="roster-ops">' + ops + '</div>' +
      '</div>';
    });
    if (!mine) {
      html += '<button class="roster-slot" data-act="upload" type="button"' + (locked ? ' disabled' : '') + ' title="上传你的 AI 模型，成为右侧第 5 名（唯一可编辑的模型）">' +
        '<span class="roster-slot-plus">＋</span>' +
        '<span class="roster-slot-text"><b>上传我的 AI 模型</b><small>贴入 think(state, memory) 代码 → 存入代码库 → 作为第 5 名出战天梯赛（只有它可以编辑）</small></span>' +
      '</button>';
    }
    el.rosterList.innerHTML = html || '<div class="roster-empty">先上传你的 AI 模型</div>';
  }

  function bindRoster() {
    el.rosterList.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn || btn.disabled) return;
      if (isLadderLocked()) { toast('天梯赛进行中，先等它跑完', 'warn'); return; }
      var act = btn.getAttribute('data-act');
      if (act === 'edit') openModal(Number(btn.getAttribute('data-idx')));
      else if (act === 'upload') openModal(-1, { challenge: true });
    });

    el.btnAddTank.addEventListener('click', function () {
      if (isLadderLocked()) { toast('天梯赛进行中，先等它跑完', 'warn'); return; }
      openModal(-1, { challenge: true });
    });
  }

  /* ============================ 代码编辑弹窗 ============================ */

  var MODAL_DEFAULT_NAME = '我的新模型';

  function openModal(idx, prefill) {
    if (isLadderLocked()) { toast('天梯赛进行中，先等它跑完', 'warn'); return; }
    var readOnly = !!(prefill && prefill.readOnly);
    var item = (!readOnly && idx >= 0) ? app.roster[idx] : null;
    if (idx >= 0 && !item) return;
    if (item && !item.editable) { toast('历史排行前 4 名只读锁定，只有本次上传的模型可以编辑', 'warn'); return; }

    app.modal.idx = readOnly ? -1 : idx;
    app.modal.readOnly = readOnly;
    app.modal.botId = readOnly ? '' : ((prefill && prefill.botId) || (item && item.botId) || '');
    app.modal.challenge = !readOnly && !!(prefill && prefill.challenge);

    var name = readOnly ? ((prefill && prefill.name) || '未命名')
      : (item ? item.name : ((prefill && prefill.name) || '我的新模型'));
    var author = readOnly ? ((prefill && prefill.author) || '')
      : (item ? (item.author || '') : ((prefill && prefill.author) || ''));
    var code = readOnly ? ((prefill && prefill.code) || '')
      : (item ? item.code : ((prefill && prefill.code) || ''));
    var color = rosterColor(readOnly ? app.roster.length : (idx >= 0 ? idx : app.roster.length));

    el.modalDot.style.background = color;
    el.modalDot.style.color = color;
    el.modalDot.style.boxShadow = '0 0 14px ' + hexA(color, 0.7);
    var mine = latestMine();
    el.modalTitle.textContent = readOnly ? '查看代码'
      : (item ? '编辑我的模型' : '上传你的 AI 模型');
    el.modalSub.textContent = readOnly
      ? '只读查看 · ' + (author || '匿名') + ' 的 AI 代码（只有本次上传的模型可以编辑）'
      : (item
        ? '本次上传的模型 · 修改后点「应用上场」保存到代码库并生效'
        : (mine
          ? '当前本次上传的是「' + mine.name + '」· 提交新模型后由它接替右侧第 5 名（可编辑）'
          : '贴入 think(state, memory) 代码 → 点「应用上场」保存并成为右侧第 5 名（云端联机时写入云端）'));

    // 只读查看：隐藏编辑工具与保存按钮，代码框只读
    el.modalToolbar.style.display = readOnly ? 'none' : '';
    el.modalSave.classList.toggle('hidden', readOnly);
    el.modalApply.classList.toggle('hidden', readOnly);
    el.modalCancel.textContent = readOnly ? '关闭' : '取消';
    el.modalCard.classList.toggle('readonly', readOnly);
    el.modalCode.readOnly = readOnly;
    el.modalName.disabled = readOnly;
    el.modalAuthor.disabled = readOnly;
    el.modalPreset.disabled = readOnly;
    el.modalFile.disabled = readOnly;

    el.modalName.value = name;
    el.modalAuthor.value = author;
    el.modalCode.value = code;
    el.modalPreset.value = '';
    el.modalFile.value = '';

    refreshModalPreset();
    updateModalGutter();
    updateModalCount();
    checkModalSyntax();

    el.editorModal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    setTimeout(function () {
      el.modalCode.focus();
      el.modalCode.setSelectionRange(0, 0);
      el.modalCode.scrollTop = 0;
      updateModalGutter();
    }, 0);
  }

  function closeModal() {
    el.editorModal.classList.add('hidden');
    if (el.ladderDoneModal.classList.contains('hidden')) document.body.style.overflow = '';
    app.modal.idx = -1;
    app.modal.readOnly = false;
  }

  function setModalStatus(cls, text, title) {
    el.modalStatus.className = 'status' + (cls ? ' ' + cls : '');
    el.modalStatus.textContent = text;
    el.modalStatus.title = title || '';
  }

  function updateModalGutter() {
    var n = el.modalCode.value.split('\n').length;
    var out = '';
    for (var i = 1; i <= n; i++) out += i + '\n';
    el.modalGutter.textContent = out;
    el.modalGutter.scrollTop = el.modalCode.scrollTop;
  }

  function updateModalCount() {
    var code = el.modalCode.value;
    el.modalCount.textContent = (code ? code.split('\n').length : 0) + ' 行';
  }

  function checkModalSyntax() {
    var code = el.modalCode.value;
    if (!code.trim()) {
      setModalStatus('', '空');
      return false;
    }
    var res = SB.checkSyntax(code);
    if (res.ok) {
      setModalStatus('ok', '✓ 语法通过', '语法检查通过（真正运行时还会检查是否定义了 think 函数）');
      return true;
    }
    setModalStatus('bad', '✗ ' + res.message, res.message);
    return false;
  }

  function onModalCodeInput() {
    updateModalGutter();
    updateModalCount();
    setModalStatus('', '输入中…');
    clearTimeout(app.modal._t);
    app.modal._t = setTimeout(checkModalSyntax, 320);
  }

  function insertAtCursor(textarea, text) {
    var start = textarea.selectionStart, end = textarea.selectionEnd;
    var v = textarea.value;
    textarea.value = v.slice(0, start) + text + v.slice(end);
    textarea.selectionStart = textarea.selectionEnd = start + text.length;
  }

  function setupModal() {
    el.modalCode.addEventListener('input', onModalCodeInput);
    el.modalCode.addEventListener('scroll', function () { el.modalGutter.scrollTop = el.modalCode.scrollTop; });
    el.modalCode.addEventListener('keydown', function (e) {
      if (e.key === 'Tab') {
        e.preventDefault();
        insertAtCursor(el.modalCode, '  ');
        onModalCodeInput();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter')) {
        e.preventDefault();
        if (!app.modal.readOnly) applyModal();
      }
    });

    el.modalPreset.addEventListener('change', function () {
      var bot = Store.get(el.modalPreset.value);
      el.modalPreset.value = '';
      if (!bot) return;
      el.modalCode.value = SB.normalizeCode(bot.code);
      el.modalName.value = bot.name.slice(0, 16);
      el.modalAuthor.value = (bot.author || '').slice(0, 20);
      app.modal.botId = '';   // 仅作为模板起点：不会覆盖示例 / 别人的模型
      updateModalGutter();
      updateModalCount();
      checkModalSyntax();
      el.modalCode.scrollTop = 0;
      el.modalGutter.scrollTop = 0;
      toast('已载入「' + bot.name + '」');
    });

    el.modalFile.addEventListener('change', function () {
      var f = el.modalFile.files && el.modalFile.files[0];
      if (!f) return;
      readFile(f, function (text) {
        var code = SB.normalizeCode(text);
        if (!code) { toast('文件是空的', 'warn'); return; }
        el.modalCode.value = code;
        var base = f.name.replace(/\.[^.]+$/, '').trim().slice(0, 16);
        var curName = el.modalName.value.trim();
        if (base && (!curName || curName === MODAL_DEFAULT_NAME || /^坦克\d*$/.test(curName))) el.modalName.value = base;
        var curAuthor = el.modalAuthor.value.trim();
        if (!curAuthor || curAuthor === '内置示例' || curAuthor === '匿名') el.modalAuthor.value = '';
        app.modal.botId = '';
        updateModalGutter();
        updateModalCount();
        checkModalSyntax();
        el.modalCode.scrollTop = 0;
        el.modalGutter.scrollTop = 0;
        toast('已载入 ' + f.name);
      });
      el.modalFile.value = '';
    });

    el.modalClear.addEventListener('click', function () {
      el.modalCode.value = '';
      app.modal.botId = '';
      updateModalGutter();
      updateModalCount();
      checkModalSyntax();
      el.modalCode.focus();
    });

    el.modalClose.addEventListener('click', closeModal);
    el.modalCancel.addEventListener('click', closeModal);
    el.modalBackdrop.addEventListener('click', closeModal);
    el.modalSave.addEventListener('click', saveModalToLibrary);
    el.modalApply.addEventListener('click', applyModal);
  }

  /**
   * 应用上场：
   *  - 编辑本次上传的模型（idx ≥ 0，只允许 editable）→ 保存回代码库（云端联机写云端）
   *  - 上传新模型（idx < 0）→ 新建并入库，成为「本次上传的模型」第 5 名
   */
  async function applyModal() {
    var m = app.modal;
    if (m.readOnly) return;
    var code = el.modalCode.value;
    if (!code.trim()) {
      setModalStatus('', '空');
      toast('先贴一段 AI 代码，再点「应用上场」', 'warn');
      el.modalCode.focus();
      return;
    }
    var chk = SB.checkSyntax(code);
    if (!chk.ok) {
      setModalStatus('bad', '✗ ' + chk.message, chk.message);
      toast('语法有错，先修一下再上场', 'err');
      el.modalCode.focus();
      return;
    }
    var isNew = m.idx < 0;
    var item = isNew ? null : app.roster[m.idx];
    if (!isNew && (!item || !item.editable)) {
      toast('历史排行前 4 名只读锁定，只有本次上传的模型可以编辑', 'warn');
      return;
    }
    var name = el.modalName.value.trim().slice(0, 24) || (item ? item.name : '我的新模型');
    var author = el.modalAuthor.value.trim().slice(0, 24) || (item ? item.author : '匿名');
    var editingId = item ? (item.botId || m.botId || '') : (m.botId || '');
    el.modalApply.disabled = true;
    try {
      var bot = await Store.saveBot({ id: editingId || null, name: name, author: author, code: code });
      if (bot && bot.id) m.botId = bot.id;
      closeModal();
      renderLibrary();
      resetBoard();
      switchTab('ladder');
      var where = Store.mode === 'remote' ? '云端' : '代码库';
      var rankInfo = '';
      var saved = bot && bot.id ? Store.get(bot.id) : null;
      if (saved) {
        var rank = Store.sorted().indexOf(saved) + 1;
        if (rank > 0) rankInfo = '（当前第 ' + rank + ' 名' + (Store.totalScore(saved) === null ? ' · 尚未参赛' : '') + '）';
      }
      toast((isNew ? '已上传「' : '已更新「') + name + '」并保存到' + where + rankInfo + '，点顶部「开始天梯赛」出战');
    } catch (err) {
      setModalStatus('bad', '✗ ' + ((err && err.message) || err));
      toast('保存失败：' + ((err && err.message) || err), 'err');
    } finally {
      el.modalApply.disabled = false;
    }
  }

  async function saveModalToLibrary() {
    if (app.modal.readOnly) return;
    var code = el.modalCode.value;
    if (!code.trim()) { toast('代码是空的，先贴一段 AI 代码吧', 'warn'); el.modalCode.focus(); return; }
    var chk = SB.checkSyntax(code);
    if (!chk.ok) {
      setModalStatus('bad', '✗ ' + chk.message, chk.message);
      toast('语法有错，先修一下再保存', 'err');
      el.modalCode.focus();
      return;
    }
    var isNew = app.modal.idx < 0;
    var item = isNew ? null : app.roster[app.modal.idx];
    if (!isNew && (!item || !item.editable)) { toast('历史排行前 4 名只读锁定，只有本次上传的模型可以编辑', 'warn'); return; }
    var name = el.modalName.value.trim().slice(0, 24) || (item ? item.name : '我的新模型');
    var author = el.modalAuthor.value.trim().slice(0, 24) || (item ? item.author : '匿名');
    var editingId = item ? (item.botId || app.modal.botId || '') : (app.modal.botId || '');
    el.modalSave.disabled = true;
    try {
      var bot = await Store.saveBot({ id: editingId || null, name: name, author: author, code: code });
      if (bot && bot.id && !bot.builtin) app.modal.botId = bot.id;
      var where = Store.mode === 'remote' ? '云端' : '代码库';
      setModalStatus('ok', '✓ 已保存到' + where);
      renderLibrary();
      refreshModalPreset();
      switchTab('ladder');
      toast('已保存「' + ((bot && bot.name) || name) + '」到' + where +
        (isNew ? '，点「应用上场」或顶部「开始天梯赛」让它出战' : '，点「应用上场」生效'));
    } catch (err) {
      setModalStatus('bad', '✗ ' + ((err && err.message) || err));
      toast('保存失败：' + (err && err.message ? err.message : err), 'err');
    } finally {
      el.modalSave.disabled = false;
    }
  }

  function refreshModalPreset() {
    var html = '<option value="">载入示例 / 代码库 AI…</option>';
    var builtin = Store.bots.filter(function (b) { return b.builtin; });
    var mine = Store.bots.filter(function (b) { return !b.builtin; });
    if (builtin.length) {
      html += '<optgroup label="内置示例">';
      builtin.forEach(function (b) {
        html += '<option value="' + esc(b.id) + '">' + esc(b.name) + (b.tag ? ' · ' + esc(b.tag) : '') + '</option>';
      });
      html += '</optgroup>';
    }
    if (mine.length) {
      html += '<optgroup label="我的代码">';
      mine.forEach(function (b) {
        html += '<option value="' + esc(b.id) + '">' + esc(b.name) + ' · ' + esc(b.author) + '</option>';
      });
      html += '</optgroup>';
    }
    el.modalPreset.innerHTML = html;
  }

  /* ============================ 地图 / 速度 ============================ */

  function initMaps() {
    var html = '';
    Eng.MAPS.forEach(function (m) { html += '<option value="' + m.id + '">地图 · ' + esc(m.name) + '</option>'; });
    el.mapSel.innerHTML = html;
    el.mapSel.value = app.mapId;
    el.mapSel.addEventListener('change', function () {
      if (isLadderLocked()) { el.mapSel.value = app.mapId; return; }
      app.mapId = el.mapSel.value;
      resetBoard();
    });
  }

  function setSpeed(v) {
    app.speed = v;
    Array.prototype.forEach.call(el.speedSeg.querySelectorAll('button'), function (b) {
      b.classList.toggle('active', Number(b.getAttribute('data-speed')) === v);
    });
  }

  /* ============================ 战报日志 ============================ */

  function pushLog(html, cls) {
    var div = document.createElement('div');
    div.className = 'log-line' + (cls ? ' ' + cls : '');
    div.innerHTML = html;
    el.log.appendChild(div);
    while (el.log.childNodes.length > 90) el.log.removeChild(el.log.firstChild);
    el.log.scrollTop = el.log.scrollHeight;
  }

  function clearLog() {
    el.log.innerHTML = '';
    app.botErrCount = app.state ? app.state.tanks.map(function () { return 0; }) : [];
  }

  function tankSpan(state, idx) {
    var t = state && state.tanks[idx];
    if (!t) return '<b>?</b>';
    return '<b style="color:' + t.color + '">' + esc(t.name) + '</b>';
  }

  function logSys(msg) {
    pushLog('<span class="lt">' + fmtT(app.state ? app.state.time : 0) + '</span><span class="tag sys">系统</span>' + msg);
  }

  function logEvents(events, state) {
    for (var i = 0; i < events.length; i++) {
      var ev = events[i];
      if (ev.t === 'hit') {
        pushLog('<span class="lt">' + fmtT(state.time) + '</span><span class="tag hit">命中</span>' +
          tankSpan(state, ev.owner) + ' 命中 ' + tankSpan(state, ev.target) + ' -' + ev.dmg + '（剩 ' + ev.hp + '）');
      } else if (ev.t === 'kill' && !ev.crash) {
        var killer = ev.owner >= 0 ? tankSpan(state, ev.owner) + ' 击毁 ' : '';
        pushLog('<span class="lt">' + fmtT(state.time) + '</span><span class="tag kill">击毁</span>' +
          killer + tankSpan(state, ev.target) + '！', 'log-big');
      }
    }
  }

  function logBot(idx, text) {
    var t = app.state ? app.state.tanks[idx] : null;
    var label = (t ? t.name : '坦克' + (idx + 1)) + ' 输出';
    pushLog('<span class="lt">' + fmtT(app.state ? app.state.time : 0) + '</span><span class="tag bot">' + esc(label) + '</span><span class="botlog">' + esc(text) + '</span>');
  }

  function logBotError(idx, msg) {
    if (!app.botErrCount) app.botErrCount = [];
    var cnt = app.botErrCount[idx] || 0;
    if (cnt >= 3) return;
    app.botErrCount[idx] = cnt + 1;
    pushLog('<span class="lt">' + fmtT(app.state ? app.state.time : 0) + '</span><span class="tag err">报错</span>' +
      tankSpan(app.state, idx) + '：' + esc(msg) +
      (app.botErrCount[idx] === 3 ? '（后续同类报错不再显示）' : ''));
  }

  function logCompileError(state, idx, message) {
    pushLog('<span class="tag err">编译失败</span>' + tankSpan(state, idx) + '：' + esc(message) + ' → 出局', 'log-big');
  }

  /* ============================ HUD / 控件 ============================ */

  function buildHudChips() {
    var st = app.state;
    app._chips = [];
    if (!st) { el.hudRoster.innerHTML = ''; return; }
    var html = '';
    st.tanks.forEach(function (t, i) {
      html += '<div class="hud-chip" data-idx="' + i + '" style="--tc:' + t.color + '">' +
        '<div class="hud-chip-top"><i class="hud-dot"></i><span class="hud-name">' + esc(t.name) + '</span><span class="hp-num">' + t.hp + '</span></div>' +
        '<div class="hpbar"><i class="fill"></i></div>' +
      '</div>';
    });
    el.hudRoster.innerHTML = html;
    app._chips = Array.prototype.slice.call(el.hudRoster.children);
  }

  function renderHud() {
    var st = app.state;
    if (!st) return;
    for (var i = 0; i < st.tanks.length; i++) {
      var t = st.tanks[i];
      var chip = app._chips[i];
      if (!chip) continue;
      if (!chip._fill) {
        chip._fill = chip.querySelector('.fill');
        chip._num = chip.querySelector('.hp-num');
      }
      chip._fill.style.width = Math.max(0, t.hp) + '%';
      if (t.hp <= 40 && t.hp > 0) {
        chip._fill.classList.add('low');
        chip._fill.style.background = '';
      } else {
        chip._fill.classList.remove('low');
        chip._fill.style.background = 'linear-gradient(90deg,' + hexA(t.color, 0.45) + ',' + t.color + ')';
      }
      chip._num.textContent = t.alive ? t.hp : 0;
      chip.classList.toggle('dead', !t.alive);
    }
    el.timer.textContent = fmtClock(st.timeLeft);
    el.timer.classList.toggle('urgent', st.timeLeft <= 10 && !st.finished && app.running);
  }

  function setPlayButton(mode) {
    var txt = '开始对战', icon = ICON_PLAY;
    if (mode === 'running') { txt = '暂停'; icon = ICON_PAUSE; }
    else if (mode === 'paused') { txt = '继续对战'; }
    else if (mode === 'finished') { txt = '再来一局'; }
    el.btnStart.innerHTML = icon + '<span id="btnStartText">' + txt + '</span>';
  }

  function setLadderUi(active) {
    el.btnStart.disabled = active;
    el.btnReset.disabled = active;
    el.mapSel.disabled = active;
    el.btnQuick.disabled = active;
    el.btnLadder.disabled = active;
    el.btnLadder.classList.toggle('hidden', active);
    el.btnLadderStop.classList.toggle('hidden', !active);
    el.btnLadderStop.disabled = false;
    el.btnLadderStop.textContent = '停止天梯赛';
    el.ovAgain.disabled = active;
  }

  function hideOverlay() {
    el.overlay.classList.add('hidden');
    el.overlay.classList.remove('compact');
  }

  /* ============================ 对战流程 ============================ */

  function cleanupRunners() {
    (app.runners || []).forEach(function (r) {
      if (r) { try { r.destroy(); } catch (e) { /* ignore */ } }
    });
    app.runners = [];
  }

  function rosterTanks() {
    return app.roster.map(function (r, i) {
      return { id: 'r' + i, name: r.name, color: rosterColor(i) };
    });
  }

  function resetBoard() {
    app.matchSeq++;
    app.running = false;
    cleanupRunners();
    if (Replay) Replay.cancel();
    hideOverlay();
    app.view.reset();
    app.crashed = {};
    var mapId = el.mapSel.value || app.mapId;
    app.mapId = mapId;
    app.mode = 'casual';
    buildRoster();

    var list = rosterTanks();
    if (list.length < MIN_TANKS) {
      app.state = null;
      el.hudRoster.innerHTML = '';
      app._chips = [];
      clearLog();
      logSys('参战阵容不足 ' + MIN_TANKS + ' 辆坦克，请先在右侧添加');
      setPlayButton('idle');
      el.stateLabel.textContent = '待添加坦克';
      redrawSync();
      return;
    }
    app.state = Eng.createMatch({ mapId: mapId, timeLimit: TIME_LIMIT, tanks: list });
    app.state.timeLeft = TIME_LIMIT;
    clearLog();
    buildHudChips();
    logSys('战场已就绪 · 地图「' + esc(app.state.mapName) + '」 · ' + app.state.tanks.length + ' 辆混战：' +
      app.state.tanks.map(function (t, i) { return tankSpan(app.state, i); }).join(' · ') + ' · 点击「开始对战」');
    el.ladderBanner.classList.add('hidden');
    renderHud();
    setPlayButton('idle');
    el.stateLabel.textContent = '准备就绪';
    el.timer.classList.remove('urgent');
    app.view.resize();
    redrawSync();
  }

  async function togglePlay() {
    if (isLadderLocked()) return;
    if (app.starting) return;
    if (app.running) { pauseMatch(); return; }
    if (app.state && !app.state.finished && app.runners.some(function (r) { return !!r; })) { resumeMatch(); return; }
    await startFromRoster();
  }

  function startFromRoster() {
    buildRoster();
    if (app.roster.length < MIN_TANKS) {
      toast('至少需要 ' + MIN_TANKS + ' 辆坦克才能开战', 'warn');
      return Promise.resolve(false);
    }
    return beginMatch({
      mode: 'casual',
      mapId: el.mapSel.value || app.mapId,
      tanks: app.roster.map(function (r) { return { name: r.name, author: r.author, code: r.code }; })
    });
  }

  function pauseMatch() {
    app.running = false;
    setPlayButton('paused');
    el.stateLabel.textContent = '已暂停';
    el.timer.classList.remove('urgent');
  }

  function resumeMatch() {
    if (!app.state || app.state.finished) return;
    app.running = true;
    setPlayButton('running');
    el.stateLabel.textContent = '对战中';
    simLoop(app.matchSeq);
  }

  /**
   * 开始一场 2–8 辆坦克的混战。返回 Promise<boolean>：是否成功开打。
   * opts: { mode:'casual'|'ladder', mapId, seed?, tanks:[{name,author,code,color?}] }
   */
  async function beginMatch(opts) {
    if (app.starting) return false;
    app.starting = true;
    var seq = ++app.matchSeq;

    cleanupRunners();
    hideOverlay();
    app.view.reset();
    clearLog();
    app.crashed = {};

    var mapId = opts.mapId || app.mapId;
    app.mapId = mapId;
    el.mapSel.value = mapId;
    app.mode = opts.mode || 'casual';

    var tanksIn = opts.tanks || [];
    var state;
    try {
      state = Eng.createMatch({
        mapId: mapId, timeLimit: TIME_LIMIT, seed: opts.seed,
        tanks: tanksIn.map(function (t, i) {
          return { id: 't' + i, name: t.name || ('坦克' + (i + 1)), color: t.color || rosterColor(i) };
        })
      });
    } catch (err) {
      app.starting = false;
      toast('创建对局失败：' + ((err && err.message) || err), 'err');
      return false;
    }
    state.timeLeft = TIME_LIMIT;
    app.state = state;
    app.botErrCount = tanksIn.map(function () { return 0; });
    // 开始录制本场回顾（seed + 坦克顺序 + 每帧操作 → 可 100% 重放）
    Replay.begin({
      mode: app.mode, mapId: mapId, mapName: state.mapName, seed: state.seed, timeLimit: TIME_LIMIT,
      tanks: state.tanks.map(function (t, i) {
        return { name: t.name, author: (tanksIn[i] && tanksIn[i].author) || '', color: t.color };
      })
    });

    buildHudChips();
    renderHud();
    setPlayButton('idle');
    el.stateLabel.textContent = '正在编译 AI…';

    var makeHooks = function (idx) {
      return {
        onCrash: function (err) { handleCrash(idx, err); },
        onError: function (msg) { logBotError(idx, msg); },
        onLog: function (level, text) { logBot(idx, text); }
      };
    };
    var runners = tanksIn.map(function (t, i) { return SB.createRunner(t.code || '', makeHooks(i)); });
    var results = await Promise.allSettled(runners.map(function (r) { return r.ready; }));

    if (seq !== app.matchSeq) {
      // 期间被重置 / 新对局取代
      Replay.cancel();
      runners.forEach(function (r) { try { r.destroy(); } catch (e) { /* ignore */ } });
      return false;
    }

    var failed = [], valid = [];
    results.forEach(function (r, i) {
      if (r.status === 'fulfilled') valid.push(i);
      else failed.push({ idx: i, message: String((r.reason && r.reason.message) || r.reason) });
    });

    if (valid.length < MIN_TANKS) {
      // 可运行的不到 2 辆：整场取消，把编译错误标到战报里
      Replay.cancel();
      runners.forEach(function (r) { try { r.destroy(); } catch (e) { /* ignore */ } });
      app.runners = [];
      app.starting = false;
      app.crashed = {};
      failed.forEach(function (f) { logCompileError(state, f.idx, f.message); app.crashed[f.idx] = true; });
      pushLog('<span class="tag sys">提示</span>代码里需要定义 <code>function think(state, memory) { ... }</code>（或 <code>strategy</code>）。可参考「API 文档」里的最小模板。');
      el.stateLabel.textContent = 'AI 编译失败';
      renderHud();
      redrawSync();
      toast('至少需要 2 个可运行的 AI 才能开战（' + failed.length + ' 个编译失败）', 'err');
      return false;
    }

    app.runners = runners.map(function (r, i) {
      if (results[i].status === 'fulfilled') return r;
      try { r.destroy(); } catch (e) { /* ignore */ }
      return null;
    });
    failed.forEach(function (f) {
      logCompileError(state, f.idx, f.message);
      app.crashed[f.idx] = true;
      Eng.eliminate(state, f.idx, 'compile');
    });

    app.running = true;
    app.starting = false;
    setPlayButton('running');
    el.stateLabel.textContent = '对战中';
    el.timer.classList.remove('urgent');
    logSys('对局开始 · 地图「' + esc(state.mapName) + '」 · ' + state.tanks.length + ' 辆混战：' +
      state.tanks.map(function (t, i) { return tankSpan(state, i); }).join(' · '));
    if (state.finished) { finishMatch(); return true; }
    simLoop(seq);
    return true;
  }

  function handleCrash(idx, err) {
    var state = app.state;
    if (!state || state.finished) return;
    var tank = state.tanks[idx];
    if (!tank || !tank.alive) return;
    app.crashed[idx] = true;
    pushLog('<span class="lt">' + fmtT(state.time) + '</span><span class="tag err">崩溃</span>' +
      tankSpan(state, idx) + '：' + esc((err && err.message) || err) + ' → 出局', 'log-big');
    Eng.eliminate(state, idx, (err && err.code) || 'crash');
    renderHud();
  }

  async function tickOnce() {
    var state = app.state;
    if (!state || state.finished) return;
    var runners = app.runners;
    var n = state.tanks.length;
    var idxs = [], promises = [];
    for (var i = 0; i < n; i++) {
      if (!state.tanks[i].alive || !runners[i]) continue;
      idxs.push(i);
      promises.push(runners[i].decide(Eng.snapshot(state, i)));
    }
    if (!promises.length) return;
    var acts = await Promise.all(promises);
    if (app.state !== state) return;

    var actions = new Array(n);
    for (var k = 0; k < idxs.length; k++) actions[idxs[k]] = acts[k];

    if (!state.finished) {
      Replay.recordFrame(actions);
      Eng.step(state, actions);
    }
    if (state.events.length) {
      logEvents(state.events, state);
      app.view.handleEvents(state.events, state);
      state.events.length = 0;
    }
    renderHud();
    if (state.finished) finishMatch();
  }

  async function simLoop(seq) {
    if (app.pumping) return;
    app.pumping = true;
    var acc = 0;
    var last = performance.now();
    try {
      while (app.running && app.state && !app.state.finished && seq === app.matchSeq) {
        await nextFrame();
        if (!app.running || seq !== app.matchSeq) break;
        var now = performance.now();
        var dt = Math.min(0.25, (now - last) / 1000);
        last = now;
        acc += dt * app.speed;
        var n = Math.floor(acc / STEP + 1e-9);
        if (n > 0) acc -= n * STEP;
        var cap = app.speed >= 8 ? 24 : 12;
        if (n > cap) { n = cap; acc = 0; }
        for (var i = 0; i < n; i++) {
          if (!app.running || !app.state || app.state.finished || seq !== app.matchSeq) break;
          await tickOnce();
        }
        if (acc > STEP * 6) acc = 0;
      }
    } finally {
      app.pumping = false;
    }
  }

  /* ============================ 结束 / 结果面板 ============================ */

  function pct(hits, shots) { return shots ? Math.round(hits / shots * 100) + '%' : '—'; }

  function ranking(state) {
    var tanks = state.tanks;
    var order = tanks.map(function (t, i) { return i; });
    order.sort(function (a, b) {
      var ta = tanks[a], tb = tanks[b];
      if (tb.hp !== ta.hp) return tb.hp - ta.hp;
      if (ta.alive !== tb.alive) return ta.alive ? -1 : 1;
      if (tb.stats.kills !== ta.stats.kills) return tb.stats.kills - ta.stats.kills;
      if (tb.stats.dmg !== ta.stats.dmg) return tb.stats.dmg - ta.stats.dmg;
      return a - b;
    });
    return order;
  }

  function ovStatsHtml(state, order) {
    var html = '<div class="ov-rank">' +
      '<div class="ov-rank-head">' +
        '<span class="h-rk">#</span><span class="h-tk">坦克</span>' +
        '<span>剩余HP</span><span>命中/开火</span><span>命中率</span><span>伤害</span><span>击毁</span>' +
      '</div>';
    order.forEach(function (idx, pos) {
      var t = state.tanks[idx];
      var dead = !t.alive;
      var top = pos === 0 && state.result && state.result.winner !== null;
      html += '<div class="ov-rank-row' + (top ? ' top' : '') + (dead ? ' out' : '') + '">' +
        '<span class="rk">' + (pos + 1) + '</span>' +
        '<span class="tk"><i style="background:' + t.color + '"></i><span class="nm">' + esc(t.name) + '</span>' +
          (dead ? '<em>' + (app.crashed[idx] ? '崩溃' : '阵亡') + '</em>' : '') + '</span>' +
        '<span class="num">' + t.hp + '</span>' +
        '<span class="num">' + t.stats.hits + ' / ' + t.stats.shots + '</span>' +
        '<span class="num">' + pct(t.stats.hits, t.stats.shots) + '</span>' +
        '<span class="num">' + t.stats.dmg + '</span>' +
        '<span class="num">' + t.stats.kills + '</span>' +
      '</div>';
    });
    return html + '</div>';
  }

  function finishMatch() {
    var state = app.state;
    if (!state || !state.result) return;
    app.running = false;
    var res = state.result;
    var tanks = state.tanks;
    var winner = res.winner;
    var timeUp = state.time >= state.timeLimit - 1e-6;
    var kicker, title, reason, titleColor = null;

    if (winner !== null && winner !== undefined && tanks[winner]) {
      var w = tanks[winner];
      title = w.name + ' 获胜';
      titleColor = w.color;
      if (res.reason === 'crash') {
        var cr = (res.crash !== null && res.crash !== undefined) ? tanks[res.crash] : null;
        kicker = 'CRASH · 对手崩溃';
        reason = (cr ? cr.name + ' 的 AI 异常终止，' : '') + w.name + ' 成为最后的幸存者';
      } else if (res.reason === 'time') {
        kicker = 'TIME UP · 血量领先';
        reason = '时间到，' + w.name + ' 以 ' + w.hp + ' HP 领先全场';
      } else {
        kicker = 'K.O. · 最后的幸存者';
        reason = '击毁全部 ' + (tanks.length - 1) + ' 辆对手，自己还剩 ' + w.hp + ' 点血';
      }
    } else {
      title = '平局';
      titleColor = null;
      if (timeUp) {
        var best = 0;
        tanks.forEach(function (t) { if (t.alive && t.hp > best) best = t.hp; });
        kicker = 'TIME UP · 最高血量并列';
        reason = '时间到，最高血量并列（' + best + ' HP）';
      } else {
        kicker = 'MUTUAL K.O. · 同归于尽';
        reason = '所有坦克在同一刻化为废铁';
      }
    }

    var order = ranking(state);
    el.ovKicker.textContent = kicker;
    el.ovTitle.textContent = title;
    el.ovTitle.className = titleColor ? '' : 'draw';
    el.ovTitle.style.color = titleColor || '';
    el.ovTitle.style.textShadow = titleColor ? '0 0 28px ' + hexA(titleColor, 0.6) : '';
    el.ovReason.textContent = reason;
    el.ovStats.innerHTML = ovStatsHtml(state, order);
    var ladderMode = app.mode === 'ladder';
    el.overlay.classList.toggle('compact', ladderMode);
    el.overlay.classList.remove('hidden');
    el.stateLabel.textContent = winner === null || winner === undefined ? '平局' : (title);
    setPlayButton('finished');
    renderHud();

    pushLog('<span class="tag result">结果</span><b>' + esc(title) + '</b> · ' + esc(reason) + ' · 用时 ' + fmtT(state.time), 'log-big');

    cleanupRunners();

    // 保存本场回顾（热身测试与天梯赛都自动录，最近 6 场留存在本地）
    var entry = null;
    try {
      entry = Replay.finish({ winner: res.winner, reason: res.reason, time: res.time, hp: res.hp },
        tanks.map(function (t) { return t.stats; }));
    } catch (err) { console.error(err); }
    app.lastReplay = entry;
    updateReplayButtons();

    var info = { state: state, result: res, replay: entry };
    var waiters = app._doneWaiters;
    app._doneWaiters = [];
    waiters.forEach(function (fn) { fn(info); });
  }

  /* ============================ 绑定：战场 ============================ */

  function bindArena() {
    el.btnStart.addEventListener('click', function () { togglePlay(); });
    el.btnReset.addEventListener('click', function () {
      if (isLadderLocked()) return;
      resetBoard();
      toast('战场已重置（按当前阵容重新布阵）');
    });
    el.ovAgain.addEventListener('click', function () {
      if (isLadderLocked()) return;
      startFromRoster();
    });
    el.ovClose.addEventListener('click', function () { hideOverlay(); });
    el.btnQuick.addEventListener('click', function () {
      if (isLadderLocked()) return;
      el.arenaCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (app.running || app.starting) return;
      if (app.state && !app.state.finished && app.runners.some(function (r) { return !!r; })) { resumeMatch(); return; }
      startFromRoster();
    });
    el.speedSeg.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-speed]');
      if (btn) setSpeed(Number(btn.getAttribute('data-speed')) || 1);
    });

    document.addEventListener('keydown', function (e) {
      if (app.replay && app.replay.open) return;   // 回顾弹窗打开时：空格/ESC 交给回放控制器
      // 本轮天梯成绩弹窗：ESC 关闭，其它快捷键不穿透
      if (!el.ladderDoneModal.classList.contains('hidden')) {
        if (e.key === 'Escape') { e.preventDefault(); closeLadderDone(); }
        return;
      }
      // 弹窗打开时：Esc 关闭，其它快捷键让位给编辑器
      if (!el.editorModal.classList.contains('hidden')) {
        if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
        return;
      }
      if (e.code !== 'Space' && e.key !== ' ') return;
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button' || (t && t.isContentEditable)) return;
      e.preventDefault();
      togglePlay();
    });
  }

  /* ============================ 上场对战回顾（回放器） ============================ */

  function setupReplay() {
    replay = app.replay = { open: false, entry: null, dec: null, state: null, view: null, pos: 0, playing: false, speed: 1, acc: 0, resume: false };

    el.btnReplay.addEventListener('click', function () {
      if (!Replay.list.length) { toast('还没有保存的对局回顾，先打一场', 'warn'); return; }
      openReplay(Replay.list[0]);
    });
    el.ovReplay.addEventListener('click', function () {
      openReplay(app.lastReplay || Replay.list[0] || null);
    });
    el.replayClose.addEventListener('click', closeReplay);
    el.replayBackdrop.addEventListener('click', closeReplay);
    el.replayPlay.addEventListener('click', toggleReplayPlay);
    el.replayRange.addEventListener('input', function () {
      var p = Number(el.replayRange.value) || 0;
      var total = replay.dec ? replay.dec.frames / 60 : 0;
      el.replayTime.textContent = (p / 60).toFixed(1) + 's / ' + total.toFixed(1) + 's';
    });
    el.replayRange.addEventListener('change', function () {
      seekReplay(Number(el.replayRange.value) || 0);
    });
    el.replaySpeedSeg.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-rspeed]');
      if (!b) return;
      replay.speed = Number(b.getAttribute('data-rspeed')) || 1;
      Array.prototype.forEach.call(el.replaySpeedSeg.querySelectorAll('button'), function (x) {
        x.classList.toggle('active', x === b);
      });
    });
    el.replaySave.addEventListener('click', function () {
      if (!replay.entry) return;
      download('tank-arena-replay-' + replay.entry.id + '.json', Replay.exportText(replay.entry), 'application/json;charset=utf-8');
      toast('回放已导出为 JSON 文件');
    });
    el.replayHistory.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-rp]');
      if (!b) return;
      var en = Replay.get(b.getAttribute('data-rp'));
      if (en) loadReplayEntry(en);
    });
    document.addEventListener('keydown', function (e) {
      if (!replay || !replay.open) return;
      if (e.key === 'Escape') { e.preventDefault(); closeReplay(); return; }
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); toggleReplayPlay(); }
    });
  }

  function updateReplayButtons() {
    var has = !!(Replay && Replay.list && Replay.list.length);
    if (el.btnReplay) {
      el.btnReplay.disabled = !has;
      el.btnReplay.title = has
        ? '回看已保存的对战（本地最近 ' + Replay.list.length + ' 场；最新一场 ' + Replay.summary(Replay.list[0]).when + '）'
        : '还没有可回顾的对局：先打一场';
    }
    if (el.ovReplay) el.ovReplay.disabled = !app.lastReplay;
  }

  /** 用回放条目的 地图 + seed + 坦克顺序 重建初始对局（保证站位与录制时完全一致） */
  function makeReplayState() {
    var e = replay.entry;
    return Eng.createMatch({
      mapId: e.mapId, timeLimit: e.timeLimit, seed: e.seed,
      tanks: e.tanks.map(function (t, i) { return { id: 'rp' + i, name: t.name, author: t.author, color: t.color }; })
    });
  }

  function openReplay(entry) {
    if (!entry) { toast('还没有保存的对局回顾，先打一场', 'warn'); return; }
    if (app.starting) { toast('对局正在编译 AI，稍等一下', 'warn'); return; }
    if (!replay) return;
    if (replay.open) { loadReplayEntry(entry); return; }
    hideOverlay();
    replay.open = true;
    replay.resume = false;
    if (app.running) { pauseMatch(); replay.resume = true; }
    el.replayModal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    if (!replay.view) replay.view = new ArenaView(el.replayCanvas);
    loadReplayEntry(entry);
    replay.view.resize();
    redrawReplay();
  }

  function closeReplay() {
    if (!replay || !replay.open) return;
    replay.open = false;
    replay.playing = false;
    el.replayModal.classList.add('hidden');
    if (el.editorModal.classList.contains('hidden')) document.body.style.overflow = '';
    var canResume = replay.resume && app.state && !app.state.finished && !app.running && !isLadderLocked() &&
      app.runners.some(function (r) { return !!r; });
    replay.resume = false;
    if (canResume) resumeMatch();
  }

  function loadReplayEntry(entry) {
    replay.entry = entry;
    replay.dec = Replay.decode(entry);
    replay.state = makeReplayState();
    replay.pos = 0;
    replay.playing = false;
    replay.acc = 0;
    replay.view.reset();
    el.replayRange.max = String(replay.dec.frames);
    el.replayPlay.textContent = '▶ 播放';
    var s = Replay.summary(entry);
    el.replayTitle.textContent = '上场对战回顾 · ' + s.modeText;
    el.replaySub.textContent = s.when + ' · 地图「' + s.mapName + '」 · ' + s.count + ' 辆混战 · ' + s.reason + ' · 用时 ' + s.seconds.toFixed(1) + 's';
    el.replayResult.innerHTML = replayResultHtml(entry);
    renderReplayHistory();
    updateReplayClock();
    redrawReplay();
  }

  /** 跳到第 target 帧：从 0 静默重放（确定性，没有 AI 调用，很快） */
  function seekReplay(target) {
    if (!replay || !replay.open || !replay.dec) return;
    target = Math.max(0, Math.min(replay.dec.frames, Math.round(target) || 0));
    replay.state = makeReplayState();
    replay.view.reset();
    for (var k = 0; k < target; k++) {
      Eng.step(replay.state, Replay.actionAt(replay.dec, k));
      replay.state.events.length = 0;
    }
    replay.pos = target;
    replay.playing = false;
    replay.acc = 0;
    el.replayPlay.textContent = target >= replay.dec.frames ? '↻ 重播' : '▶ 播放';
    updateReplayClock();
    redrawReplay();
  }

  function toggleReplayPlay() {
    if (!replay || !replay.open || !replay.dec) return;
    if (replay.pos >= replay.dec.frames) seekReplay(0);
    replay.playing = !replay.playing;
    replay.acc = 0;
    el.replayPlay.textContent = replay.playing ? '⏸ 暂停' : '▶ 播放';
  }

  function updateReplayClock() {
    if (!replay || !replay.dec) return;
    var total = replay.dec.frames / 60;
    el.replayRange.value = String(replay.pos);
    el.replayTime.textContent = (replay.pos / 60).toFixed(1) + 's / ' + total.toFixed(1) + 's';
  }

  function redrawReplay() {
    if (replay && replay.view && replay.state) replay.view.draw(replay.state, 0);
  }

  /** 由主 rAF 循环每帧调用：播放中按速度推进回放帧并渲染 */
  function stepReplay(dt) {
    if (!replay || !replay.open || !replay.state) return;
    if (replay.playing && replay.dec) {
      replay.acc = (replay.acc || 0) + dt * replay.speed * 60;   // 待推进的帧数
      var n = Math.min(replay.dec.frames - replay.pos, Math.floor(replay.acc));
      replay.acc -= Math.floor(replay.acc);
      for (var i = 0; i < n; i++) {
        Eng.step(replay.state, Replay.actionAt(replay.dec, replay.pos));
        replay.pos++;
        if (replay.state.events.length) {
          replay.view.handleEvents(replay.state.events, replay.state);
          replay.state.events.length = 0;
        }
      }
      if (replay.pos >= replay.dec.frames) {
        replay.playing = false;
        replay.acc = 0;
        el.replayPlay.textContent = '↻ 重播';
      }
      updateReplayClock();
    }
    replay.view.draw(replay.state, dt);
  }

  function renderReplayHistory() {
    if (!Replay.list.length) { el.replayHistory.innerHTML = '<span class="muted">暂无历史回放</span>'; return; }
    var html = '';
    Replay.list.forEach(function (e) {
      var s = Replay.summary(e);
      var active = replay.entry && e.id === replay.entry.id;
      html += '<button type="button" class="rp-chip' + (active ? ' active' : '') + '" data-rp="' + esc(e.id) + '" title="' + esc(s.when + ' · ' + s.mapName + ' · ' + s.reason) + '">' +
        '<i>' + (e.mode === 'ladder' ? '天梯' : '热身') + '</i>' + esc(s.when) + ' · ' + esc(s.reason) + '</button>';
    });
    el.replayHistory.innerHTML = html;
  }

  function replayResultHtml(entry) {
    var r = entry.result;
    var order = entry.tanks.map(function (t, i) { return i; });
    order.sort(function (a, b) {
      var ha = (r && r.hp && r.hp[a] !== undefined) ? r.hp[a] : 0, hb = (r && r.hp && r.hp[b] !== undefined) ? r.hp[b] : 0;
      if (hb !== ha) return hb - ha;
      var sa = entry.stats ? entry.stats[a] : null, sb = entry.stats ? entry.stats[b] : null;
      if (sa && sb && sb.dmg !== sa.dmg) return sb.dmg - sa.dmg;
      return a - b;
    });
    var html = '<div class="rp-res">';
    order.forEach(function (idx, pos) {
      var t = entry.tanks[idx];
      var hp = (r && r.hp && r.hp[idx] !== undefined) ? r.hp[idx] : '—';
      var st = entry.stats ? entry.stats[idx] : null;
      var win = r && r.winner === idx;
      html += '<span class="rp-res-item' + (win ? ' win' : '') + '"><i style="background:' + esc(t.color || '#94a3b8') + '"></i>' +
        (pos + 1) + '. ' + esc(t.name) + ' · HP ' + hp + (st ? ' · 命中 ' + st.hits + '/' + st.shots : '') + (win ? ' · 胜' : '') + '</span>';
    });
    return html + '</div>';
  }

  /* ============================ 绑定：文档 ============================ */

  function bindDocs() {
    el.btnCopyTpl.addEventListener('click', function () {
      var text = SampleBots.template;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast('模板已复制，去发给你的 AI 吧'); })
          .catch(function () { fallbackCopy(text); });
      } else {
        fallbackCopy(text);
      }
    });
    el.btnDownloadTpl.addEventListener('click', function () {
      download('starter-ai.js', SampleBots.template, 'text/javascript;charset=utf-8');
    });
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast('模板已复制'); } catch (e) { toast('复制失败，请手动选择', 'warn'); }
    document.body.removeChild(ta);
  }

  /* ============================ 绑定：天梯 & 代码库 ============================ */

  function bindLadder() {
    el.btnLadder.addEventListener('click', function () { startLadder(); });
    el.btnLadderStop.addEventListener('click', function () { stopLadder(); });
    el.btnRefresh.addEventListener('click', function () {
      if (isLadderLocked()) return;
      Store.refresh().then(function () {
        renderLibrary();
        toast('已刷新代码库');
      }).catch(function (err) { toast('刷新失败：' + (err.message || err), 'err'); });
    });
    el.btnExport.addEventListener('click', function () {
      var data = Store.exportData();
      download('tank-arena-ladder.json', JSON.stringify(data, null, 2), 'application/json;charset=utf-8');
      toast('已导出 ' + data.bots.length + ' 个 AI 的数据');
    });
    el.fileImport.addEventListener('change', function () {
      var f = el.fileImport.files && el.fileImport.files[0];
      if (!f) return;
      readFile(f, function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { toast('不是合法的 JSON 文件', 'err'); return; }
        Store.importData(data).then(function (r) {
          renderLibrary();
          toast('导入完成：新增 ' + r.added + ' 个，更新 ' + r.updated + ' 个');
        }).catch(function (err) { toast('导入失败：' + (err.message || err), 'err'); });
      });
      el.fileImport.value = '';
    });

    el.ladderBody.addEventListener('click', function (e) {
      if (isLadderLocked()) {
        if (e.target.closest('tr.ladder-upload-row') || e.target.closest('button[data-act]')) toast('天梯赛进行中，先等它跑完', 'warn');
        return;
      }
      // 第 8 行整行都是「上传你的代码」入口
      if (e.target.closest('tr.ladder-upload-row')) { openModal(-1, { challenge: true }); return; }
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-act');
      var bot = Store.get(btn.getAttribute('data-id'));
      if (!bot) return;
      if (act === 'del') deleteBotConfirm(bot);
    });

    el.libraryGrid.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      if (isLadderLocked()) { toast('天梯赛进行中，先等它跑完', 'warn'); return; }
      var act = btn.getAttribute('data-act');
      var bot = Store.get(btn.getAttribute('data-id'));
      if (!bot) return;
      if (act === 'edit') openMyBotModal(bot);
      else if (act === 'view') openViewModal(bot);
      else if (act === 'delete') deleteBotConfirm(bot);
    });

    el.ladderDoneClose.addEventListener('click', closeLadderDone);
    el.ladderDoneOk.addEventListener('click', closeLadderDone);
    el.ladderDoneBackdrop.addEventListener('click', closeLadderDone);
  }

  /** 打开「本次上传的模型」编辑弹窗（按右侧名单里的可编辑位置打开） */
  function openMyBotModal(bot) {
    if (!bot) return;
    if (bot.builtin || !Store.isMine(bot.id)) { openViewModal(bot); return; }
    buildRoster();
    for (var i = 0; i < app.roster.length; i++) {
      if (app.roster[i].botId === bot.id && app.roster[i].editable) { openModal(i); return; }
    }
    openViewModal(bot);   // 不是本次上传的（含往期上传）一律只读查看
  }

  /** 只读查看别人的 / 内置的模型代码（不能改、不能直接上场） */
  function openViewModal(bot) {
    if (!bot) return;
    openModal(-1, { name: bot.name, author: bot.author, code: bot.code, readOnly: true });
  }

  function deleteBotConfirm(bot) {
    if (Store.mode === 'remote') { toast('云端代码库请在服务器上管理（ADMIN_TOKEN）', 'warn'); return; }
    if (bot.builtin) { toast('内置示例不可删除', 'warn'); return; }
    if (!global.confirm('确定删除「' + bot.name + '」？它的积分和战绩会一起消失，且无法恢复。')) return;
    Store.deleteBot(bot.id).then(function () {
      renderLibrary();
      toast('已删除「' + bot.name + '」');
    }).catch(function (err) { toast('删除失败：' + (err.message || err), 'err'); });
  }

  function renderLibrary() {
    refreshModalPreset();
    renderLadder();
    renderBotCards();
    renderRoster();
  }

  function renderBotCards() {
    el.libCount.textContent = Store.bots.length;
    var rankIdx = {};
    Store.sorted().forEach(function (b, i) { rankIdx[b.id] = i; });
    var sorted = Store.bots.slice().sort(function (a, b) {
      return (a.builtin ? 1 : 0) - (b.builtin ? 1 : 0) || rankIdx[a.id] - rankIdx[b.id];
    });
    var latest = latestMine();
    var html = '';
    sorted.forEach(function (b) {
      var lines = b.code.split('\n').length;
      var preview = b.code.split('\n').slice(0, 3).join('\n');
      var mine = !b.builtin && Store.isMine(b.id);
      var editable = !!latest && latest.id === b.id;   // 只有本次上传的模型可以编辑
      var total = Store.totalScore(b);
      html += '<article class="bot-card' + (b.builtin ? ' builtin' : (mine ? ' mine' : '')) + '">' +
        '<div class="bot-card-head">' +
          '<div class="bot-title"><span class="bot-name">' + esc(b.name) + '</span>' +
            (b.builtin ? '<span class="badge">内置</span>' : (mine ? '<span class="badge mine">我的</span>' : '<span class="badge">玩家</span>')) +
            (b.tag ? '<span class="badge tag">' + esc(b.tag) + '</span>' : '') +
          '</div>' +
          '<div class="bot-elo" title="天梯总分 = 单人赛得分 × 50% + 混战得分 × 50%' + (total === null ? '（尚未参加天梯赛）' : '') + '">' +
            (total === null ? '—' : total.toFixed(1)) + '<small>总分</small></div>' +
        '</div>' +
        '<div class="bot-meta"><span>作者：' + esc(b.author) + '</span><span>' + lines + ' 行</span><span>' + b.wins + ' 胜 ' + b.draws + ' 平 ' + b.losses + ' 负</span></div>' +
        '<pre class="bot-preview">' + esc(preview) + '</pre>' +
        '<div class="bot-actions">' +
          (editable
            ? '<button class="btn tiny primary-line" data-act="edit" data-id="' + esc(b.id) + '" type="button" title="只有本次上传的模型可以编辑">编辑</button>'
            : '<button class="btn tiny ghost" data-act="view" data-id="' + esc(b.id) + '" type="button" title="只读查看代码（不可修改）">查看代码</button>') +
        '</div>' +
      '</article>';
    });
    el.libraryGrid.innerHTML = html;
  }

  function fmtScore(v) { return (v === null || v === undefined) ? '—' : Number(v).toFixed(1); }

  function renderLadder() {
    var rows = Store.sorted();
    var top = rows.slice(0, 7);      // 在线版固定展示前 7 名（按总分降序）
    var html = '';
    top.forEach(function (b, i) {
      var total = Store.totalScore(b);
      var canDelete = Store.mode === 'local' && !b.builtin;
      var mine = !b.builtin && Store.isMine(b.id);
      html += '<tr class="' + (i === 0 && total !== null ? 'top1' : '') + (mine ? ' mine' : '') + '">' +
        '<td class="col-rank"><span class="rank r' + (i + 1) + '">' + (i + 1) + '</span></td>' +
        '<td><div class="t-name">' + esc(b.name) + (mine ? ' <span class="badge mine">我的</span>' : '') + '</div><div class="t-sub">' + esc(b.tag || '自定义 AI') + '</div></td>' +
        '<td class="t-author">' + esc(b.author) + '</td>' +
        '<td class="col-num t-solo">' + fmtScore(b.soloScore) + '</td>' +
        '<td class="col-num t-melee">' + fmtScore(b.meleeScore) + '</td>' +
        '<td class="col-num t-total">' + fmtScore(total) + '</td>' +
        '<td class="col-ops">' +
          (canDelete ? '<button class="btn tiny ghost" data-act="del" data-id="' + esc(b.id) + '" type="button">删除</button>' : '') +
        '</td></tr>';
    });

    // 第 8 个位置：永远留给用户上传新代码（踢馆位）
    var myRows = rows.filter(function (x) { return Store.isMine(x.id); });
    var bestMine = myRows.length ? myRows[0] : null;
    var bestRank = bestMine ? rows.indexOf(bestMine) + 1 : 0;
    var onBoard = (bestMine && bestRank <= 7) ? { b: bestMine, rank: bestRank } : null;
    var scoreNote = function (b) {
      var t = Store.totalScore(b);
      return t === null ? '尚未参赛' : '总分 ' + t.toFixed(1);
    };
    var claim;
    if (onBoard) claim = '你的「' + onBoard.b.name + '」已上榜第 ' + onBoard.rank + ' 名（' + scoreNote(onBoard.b) + '）· 可继续上传新代码把它挤下去';
    else if (bestMine) claim = '你的「' + bestMine.name + '」当前第 ' + bestRank + ' 名（' + scoreNote(bestMine) + '）· 点顶部「开始天梯赛」：历史前 4 名 + 你的模型打单人赛单循环 + 5 场混战';
    else claim = '粘贴你（或大模型）写的 think(state, memory) 代码，保存后它就是右侧第 5 名（唯一可编辑），点顶部「开始天梯赛」与前 4 名对战';
    html += '<tr class="ladder-upload-row" title="点击上传你的 AI 模型（第 8 席）">' +
      '<td class="col-rank"><span class="rank r8">8</span></td>' +
      '<td><div class="t-name">上传你的 AI 代码 <span class="badge mine">挑战位</span></div><div class="t-sub">' + esc(claim) + '</div></td>' +
      '<td class="t-author">等你来战</td>' +
      '<td class="col-num">—</td><td class="col-num">—</td><td class="col-num">—</td>' +
      '<td class="col-ops"><button class="btn tiny primary-line" data-act="upload" type="button">上传代码</button></td></tr>';

    el.ladderBody.innerHTML = html;
    var scored = rows.filter(function (b) { return Store.totalScore(b) !== null; }).length;
    el.tabsMeta.textContent = rows.length + ' 个 AI · ' + scored + ' 个已参赛 · ' + (Store.mode === 'remote' ? '云端联机' : '本地模式');
    if (isLadderLocked()) updateLadderProgress();
  }

  /* ============================ 天梯赛（历史前 4 + 本次上传的模型：单人赛单循环 10 场 + 5 场混战，各占 50%） ============================ */

  var LADDER_MELEE_ROUNDS = 5;

  function r1(v) { return Math.round(v * 10) / 10; }

  /** 本轮参赛名单 = 右侧参战名单（历史前 4 只读 + 本次上传可编辑；上传已进前 4 时第 5 位按排名补位） */
  function pickLadderField() {
    buildRoster();
    var out = [];
    app.roster.forEach(function (r) {
      var b = Store.get(r.botId);
      if (b) out.push(b);
    });
    return out;
  }

  /** 赛程：先单人赛单循环（每对 1 场），再 5 场全员混战 */
  function buildLadderSchedule(bots) {
    var games = [];
    var base = (Date.now() ^ ((Math.random() * 0xffffffff) >>> 0)) >>> 0;
    var no = 0;
    for (var i = 0; i < bots.length; i++) {
      for (var j = i + 1; j < bots.length; j++) {
        var map = Eng.MAPS[no % Eng.MAPS.length];
        games.push({ kind: 'solo', a: i, b: j, mapId: map.id, seed: (base + (no++) * 2654435761) >>> 0 });
      }
    }
    for (var r = 0; r < LADDER_MELEE_ROUNDS; r++) {
      var map2 = Eng.MAPS[no % Eng.MAPS.length];
      games.push({ kind: 'melee', a: -1, b: -1, mapId: map2.id, seed: (base + (no++) * 2654435761) >>> 0 });
    }
    return games;
  }

  /**
   * 混战名次明细：n 辆时第 1 名 n 分 … 最后 1 分；
   * 名次判定完全一致（hp / alive / kills / dmg 全同）视为并列，取所占名次的平均分。
   * 返回与 state.tanks 下标对齐的 [{ rank: 起始名次(1 起), tie, pts }]
   */
  function meleePlacements(state) {
    var order = ranking(state);
    var n = order.length;
    var out = new Array(n);
    var keyOf = function (t) { return t.hp + '|' + (t.alive ? 1 : 0) + '|' + t.stats.kills + '|' + t.stats.dmg; };
    var i = 0;
    while (i < n) {
      var k = keyOf(state.tanks[order[i]]);
      var j = i + 1;
      while (j < n && keyOf(state.tanks[order[j]]) === k) j++;
      var sum = 0;
      for (var q = i; q < j; q++) sum += n - q;
      var avg = sum / (j - i);
      for (var q2 = i; q2 < j; q2++) out[order[q2]] = { rank: i + 1, tie: (j - i) > 1, pts: avg };
      i = j;
    }
    return out;
  }

  /** 混战名次分（与 meleePlacements 的 pts 一致；保留供调试 / 测试） */
  function meleePoints(state) {
    return meleePlacements(state).map(function (p) { return p.pts; });
  }

  function updateLadderProgress(label) {
    var lad = app.ladder;
    if (!lad) return;
    if (label) lad.label = label;
    var done = lad.total ? Math.min(100, lad.done / lad.total * 100) : 0;
    el.ladderBar.style.width = done.toFixed(1) + '%';
    if (lad.done >= lad.total) {
      el.ladderText.textContent = '已完成全部 ' + lad.total + ' 场对局（单人赛 ' + lad.soloTotal + ' 场 + 混战 ' + lad.meleeTotal + ' 场）';
    } else if (lad.label) {
      el.ladderText.textContent = lad.label;
    } else {
      el.ladderText.textContent = '已完成 ' + lad.done + ' / ' + lad.total + ' 场';
    }
  }

  function stopLadder() {
    if (!app.ladder || !app.ladder.active || app.ladder.stop) return;
    app.ladder.stop = true;
    el.btnLadderStop.disabled = true;
    el.btnLadderStop.textContent = '正在停止（等本场结束）…';
  }

  /** 结算本轮 5 名的单人赛得分 / 混战得分（0–100）并写回代码库 */
  async function commitLadderScores(field, soloPts, meleePts, n) {
    var maxSolo = Math.max(1, n - 1);
    var maxMelee = Math.max(1, LADDER_MELEE_ROUNDS * n);
    var r1 = function (v) { return Math.round(v * 10) / 10; };
    var updates = field.map(function (b) {
      return { id: b.id, solo: r1(soloPts[b.id] / maxSolo * 100), melee: r1(meleePts[b.id] / maxMelee * 100) };
    });
    try {
      await Store.reportLadder(updates);
      app.ladder.result = updates;
    } catch (err) {
      pushLog('<span class="tag err">积分</span>天梯得分上报失败：' + esc((err && err.message) || err));
      toast('天梯得分上报失败：' + ((err && err.message) || err), 'err');
    }
  }

  /**
   * 组装本轮天梯赛各模型的具体成绩：单人赛胜-平-负 / 积分 / 得分、混战 5 场名次 / 名次分 / 得分、总分。
   * 行按本轮总分降序（并列看单人赛得分、混战得分、名字）。
   */
  function buildLadderSummary(field, soloStats, meleeStats, soloTotal, meleeTotal, skipped, saved) {
    var n = field.length;
    var maxSolo = Math.max(1, n - 1);
    var maxMelee = Math.max(1, meleeTotal * n);
    var rows = field.map(function (b) {
      var s = soloStats[b.id] || { w: 0, d: 0, l: 0, pts: 0 };
      var m = meleeStats[b.id] || { ranks: [], pts: 0 };
      var soloScore = r1(s.pts / maxSolo * 100);
      var meleeScore = r1(m.pts / maxMelee * 100);
      var total = Math.round(((soloScore + meleeScore) / 2) * 10) / 10;
      return {
        id: b.id, name: b.name, author: b.author || '匿名',
        soloW: s.w, soloD: s.d, soloL: s.l, soloPts: r1(s.pts), soloScore: soloScore,
        meleeRanks: m.ranks.slice(), meleePts: r1(m.pts), meleeScore: meleeScore, total: total
      };
    });
    rows.sort(function (a, b) {
      return (b.total - a.total) || (b.soloScore - a.soloScore) || (b.meleeScore - a.meleeScore) || a.name.localeCompare(b.name, 'zh');
    });
    rows.forEach(function (r, i) { r.pos = i + 1; });
    return { at: Date.now(), n: n, soloTotal: soloTotal, meleeTotal: meleeTotal, skipped: skipped || 0, saved: !!saved, rows: rows };
  }

  function ladderResultHtml(summary) {
    var maxSolo = Math.max(1, summary.n - 1);
    var maxMelee = Math.max(1, summary.meleeTotal * summary.n);
    var where = Store.mode === 'remote' ? '云端排行榜' : '排行榜';
    var html = '<div class="lr-head">' +
      '<div><h3>本轮天梯赛成绩 · ' + summary.n + ' 名模型</h3>' +
      '<p>' + summary.soloTotal + ' 场单人赛单循环 + ' + summary.meleeTotal + ' 场混战 · 单人赛得分与混战得分各占 50%（总分 = 两科平均）' +
        (summary.skipped ? ' · 跳过 ' + summary.skipped + ' 场（AI 无法编译）' : '') + '</p></div>' +
      '<span class="badge' + (summary.saved ? ' mine' : '') + '">' + (summary.saved ? '已写入' + where : '未写入排行榜') + '</span>' +
    '</div>';
    html += '<div class="table-wrap"><table class="lr-table"><thead><tr>' +
      '<th>本轮 #</th><th>模型</th><th class="col-num">单人赛<br>胜-平-负</th><th class="col-num">单人赛<br>积分 / 得分</th>' +
      '<th>混战 ' + summary.meleeTotal + ' 场名次</th><th class="col-num">混战<br>名次分 / 得分</th><th class="col-num">总分</th>' +
    '</tr></thead><tbody>';
    summary.rows.forEach(function (r) {
      html += '<tr' + (r.pos === 1 ? ' class="top1"' : '') + '>' +
        '<td><span class="rank r' + Math.min(r.pos, 8) + '">' + r.pos + '</span></td>' +
        '<td><div class="t-name">' + esc(r.name) + '</div><div class="t-sub">' + esc(r.author) + '</div></td>' +
        '<td class="col-num">' + r.soloW + ' 胜 ' + r.soloD + ' 平 ' + r.soloL + ' 负</td>' +
        '<td class="col-num"><span class="t-solo">' + r.soloScore.toFixed(1) + '</span><div class="t-sub">积分 ' + r.soloPts.toFixed(1) + ' / ' + maxSolo + '</div></td>' +
        '<td class="lr-ranks">' + (r.meleeRanks.length ? esc(r.meleeRanks.join(' · ')) : '—') + '</td>' +
        '<td class="col-num"><span class="t-melee">' + r.meleeScore.toFixed(1) + '</span><div class="t-sub">名次分 ' + r.meleePts.toFixed(1) + ' / ' + maxMelee + '</div></td>' +
        '<td class="col-num t-total">' + r.total.toFixed(1) + '</td>' +
      '</tr>';
    });
    return html + '</tbody></table></div>';
  }

  /** 天梯面板里保留的本轮成绩区（summary 为 null 时清空隐藏） */
  function showLadderResult(summary) {
    if (!summary) {
      el.ladderResult.classList.add('hidden');
      el.ladderResult.innerHTML = '';
      return;
    }
    el.ladderResult.innerHTML = ladderResultHtml(summary);
    el.ladderResult.classList.remove('hidden');
  }

  /** 天梯赛结束后的「本轮成绩」弹窗 */
  function openLadderDone(summary, secs) {
    if (!summary) return;
    el.ladderDoneBody.innerHTML = ladderResultHtml(summary);
    var d = new Date(summary.at);
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    el.ladderDoneSub.textContent = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ' · 用时 ' + secs + ' 秒 · ' + summary.n + ' 名模型按本轮总分排名';
    el.ladderDoneStatus.className = 'status ' + (summary.saved ? 'ok' : 'bad');
    el.ladderDoneStatus.textContent = summary.saved
      ? (Store.mode === 'remote' ? '✓ 成绩已写入云端排行榜，天梯榜已按总分重新排序' : '✓ 成绩已写入排行榜，天梯榜已按总分重新排序')
      : '✗ 成绩未能写入排行榜（网络或服务器异常），请检查后重新开赛';
    el.ladderDoneModal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  }

  function closeLadderDone() {
    el.ladderDoneModal.classList.add('hidden');
    if (el.editorModal.classList.contains('hidden') && el.replayModal.classList.contains('hidden')) document.body.style.overflow = '';
  }

  async function startLadder() {
    if (isLadderLocked()) return;
    if (app.starting) return;
    if (!latestMine()) {
      toast('先上传你的 AI 模型（右侧第 5 名），再开始天梯赛', 'warn');
      openModal(-1, { challenge: true });
      return;
    }
    if (app.running) pauseMatch();
    var field = pickLadderField();
    if (field.length < 2) { toast('代码库里至少需要 2 个 AI 才能开赛', 'warn'); return; }

    var games = buildLadderSchedule(field);
    var soloTotal = 0, meleeTotal = 0;
    games.forEach(function (g) { if (g.kind === 'solo') soloTotal++; else meleeTotal++; });
    app.ladder = {
      active: true, stop: false, total: games.length, done: 0, current: 0,
      games: games, pairs: games, bots: field, soloTotal: soloTotal, meleeTotal: meleeTotal,
      label: '', startedAt: Date.now(), prevSpeed: app.speed, result: null, summary: null
    };
    showLadderResult(null);
    setSpeed(8);
    setLadderUi(true);
    renderRoster();
    el.ladderProgress.classList.remove('hidden');
    updateLadderProgress('参赛 ' + field.length + ' 名：' + field.map(function (b) { return b.name; }).join(' / '));
    switchTab('ladder');
    // 不滚动页面：开赛后保持当前视口，进度条在下方天梯面板里更新

    var n = field.length;
    var soloPts = {}, meleePts = {}, soloStats = {}, meleeStats = {}, skipped = 0;
    field.forEach(function (b) {
      soloPts[b.id] = 0; meleePts[b.id] = 0;
      soloStats[b.id] = { w: 0, d: 0, l: 0, pts: 0 };
      meleeStats[b.id] = { ranks: [], pts: 0 };
    });
    var completed = false;
    try {
      for (var k = 0; k < games.length; k++) {
        if (app.ladder.stop) break;
        var g = games[k];
        app.ladder.current = k;
        var mapName = Eng.getMap(g.mapId).name;
        el.ladderBanner.classList.remove('hidden');
        var ok, info;
        if (g.kind === 'solo') {
          var A = field[g.a], B = field[g.b];
          updateLadderProgress('第 ' + (k + 1) + ' / ' + games.length + ' 场 · 单人赛 ' + (k + 1) + ' / ' + soloTotal + ' · ' + A.name + ' VS ' + B.name + ' · 地图「' + mapName + '」');
          el.ladderBanner.innerHTML = '<span class="lb-tag">单人赛 ' + (k + 1) + '/' + soloTotal + '</span>' +
            '<b>' + esc(A.name) + '</b> <em>VS</em> <b>' + esc(B.name) + '</b>' +
            '<span class="lb-map">' + esc(mapName) + '</span>';
          ok = await beginMatch({
            mode: 'ladder', mapId: g.mapId, seed: g.seed,
            tanks: [
              { name: A.name, author: A.author, code: A.code, color: COLORS[0] },
              { name: B.name, author: B.author, code: B.code, color: COLORS[1] }
            ]
          });
          if (!ok) {
            app._doneWaiters = [];
            skipped++;
            pushLog('<span class="tag err">跳过</span>「' + esc(A.name) + '」或「' + esc(B.name) + '」无法运行，本场跳过');
            await sleep(120);
            continue;
          }
          info = await new Promise(function (resolve) { app._doneWaiters.push(resolve); });
          var w = info.result.winner;
          var scoreA = w === 0 ? 1 : (w === 1 ? 0 : 0.5);
          soloPts[A.id] += scoreA;
          soloPts[B.id] += 1 - scoreA;
          soloStats[A.id].pts += scoreA;
          soloStats[B.id].pts += 1 - scoreA;
          if (scoreA === 1) { soloStats[A.id].w++; soloStats[B.id].l++; }
          else if (scoreA === 0) { soloStats[B.id].w++; soloStats[A.id].l++; }
          else { soloStats[A.id].d++; soloStats[B.id].d++; }
          try {
            await Store.reportMatch(A.id, B.id, scoreA);
          } catch (err) {
            pushLog('<span class="tag err">积分</span>ELO 上报失败：' + esc((err && err.message) || err));
          }
        } else {
          updateLadderProgress('第 ' + (k + 1) + ' / ' + games.length + ' 场 · 混战 ' + (k - soloTotal + 1) + ' / ' + meleeTotal + ' · ' + n + ' 辆同场 · 地图「' + mapName + '」');
          el.ladderBanner.innerHTML = '<span class="lb-tag">混战 ' + (k - soloTotal + 1) + '/' + meleeTotal + '</span>' +
            '<b>' + field.map(function (b) { return esc(b.name); }).join(' · ') + '</b>' +
            '<span class="lb-map">' + esc(mapName) + '</span>';
          ok = await beginMatch({
            mode: 'ladder', mapId: g.mapId, seed: g.seed,
            tanks: field.map(function (b, i) { return { name: b.name, author: b.author, code: b.code, color: rosterColor(i) }; })
          });
          if (!ok) {
            app._doneWaiters = [];
            skipped++;
            pushLog('<span class="tag err">跳过</span>混战无法运行，本场跳过');
            await sleep(120);
            continue;
          }
          info = await new Promise(function (resolve) { app._doneWaiters.push(resolve); });
          var pl = meleePlacements(info.state);
          field.forEach(function (b, i) {
            var p = pl[i] || { rank: i + 1, tie: false, pts: 0 };
            meleePts[b.id] += p.pts;
            meleeStats[b.id].pts += p.pts;
            meleeStats[b.id].ranks.push(String(p.rank) + (p.tie ? '=' : ''));
          });
        }
        app.ladder.done = k + 1;
        renderLibrary();
        await sleep(220);
      }
      completed = !app.ladder.stop && app.ladder.done >= games.length;
    } finally {
      if (completed) {
        await commitLadderScores(field, soloPts, meleePts, n);
        var saved = !!app.ladder.result;
        var summary = buildLadderSummary(field, soloStats, meleeStats, soloTotal, meleeTotal, skipped, saved);
        app.ladder.summary = summary;
        app.lastLadderSummary = summary;
      }
      finishLadder(completed);
    }
  }

  function finishLadder(completed) {
    var lad = app.ladder;
    if (!lad) return;
    lad.active = false;
    app.mode = 'casual';
    el.ladderBanner.classList.add('hidden');
    el.ladderProgress.classList.add('hidden');
    setLadderUi(false);
    renderRoster();
    setSpeed(lad.prevSpeed || 1);
    renderLibrary();
    hideOverlay();
    var secs = Math.round((Date.now() - lad.startedAt) / 1000);
    if (completed && lad.summary) {
      showLadderResult(lad.summary);
      lad.summary.rows.forEach(function (r) {
        pushLog('<span class="tag result">天梯 #' + r.pos + '</span><b>' + esc(r.name) + '</b> · 单人赛 ' + r.soloW + '胜' + r.soloD + '平' + r.soloL + '负 ' +
          r.soloScore.toFixed(1) + ' · 混战名次 ' + (r.meleeRanks.length ? r.meleeRanks.join('/') : '—') + ' ' + r.meleeScore.toFixed(1) +
          ' · 总分 <b>' + r.total.toFixed(1) + '</b>');
      });
      toast('天梯赛完成：' + lad.bots.length + ' 名模型的成绩已更新，用时 ' + secs + ' 秒');
      openLadderDone(lad.summary, secs);
    } else {
      toast('天梯赛已停止（' + lad.done + ' / ' + lad.total + ' 场），本轮成绩未计入天梯', 'warn');
    }
    if (app.state) {
      renderHud();
      setPlayButton(app.state.finished ? 'finished' : 'idle');
      if (!app.state.finished && !app.running) el.stateLabel.textContent = '准备就绪';
    }
  }

  /* ============================ 启动 ============================ */

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
