# -*- coding: utf-8 -*-
"""
TANK ARENA 在线版（GitHub Pages 静态版）端到端测试（Playwright + Chromium headless）

覆盖：
  1. 顶栏布局：开始天梯赛在页面最上方水平居中；热身测试文案；回放按钮初始禁用
  2. 内置 7 个系统 AI（预判走向 predictFoe + 弹道遮挡 shotBlocked）与引擎工具导出
  3. 天梯榜：固定 TOP 7 + 第 8 行上传新代码位（8 行，最后一行 = ladder-upload-row）
  4. 自动开打一场 → 结算 → 回看本场：回放弹窗 canvas / 播放 / 暂停 / 进度拖动 / 历史列表 / ESC 关闭
  5. 顶栏「热身测试」按钮开练；回放列表累加
  6. 天梯赛全流程（前 4 + 第 5 名：单人赛单循环 10 场 + 5 场混战，各占 50%，总分排序）
  7. 第 8 行点开「上传你的 AI 代码」弹窗：保存到代码库 → 应用上场 → 天梯榜仍 7 + 1 行（新 AI 尚未参赛）
  8. 弹窗编辑 / 语法拦截 / 增删 / 编译失败出局 / 2 辆 1v1 兼容
  9. 响应式：820 与 390 宽无横向溢出，顶栏天梯按钮在视口内

用法：
    python -m http.server 8123 --bind 127.0.0.1     # 先另开终端
    python tests/e2e.py [http://127.0.0.1:8123/index.html]
"""
import sys, os, re, time, json, traceback
from decimal import Decimal, ROUND_HALF_UP
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8123/index.html?local=1'
SHOTS = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shots')
os.makedirs(SHOTS, exist_ok=True)

results = []
failures = []


def check(name, cond, detail=''):
    cond = bool(cond)
    results.append((name, cond, detail))
    print(('  PASS ' if cond else '  FAIL ') + name + (('  -> ' + str(detail)) if detail else ''), flush=True)
    if not cond:
        failures.append(name)


def shot(page, name, full=False):
    try:
        page.screenshot(path=os.path.join(SHOTS, name), full_page=full)
    except Exception:
        pass


def gate(page):
    """关闭可能遮挡的结算面板"""
    try:
        if page.locator('#overlay').is_visible():
            page.locator('#ovClose').click()
            page.wait_for_selector('#overlay', state='hidden', timeout=3000)
    except Exception:
        pass


def main():
    t0 = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
        page = ctx.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        page.on('console', lambda m: errors.append('console.error: ' + m.text) if (m.type == 'error' and 'Failed to load resource' not in m.text) else None)

        page.goto(URL, wait_until='networkidle')
        page.wait_for_selector('#rosterList .roster-item', timeout=8000)

        # ==================== 1. 初始布局 & 顶栏入口 ====================
        print('\n[1] 顶栏布局 / 文案 / 初始状态', flush=True)
        n_roster = page.locator('#rosterList .roster-item').count()
        n_chips = page.locator('#hudRoster .hud-chip').count()
        check('默认阵容 4 辆（2–8 支持）', n_roster == 4, 'roster=%d' % n_roster)
        check('HUD 4 条血条', n_chips == 4, 'chips=%d' % n_chips)
        check('阵容计数徽标 4 / 8', page.locator('#rosterCount').inner_text().strip() == '4 / 8',
              page.locator('#rosterCount').inner_text())
        check('战场在左、阵容在右的两栏布局', page.evaluate(
            "() => { const a = document.querySelector('.arena-card').getBoundingClientRect(); const r = document.querySelector('.roster-card').getBoundingClientRect(); return r.left >= a.right - 2 && Math.abs(r.top - a.top) < 4; }"))

        tb = page.evaluate("""() => {
          const b = document.querySelector('#btnLadder');
          const c = document.querySelector('.top-center');
          const r = b.getBoundingClientRect();
          const bar = document.querySelector('.topbar').getBoundingClientRect();
          return { inCenter: !!(c && c.contains(b)), cx: r.left + r.width / 2, cy: r.top + r.height / 2,
                   top: r.top, w: r.width, h: r.height, vw: window.innerWidth, barBottom: bar.bottom,
                   text: b.textContent.trim(), disabled: b.disabled };
        }""")
        check('开始天梯赛按钮位于顶栏中间容器 .top-center', tb['inCenter'], tb)
        check('开始天梯赛位于页面最上方（顶栏内）', tb['top'] >= 0 and tb['cy'] < 90 and tb['top'] < tb['barBottom'],
              'top=%.1f cy=%.1f barBottom=%.1f' % (tb['top'], tb['cy'], tb['barBottom']))
        check('开始天梯赛水平居中（|中心 - 视口半宽| < 16px）', abs(tb['cx'] - tb['vw'] / 2.0) < 16,
              'cx=%.1f half=%.1f' % (tb['cx'], tb['vw'] / 2.0))
        check('开始天梯赛按钮文案', tb['text'] == '开始天梯赛' and not tb['disabled'], tb['text'])
        check('顶栏「快速对战」已改名「热身测试」', page.locator('#btnQuick').inner_text().strip() == '热身测试',
              page.locator('#btnQuick').inner_text())
        check('页面不再出现「快速对战」字样', page.evaluate(
            "() => document.body.textContent.indexOf('快速对战') === -1"))
        check('回放按钮初始禁用（还没有对局）', page.locator('#btnReplay').is_disabled())
        check('初始没有保存的回放', page.evaluate('() => window.TankReplay.list.length') == 0)
        shot(page, 'online_01_initial.png', full=True)

        # ==================== 2. 内置 AI 与引擎工具 ====================
        print('\n[2] 内置 7 个系统 AI / 新工具导出', flush=True)
        botinfo = page.evaluate("""() => {
          const bs = (window.SampleBots && window.SampleBots.bots) || [];
          return {
            n: bs.length,
            names: bs.map(b => b.name),
            hasPred: bs.every(b => b.code.indexOf('predictFoe') >= 0),
            hasShot: bs.every(b => b.code.indexOf('shotBlocked') >= 0),
            hasMuzzle: bs.every(b => b.code.indexOf('muzzlePos') >= 0),
            elos: bs.map(b => b.elo),
            scores: bs.map(b => [b.soloScore, b.meleeScore]),
            totals: bs.map(b => window.TankStore.totalScore(b)),
            tplShot: (window.SampleBots.template || '').indexOf('shotBlocked') >= 0
          };
        }""")
        check('内置 7 个系统 AI', botinfo['n'] == 7, botinfo['names'])
        check('7 个内置 AI 代码都含 predictFoe（预判走向）', botinfo['hasPred'])
        check('7 个内置 AI 代码都含 shotBlocked（弹道遮挡）', botinfo['hasShot'])
        check('7 个内置 AI 代码都含 muzzlePos（炮口点）', botinfo['hasMuzzle'])
        check('模板也演示 shotBlocked', botinfo['tplShot'])
        check('7 个种子带不同基准 ELO', len(set(botinfo['elos'])) == 7, botinfo['elos'])
        check('7 个种子带基准单人赛 / 混战得分（0–100）',
              all(isinstance(x[0], (int, float)) and isinstance(x[1], (int, float)) and 0 <= x[0] <= 100 and 0 <= x[1] <= 100 for x in botinfo['scores']),
              botinfo['scores'])
        check('种子总分 = (单人赛 + 混战) / 2 且各不相同',
              len(set(botinfo['totals'])) == 7 and
              all(abs(float(Decimal(str((x[0] + x[1]) / 2)).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP)) - t) < 1e-9 for x, t in zip(botinfo['scores'], botinfo['totals'])),
              botinfo['totals'])
        helpers_ok = page.evaluate("""() => {
          const h = window.TankEngine && window.TankEngine.helpers;
          if (!h) return false;
          const m = h.muzzlePos({ x: 100, y: 100, angle: 0 });
          const R = window.TankEngine.TANK.RADIUS;
          const walls = [{ x: 200, y: 60, w: 80, h: 120 }];
          return typeof h.shotBlocked === 'function' && typeof h.muzzlePos === 'function' &&
            Math.abs(m.x - (100 + R + 7)) < 1e-6 && Math.abs(m.y - 100) < 1e-6 &&
            h.shotBlocked(90, 100, 260, 100, walls) === true &&
            h.shotBlocked(90, 30, 260, 30, walls) === false &&
            h.shotBlocked(90, 100, 150, 100, walls) === false;
        }""")
        check('engine helpers 导出 muzzlePos / shotBlocked 且判定正确', helpers_ok)

        # ==================== 3. 天梯榜：TOP 7 + 第 8 位上传位 ====================
        print('\n[3] 天梯排行榜 TOP 7 + 第 8 位上传位', flush=True)
        lad = page.evaluate("""() => {
          const trs = Array.from(document.querySelectorAll('#ladderBody tr'));
          return {
            n: trs.length,
            upload: trs.filter(t => t.classList.contains('ladder-upload-row')).length,
            lastUpload: trs.length ? trs[trs.length - 1].classList.contains('ladder-upload-row') : false,
            ranks: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row) .rank')).map(e => e.textContent.trim()),
            lastRank: trs.length ? (trs[trs.length - 1].querySelector('.rank') || {}).textContent : '',
            lastText: trs.length ? trs[trs.length - 1].textContent : '',
            btnText: trs.length ? (trs[trs.length - 1].querySelector('button[data-act="upload"]') || {}).textContent : '',
            headers: Array.from(document.querySelectorAll('.ladder-table thead th')).map(e => e.textContent.trim()),
            cols: trs.length ? trs[0].querySelectorAll('td').length : 0,
            scores: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row)')).map(tr =>
              Array.from(tr.querySelectorAll('td')).slice(3, 6).map(td => td.textContent.trim()))
          };
        }""")
        check('天梯榜固定 8 行（7 名 + 1 上传位）', lad['n'] == 8, 'rows=%d' % lad['n'])
        check('仅 1 行上传位且在最后一行', lad['upload'] == 1 and lad['lastUpload'])
        check('前 7 行名次为 1..7', lad['ranks'] == [str(i) for i in range(1, 8)], lad['ranks'])
        check('表头含「单人赛得分 / 混战得分 / 总分」三列',
              lad['headers'] == ['#', 'AI 名称', '作者 / 模型', '单人赛得分', '混战得分', '总分', '操作'] and lad['cols'] == 7, lad['headers'])
        check('前 7 行三列分数齐全（形如 79.2）',
              all(all(re.match(r'^\d+\.\d$', c) for c in row) for row in lad['scores']), lad['scores'][:3])
        check('初始榜按总分降序',
              all(float(lad['scores'][i][2]) >= float(lad['scores'][i + 1][2]) for i in range(6)), [r[2] for r in lad['scores']])
        check('初始榜总分 = 两科均值',
              all(abs(float(Decimal(str((float(r[0]) + float(r[1])) / 2)).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP)) - float(r[2])) < 1e-9 for r in lad['scores']),
              lad['scores'][:3])
        check('第 8 行名次 8、文案「上传你的 AI 代码」', lad['lastRank'].strip() == '8' and '上传你的 AI 代码' in lad['lastText'],
              lad['lastRank'] + ' | ' + lad['lastText'][:40])
        check('第 8 行按钮「上传代码」', (lad['btnText'] or '').strip() == '上传代码', lad['btnText'])
        page.locator('.tab[data-tab="ladder"]').click()
        page.wait_for_timeout(100)
        shot(page, 'online_02_ladder_top7.png', full=True)

        # ==================== 4. 自动开打 → 结算 → 对战回顾 ====================
        print('\n[4] 自动开打 → 结算 → 回看本场', flush=True)
        page.wait_for_function('() => window.__arena && window.__arena.running === true', timeout=8000)
        check('进页面自动开打', page.evaluate('() => window.__arena.state.tanks.length') == 4)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.wait_for_selector('#overlay:not(.hidden)', timeout=20000)
        rows = page.locator('#ovStats .ov-rank-row').count()
        check('混战结算面板列出全部 4 辆名次', rows == 4, 'rows=%d' % rows)
        title = page.locator('#ovTitle').inner_text()
        check('结算标题有胜者/平局', len(title) > 0, title)
        check('name 列/HP/命中列渲染', page.locator('#ovStats .ov-rank-row .num').count() >= 4 * 5)
        check('结算面板「回看本场」可用', not page.locator('#ovReplay').is_disabled())
        check('控制栏「上场回顾」按钮解禁', not page.locator('#btnReplay').is_disabled())
        rp0 = page.evaluate('() => window.TankReplay.list.map(e => ({ mode: e.mode, frames: e.frames, n: e.tanks.length, map: e.mapName }))')
        check('自动保存 1 条热身回顾', len(rp0) == 1 and rp0[0]['mode'] == 'warmup' and rp0[0]['frames'] > 10 and rp0[0]['n'] == 4, rp0)
        check('回放写入 localStorage', page.evaluate(
            "() => { try { return JSON.parse(localStorage.getItem('tank_arena_replays_v1') || '[]').length; } catch (e) { return -1; } }") == 1)
        shot(page, 'online_03_result.png')

        page.locator('#ovReplay').click()
        page.wait_for_selector('#replayModal:not(.hidden)', timeout=5000)
        rt = page.locator('#replayTitle').inner_text()
        rs = page.locator('#replaySub').inner_text()
        check('回看本场打开回放弹窗', page.locator('#replayModal').is_visible())
        check('回放标题 = 上场对战回顾 · 热身测试', '上场对战回顾' in rt and '热身测试' in rt, rt)
        check('回放副标题含地图/辆数/用时', ('4 辆混战' in rs) and ('用时' in rs), rs)
        cbox = page.locator('#replayCanvas').bounding_box()
        check('回放 canvas 有尺寸', bool(cbox) and cbox['width'] >= 240 and cbox['height'] >= 120,
              None if not cbox else '%.0fx%.0f' % (cbox['width'], cbox['height']))
        check('回放结果条列出 4 辆', page.locator('#replayResult .rp-res-item').count() == 4)
        check('回放历史有 1 条且高亮当前', page.locator('#replayHistory .rp-chip').count() == 1 and
              page.locator('#replayHistory .rp-chip.active').count() == 1)
        tinfo = page.evaluate("""() => {
          const r = window.__arena.replay;
          const c = document.querySelector('#replayCanvas');
          return { frames: r.dec.frames, pos: r.pos, empty: c.toDataURL('image/png').length };
        }""")
        check('回放已解码帧数 > 0', tinfo['frames'] > 10, tinfo['frames'])
        check('回放 canvas 已绘制（非空白）', tinfo['empty'] > 4000, tinfo['empty'])
        check('时间显示格式 x.xs / y.ys', bool(re.match(r'^\d+\.\d+s / \d+\.\ds$', page.locator('#replayTime').inner_text())),
              page.locator('#replayTime').inner_text())

        # 播放 → 进度推进
        page.locator('#replayPlay').click()
        page.wait_for_timeout(650)
        p1 = page.evaluate('() => ({ pos: window.__arena.replay.pos, playing: window.__arena.replay.playing, btn: document.querySelector("#replayPlay").textContent })')
        check('点播放后回放推进（pos > 0）', p1['pos'] > 0 and p1['btn'].find('暂停') >= 0, p1)
        # 暂停 → 进度停住
        page.locator('#replayPlay').click()
        page.wait_for_timeout(120)
        p2 = page.evaluate('() => ({ pos: window.__arena.replay.pos, playing: window.__arena.replay.playing, btn: document.querySelector("#replayPlay").textContent })')
        page.wait_for_timeout(300)
        p3 = page.evaluate('() => window.__arena.replay.pos')
        check('再点暂停后进度停住', (not p2['playing']) and p3 == p2['pos'] and p2['pos'] > 0, '%s -> %s' % (p2, p3))
        # 拖到中间截图（画面有战场）
        page.evaluate("""() => {
          const r = document.querySelector('#replayRange');
          r.value = String(Math.floor(Number(r.max) * 0.5));
          r.dispatchEvent(new Event('input', { bubbles: true }));
          r.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_timeout(180)
        mid = page.evaluate("""() => {
          const r = window.__arena.replay;
          const c = document.querySelector('#replayCanvas');
          return { pos: r.pos, frames: r.dec.frames, empty: c.toDataURL('image/png').length, time: document.querySelector('#replayTime').textContent };
        }""")
        check('拖动进度条可 seek 到中间帧', abs(mid['pos'] - mid['frames'] // 2) <= 1 and mid['empty'] > 4000, mid)
        shot(page, 'online_04_replay_mid.png')
        # 拖到末尾
        page.evaluate("""() => {
          const r = document.querySelector('#replayRange');
          r.value = r.max;
          r.dispatchEvent(new Event('change', { bubbles: true }));
        }""")
        page.wait_for_timeout(120)
        end = page.evaluate('() => ({ pos: window.__arena.replay.pos, frames: window.__arena.replay.dec.frames, btn: document.querySelector("#replayPlay").textContent })')
        check('拖到末尾 = 最后一帧、按钮变重播', end['pos'] == end['frames'] and '重播' in end['btn'], end)
        page.wait_for_timeout(60)
        shot(page, 'online_05_replay_end.png')
        # 拖动倍速按钮
        page.locator('#replaySpeedSeg button[data-rspeed="2"]').click()
        check('回放倍速可切 2x', page.evaluate('() => window.__arena.replay.speed') == 2)
        # 点历史 chip 重新载入
        page.locator('#replayHistory .rp-chip').first.click()
        page.wait_for_timeout(120)
        check('点历史 chip 重新载入（pos 归零、暂停）', page.evaluate('() => window.__arena.replay.pos') == 0 and
              page.evaluate('() => window.__arena.replay.playing') is False)
        # ESC 关闭回放
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)
        check('ESC 关闭回放弹窗', page.locator('#replayModal').is_hidden() and page.evaluate('() => window.__arena.replay.open') is False)
        check('关闭后 body 滚动恢复', page.evaluate("() => document.body.style.overflow === ''"))
        gate(page)

        # ==================== 5. 顶栏「热身测试」按钮 ====================
        print('\n[5] 顶栏「热身测试」', flush=True)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"1\"]').click()")
        page.locator('#btnQuick').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        check('点「热身测试」立即开打', page.evaluate('() => window.__arena.running') is True)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.wait_for_selector('#overlay:not(.hidden)', timeout=25000)
        check('热身测试结束后回放累计 2 条', page.evaluate('() => window.TankReplay.list.length') == 2 and
              page.evaluate('() => window.TankReplay.list[0].mode') == 'warmup')
        gate(page)

        # 暂停 / 继续
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"1\"]').click()")
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        page.locator('#btnStart').click()
        page.wait_for_timeout(150)
        check('点击可暂停', page.evaluate('() => window.__arena.running') is False)
        check('按钮变为继续对战', '继续' in page.locator('#btnStartText').inner_text())
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=4000)
        check('继续对战恢复运行', True)
        page.locator('#btnStart').click()   # 再暂停，后面开天梯会自行接管

        # ==================== 6. 天梯赛全流程（前 4 + 第 5 名：单人赛 10 场 + 混战 5 场） ====================
        print('\n[6] 天梯赛（5 名：单人赛单循环 10 场 + 5 场混战，8x 速）', flush=True)
        n_bots = page.evaluate('() => window.TankStore.bots.length')
        check('天梯开赛前代码库 = 7 个种子', n_bots == 7, 'n=%d' % n_bots)
        base_games = page.evaluate('() => window.TankStore.bots.reduce((s, b) => s + b.wins + b.losses + b.draws, 0)')
        base_elo = page.evaluate('() => { const m = {}; window.TankStore.bots.forEach(b => { m[b.id] = b.elo; }); return m; }')
        base_top4 = page.evaluate('() => window.TankStore.sorted().slice(0, 4).map(b => b.name)')
        base_rush = page.evaluate("() => { const b = window.TankStore.bots.find(x => x.id === 'sample-rush'); return { solo: b.soloScore, melee: b.meleeScore }; }")
        page.locator('.tab[data-tab="ladder"]').click()
        page.wait_for_timeout(120)
        t_lad = time.time()
        page.locator('.top-center #btnLadder').click()
        page.wait_for_function('() => window.__arena.ladder && window.__arena.ladder.active === true', timeout=5000)
        page.wait_for_timeout(150)
        lad_info = page.evaluate("""() => { const l = window.__arena.ladder; return {
            names: l.bots.map(b => b.name), n: l.bots.length, total: l.total,
            solo: l.games.filter(g => g.kind === 'solo').length,
            melee: l.games.filter(g => g.kind === 'melee').length,
            banner: document.querySelector('#ladderBanner').innerText,
            text: document.querySelector('#ladderText').innerText
        }; }""")
        check('天梯赛参赛 5 名 = 当前前 4 名 + 第 5 名（无自建 AI 时按排名补足）',
              lad_info['n'] == 5 and lad_info['names'][:4] == base_top4 and lad_info['names'][4] == '幽灵·绕后', lad_info['names'])
        check('赛程 = 单人赛单循环 10 场 + 混战 5 场（共 15 场）',
              lad_info['solo'] == 10 and lad_info['melee'] == 5 and lad_info['total'] == 15, lad_info)
        check('天梯赛开始后阵容操作被锁定',
              page.locator('#btnAddTank').is_disabled() and
              page.locator('#rosterList .roster-item button[data-act="edit"]').first.is_disabled())
        check('停止按钮可见', page.locator('#btnLadderStop').is_visible())
        check('首场横幅显示单人赛 VS', '单人赛 1/10' in lad_info['banner'] and 'VS' in lad_info['banner'],
              lad_info['banner'].replace('\n', ' ')[:60])
        check('进度条可见', page.locator('#ladderProgress').is_visible())
        shot(page, 'online_06_ladder_running.png', full=True)
        page.wait_for_function('() => window.__arena.ladder && window.__arena.ladder.active === false', timeout=240000)
        lad_secs = time.time() - t_lad
        print('  天梯赛 15 场耗时 %.1fs' % lad_secs, flush=True)
        played = page.evaluate('() => window.TankStore.bots.filter(b => b.wins + b.losses + b.draws > 0).length')
        games = page.evaluate('() => window.TankStore.bots.reduce((s, b) => s + b.wins + b.losses + b.draws, 0)')
        check('天梯赛全部 7 个 AI 都有战绩（5 名参赛 + 2 名种子基准）', played == 7, 'played=%d' % played)
        # 种子自带基准战绩（168 场基准赛的累计），所以看本次新增场次：单人赛单循环 10 场 = 2 × C(5,2) 条胜负记录
        check('本次新增单人赛场次 = 2 × C(5,2) = 20（单循环 10 场）', games - base_games == 20,
              'delta=%d (base=%d, now=%d)' % (games - base_games, base_games, games))
        check('结束后阵容解锁', not page.locator('#btnAddTank').is_disabled())
        changed_elo = page.evaluate("""(base) => window.TankStore.bots.filter(b => base[b.id] !== undefined && Math.abs(b.elo - base[b.id]) > 0.05).map(b => b.name)""", base_elo)
        check('单人赛同时结算了 ELO（5 名参赛者都有变化）', len(changed_elo) == 5, changed_elo)
        sm = page.evaluate("""() => {
          const sorted = window.TankStore.sorted();
          const s = sorted.slice(0, 7).map(b => ({ name: b.name, solo: b.soloScore, melee: b.meleeScore, total: window.TankStore.totalScore(b) }));
          const trs = Array.from(document.querySelectorAll('#ladderBody tr'));
          return { s, rows: trs.length, upload: trs.filter(t => t.classList.contains('ladder-upload-row')).length,
                   lastUpload: trs[trs.length - 1].classList.contains('ladder-upload-row'),
                   ranks: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row) .rank')).map(e => e.textContent.trim()),
                   cells: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row)')).map(tr => Array.from(tr.querySelectorAll('td')).slice(3, 6).map(td => td.textContent.trim())),
                   banner: document.querySelector('#ladderBanner').classList.contains('hidden') };
        }""")
        print('  天梯前 7：' + ' | '.join('%s 单人%.1f 混战%.1f 总%.1f' % (x['name'], x['solo'], x['melee'], x['total']) for x in sm['s']), flush=True)
        check('天梯榜赛后仍为 7 名 + 第 8 行上传位', sm['rows'] == 8 and sm['upload'] == 1 and sm['lastUpload'] and sm['ranks'] == [str(i) for i in range(1, 8)], sm['rows'])
        check('天梯榜按总分降序排列', all(sm['s'][i]['total'] >= sm['s'][i + 1]['total'] for i in range(6)), [x['total'] for x in sm['s']])
        check('榜单三列（单人赛/混战/总分）与数据逐项一致',
              all(abs(float(sm['cells'][i][0]) - sm['s'][i]['solo']) < 1e-9 and
                  abs(float(sm['cells'][i][1]) - sm['s'][i]['melee']) < 1e-9 and
                  abs(float(sm['cells'][i][2]) - sm['s'][i]['total']) < 1e-9 for i in range(7)), sm['cells'][:3])
        # 参赛 5 名的得分只能取规则允许的离散值：单人赛 12.5 步进（4 场，胜 1 / 平 0.5）；混战 2 步进（5 场，每场 5/4/3/2/1，并列取平均）
        sv = page.evaluate("""() => { const ids = window.__arena.ladder.bots.map(b => b.id);
            return window.TankStore.bots.filter(b => ids.indexOf(b.id) >= 0).map(b => ({ name: b.name, solo: b.soloScore, melee: b.meleeScore, total: window.TankStore.totalScore(b) })); }""")
        total_ok = True
        for x in sv:
            want = float(Decimal(str((x['solo'] + x['melee']) / 2)).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP))
            total_ok = total_ok and abs(want - x['total']) < 1e-9
        check('参赛 5 名得分取值合法（单人赛 12.5 步进、混战 2 步进、总分 = 两科均值）',
              len(sv) == 5 and all(abs(x['solo'] * 8 - round(x['solo'] * 8)) < 1e-6 and
                                   abs(x['melee'] / 2 - round(x['melee'] / 2)) < 1e-6 for x in sv) and total_ok, sv)
        check('未参赛的种子（莽夫·冲锋）基准得分保持不变',
              page.evaluate("() => { const b = window.TankStore.bots.find(x => x.id === 'sample-rush'); return { solo: b.soloScore, melee: b.meleeScore }; }") == base_rush, base_rush)
        rp_lad = page.evaluate("""() => {
          const L = window.TankReplay.list;
          return { n: L.length, modes: L.map(e => e.mode), n0: L[0] ? L[0].tanks.length : 0, max: window.TankReplay.MAX_ITEMS };
        }""")
        check('回放列表上限 6 条、最新为天梯赛混战（5 辆）', rp_lad['n'] == 6 and rp_lad['modes'][0] == 'ladder' and rp_lad['n0'] == 5, rp_lad)
        check('天梯完赛后进度条满格', page.locator('#ladderBar').evaluate("e => parseFloat(e.style.width)") >= 99.9)
        gate(page)
        shot(page, 'online_07_ladder_done.png', full=True)

        # 回放最近一场（天梯赛混战）—— 走控制栏按钮
        page.locator('#btnReplay').click()
        page.wait_for_selector('#replayModal:not(.hidden)', timeout=5000)
        rt2 = page.locator('#replayTitle').inner_text()
        rs2 = page.locator('#replaySub').inner_text()
        check('控制栏「上场回顾」打开最近一场（天梯赛混战）', '天梯赛' in rt2 and '5 辆混战' in rs2, rt2 + ' | ' + rs2)
        check('回放历史 chip 6 条（天梯/热身混排）', page.locator('#replayHistory .rp-chip').count() == 6)
        check('天梯回放结果条 5 辆', page.locator('#replayResult .rp-res-item').count() == 5)
        # 历史 chip 切到最旧一条（15 场天梯后 6 条已全被天梯赛占满，最旧一条也是天梯赛）
        old_id = page.evaluate('() => { const L = window.TankReplay.list; return L[L.length - 1].id; }')
        page.locator('#replayHistory .rp-chip').last.click()
        page.wait_for_timeout(150)
        sw = page.evaluate('() => ({ id: window.__arena.replay.entry.id, pos: window.__arena.replay.pos })')
        check('点最旧 chip 切换到最旧一场并存档高亮', sw['id'] == old_id and sw['pos'] == 0 and
              'active' in (page.locator('#replayHistory .rp-chip').last.get_attribute('class') or ''), sw)
        page.locator('#replayClose').click()
        page.wait_for_timeout(120)
        check('点 ✕ 关闭回放', page.locator('#replayModal').is_hidden())

        # ==================== 7. 第 8 行：上传新代码挑战位 ====================
        print('\n[7] 第 8 行上传新代码', flush=True)
        page.locator('.tab[data-tab="ladder"]').click()
        page.wait_for_timeout(100)
        page.locator('#ladderBody .ladder-upload-row').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        mtitle = page.locator('#modalTitle').inner_text()
        msub = page.locator('#modalSub').inner_text()
        check('点第 8 行弹出「上传你的 AI 代码」', mtitle.strip() == '上传你的 AI 代码', mtitle)
        check('上传弹窗提示保存后点顶部开始天梯赛', ('开始天梯赛' in msub) and ('保存到代码库' in msub), msub)
        shot(page, 'online_08_upload_modal.png')
        page.locator('#modalName').fill('E2E-挑战者')
        page.locator('#modalAuthor').fill('tester')
        page.locator('#modalCode').fill(
            'function think(state, memory) {\n'
            '  const me = state.me, foe = state.enemy;\n'
            '  if (!foe || !foe.alive) return { move: 0, turn: 0, fire: false };\n'
            '  const d = angleTo(me, foe) - me.angle;\n'
            '  return { move: 1, turn: clamp(d, -1, 1), fire: Math.abs(wrapAngle(d)) < 0.12 };\n'
            '}\n')
        page.locator('#modalSave').click()
        page.wait_for_function("() => document.querySelector('#modalStatus').textContent.indexOf('已保存') >= 0", timeout=5000)
        check('保存到代码库成功', '已保存' in page.locator('#modalStatus').inner_text(), page.locator('#modalStatus').inner_text())
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden', timeout=4000)
        check('保存后应用上场：阵容 +1', page.locator('#rosterList .roster-item').count() == 5)
        check('代码库增至 8 个 AI', page.evaluate('() => window.TankStore.bots.length') == 8)
        check('新 AI 带非内置标记', page.evaluate("() => { const b = window.TankStore.bots.find(x => x.name === 'E2E-挑战者'); return !!b && b.builtin === false; }"))
        lad2 = page.evaluate("""() => {
          const trs = Array.from(document.querySelectorAll('#ladderBody tr'));
          const sorted = window.TankStore.sorted();
          const inTop = sorted.slice(0, 7).some(b => b.name === 'E2E-挑战者');
          return { rows: trs.length, upload: trs.filter(t => t.classList.contains('ladder-upload-row')).length,
                   lastUpload: trs[trs.length - 1].classList.contains('ladder-upload-row'),
                   mine: trs.filter(t => t.classList.contains('mine')).length, inTop,
                   ranks: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row) .rank')).map(e => e.textContent.trim()) };
        }""")
        check('上传后榜单仍只有 7 个排名 + 第 8 上传位', lad2['rows'] == 8 and lad2['upload'] == 1 and lad2['lastUpload'] and lad2['ranks'] == [str(i) for i in range(1, 8)], lad2)
        check('「我的」高亮与是否进前 7 一致', lad2['mine'] == (1 if lad2['inTop'] else 0), lad2)
        claim2 = page.locator('#ladderBody tr.ladder-upload-row .t-sub').inner_text()
        check('第 8 行提示新 AI 当前第 8 名（尚未参赛）且未写入任何分数',
              'E2E-挑战者' in claim2 and '第 8 名' in claim2 and '尚未参赛' in claim2, claim2)
        check('新保存的 AI 天梯得分字段为空（soloScore/meleeScore = null）',
              page.evaluate("() => { const b = window.TankStore.bots.find(x => x.name === 'E2E-挑战者'); return b.soloScore === null && b.meleeScore === null && window.TankStore.totalScore(b) === null; }"))
        page.locator('.tab[data-tab="library"]').click()
        page.wait_for_timeout(100)
        names = page.locator('#libraryGrid .bot-name').all_inner_texts()
        check('代码库面板出现新 AI', 'E2E-挑战者' in names, 'cards=%d' % len(names))
        page.locator('.tab[data-tab="ladder"]').click()

        # ==================== 8. 弹窗编辑 / 语法拦截 / 增删 / 编译失败 ====================
        print('\n[8] 弹窗编辑、增删、编译失败', flush=True)
        page.locator('#rosterList .roster-item').nth(0).locator('button[data-act="edit"]').click()
        page.wait_for_selector('#editorModal:not(.hidden)')
        check('弹窗打开且载入代码', len(page.locator('#modalCode').input_value()) > 50)
        check('弹窗标题为编辑坦克', '编辑坦克' in page.locator('#modalTitle').inner_text())
        check('弹窗语法状态通过', '语法通过' in page.locator('#modalStatus').inner_text(), page.locator('#modalStatus').inner_text())
        page.locator('#modalName').fill('测试木桩')
        page.locator('#modalCode').fill('function think(state, memory) { return { move: 0, turn: 0, fire: false }; }')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden')
        check('弹窗应用后阵容名更新', page.locator('#rosterList .roster-item .roster-name').nth(0).inner_text() == '测试木桩')
        check('重置后 HUD 同步新名字', page.locator('#hudRoster .hud-chip .hud-name').nth(0).inner_text() == '测试木桩')

        # 语法错误拦截 + ESC 关闭
        page.locator('#rosterList .roster-item').nth(1).locator('button[data-act="edit"]').click()
        page.wait_for_selector('#editorModal:not(.hidden)')
        page.locator('#modalCode').fill('function think(state, memory) { return {')
        page.locator('#modalApply').click()
        page.wait_for_timeout(180)
        check('语法错误被拦截、弹窗保持打开',
              page.locator('#editorModal').is_visible() and 'bad' in (page.locator('#modalStatus').get_attribute('class') or ''),
              page.locator('#modalStatus').inner_text())
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)
        check('ESC 关闭编辑弹窗', page.locator('#editorModal').is_hidden())

        # 弹窗新增 + 预设载入
        page.locator('#btnAddTank').click()
        page.wait_for_selector('#editorModal:not(.hidden)')
        check('新增弹窗标题为添加坦克', '添加坦克' in page.locator('#modalTitle').inner_text())
        page.locator('#modalName').fill('旋转炮台')
        page.locator('#modalCode').fill('function think(state, memory) { return { move: 0, turn: 0.5, fire: true }; }')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden')
        check('新增后阵容 6 辆', page.locator('#rosterList .roster-item').count() == 6)
        check('新增后 HUD 6 条', page.locator('#hudRoster .hud-chip').count() == 6)
        page.wait_for_function("() => window.TankStore.bots.length === 9", timeout=4000)
        added = page.evaluate("""() => {
          const sorted = window.TankStore.sorted();
          const b = sorted.find(x => x.name === '旋转炮台');
          return {
            n: window.TankStore.bots.length, found: !!b,
            rank: b ? sorted.indexOf(b) + 1 : -1, mine: b ? window.TankStore.isMine(b.id) : false,
            solo: b ? b.soloScore : 'x', melee: b ? b.meleeScore : 'x',
            total: b ? window.TankStore.totalScore(b) : 'x', builtin: b ? b.builtin : null,
            ladderMine: document.querySelectorAll('#ladderBody tr.mine').length,
            claim: (document.querySelector('#ladderBody tr.ladder-upload-row .t-sub') || {}).textContent || '',
            tab: document.querySelector('.tab.active').dataset.tab
          };
        }""")
        check('新添加的坦克默认入库：非内置、暂无天梯成绩、排第 8 席',
              added['n'] == 9 and added['found'] and added['mine'] and added['builtin'] is False and
              added['solo'] is None and added['melee'] is None and added['total'] is None and added['rank'] >= 8, added)
        check('天梯第 8 行提示你的 AI 第 8 名（尚未参赛）、面板默认停在天梯排行',
              '旋转炮台' in added['claim'] and '第 8 名' in added['claim'] and '尚未参赛' in added['claim'] and
              added['tab'] == 'ladder', added)
        page.locator('#btnAddTank').click()
        page.wait_for_selector('#editorModal:not(.hidden)')
        page.select_option('#modalPreset', 'sample-ghost')
        check('弹窗可载入内置示例代码', 'think' in page.locator('#modalCode').input_value())
        check('载入示例后名字联动', page.locator('#modalName').input_value() == '幽灵·绕后',
              page.locator('#modalName').input_value())
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden')
        check('再新增后阵容 7 辆', page.locator('#rosterList .roster-item').count() == 7)
        page.wait_for_timeout(200)
        check('应用内置示例（同名同代码）不重复入库', page.evaluate('() => window.TankStore.bots.length') == 9,
              page.evaluate('() => window.TankStore.bots.length'))

        # 开始天梯赛：参赛 = 当前前 4 名 + 新建的坦克（旋转炮台）；页面保持原视口不跳到底部
        page.evaluate("() => window.scrollTo(0, 0)")
        page.wait_for_timeout(150)
        y_before = page.evaluate("() => ({ y: window.scrollY, ih: window.innerHeight, sh: document.documentElement.scrollHeight })")
        page.locator('.top-center #btnLadder').click()
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === true", timeout=5000)
        page.wait_for_timeout(500)
        lad_n = page.evaluate("""() => ({
          y: window.scrollY, tab: document.querySelector('.tab.active').dataset.tab,
          names: window.__arena.ladder.bots.map(b => b.name), n: window.__arena.ladder.bots.length,
          total: window.__arena.ladder.total,
          solo: window.__arena.ladder.games.filter(g => g.kind === 'solo').length,
          melee: window.__arena.ladder.games.filter(g => g.kind === 'melee').length,
          top4: window.TankStore.sorted().slice(0, 4).map(b => b.name)
        })""")
        check('开天梯赛后页面保持原位（不滚到底部）', lad_n['y'] == y_before['y'] and lad_n['y'] == 0, '%s -> %s' % (y_before, lad_n['y']))
        check('天梯赛自动加入前 4 名 + 你新建的坦克（5 名：单人赛 10 场 + 混战 5 场）',
              lad_n['n'] == 5 and lad_n['total'] == 15 and lad_n['solo'] == 10 and lad_n['melee'] == 5 and
              lad_n['names'][:4] == lad_n['top4'] and lad_n['names'][4] == '旋转炮台', lad_n)
        page.locator('#btnLadderStop').click()
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === false", timeout=90000)
        page.wait_for_timeout(300)
        check('中途停止：本轮成绩不写入天梯（旋转炮台仍为未赛）',
              page.evaluate("() => { const b = window.TankStore.bots.find(x => x.name === '旋转炮台'); return b.soloScore === null && b.meleeScore === null; }"))

        # 从代码库快速添加 + 移除
        lib_opts = page.locator('#addFromLib option').count()
        check('侧栏代码库下拉有可选项（≥8）', lib_opts >= 8, 'opts=%d' % lib_opts)
        page.select_option('#addFromLib', 'sample-juke')
        page.wait_for_timeout(150)
        check('代码库快速添加后 8 辆', page.locator('#rosterList .roster-item').count() == 8)
        check('满 8 辆后添加按钮禁用', page.locator('#btnAddTank').is_disabled())
        page.locator('#rosterList .roster-item').nth(7).locator('button[data-act="remove"]').click()
        page.wait_for_timeout(120)
        check('移除后回到 7 辆、添加按钮恢复', page.locator('#rosterList .roster-item').count() == 7 and not page.locator('#btnAddTank').is_disabled())

        # 无 think 的代码：语法通过但编译失败出局
        page.locator('#btnAddTank').click()
        page.wait_for_selector('#editorModal:not(.hidden)')
        page.locator('#modalName').fill('坏代码')
        page.locator('#modalCode').fill('const x = 1 + 1;')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden')
        check('无 think 代码可通过语法、加入阵容（8 辆）', page.locator('#rosterList .roster-item').count() == 8)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"1\"]').click()")
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        page.wait_for_timeout(200)
        log_txt = page.locator('#log').inner_text()
        check('编译失败写入战报', '编译失败' in log_txt, log_txt[-120:])
        check('坏代码坦克被淘汰出局', page.evaluate('() => window.__arena.state.tanks[7].alive') is False)
        check('其它 7 辆继续混战', page.evaluate('() => window.__arena.state.tanks.slice(0, 7).every(t => t.alive)'))
        check('HUD 坏坦克 chip 标灰', page.locator('#hudRoster .hud-chip.dead').count() == 1)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.wait_for_selector('#overlay:not(.hidden)', timeout=30000)
        dead_badge = page.locator('#ovStats .ov-rank-row em').count()
        check('结算里崩溃/阵亡标记 ≥ 1', dead_badge >= 1, 'badges=%d' % dead_badge)
        rows8 = page.locator('#ovStats .ov-rank-row').count()
        check('8 辆结算面板 8 行', rows8 == 8, 'rows=%d' % rows8)
        shot(page, 'online_09_result8.png')
        gate(page)

        # ==================== 9. 减到 2 辆：旧式 1v1 兼容 ====================
        print('\n[9] 2 辆 1v1 兼容', flush=True)
        while page.locator('#rosterList .roster-item').count() > 2:
            page.locator('#rosterList .roster-item button[data-act="remove"]').last.click()
            page.wait_for_timeout(40)
        check('可减到 2 辆', page.locator('#rosterList .roster-item').count() == 2)
        check('2 辆时移除按钮禁用', page.locator('#rosterList .roster-item button[data-act="remove"]').first.is_disabled())
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        check('2 辆 1v1：沿用青/红配色', page.evaluate('() => window.__arena.state.tanks.map(t => t.color).join(",")') == '#22d3ee,#fb7185')
        page.wait_for_selector('#overlay:not(.hidden)', timeout=25000)
        check('2 辆结算面板 2 行', page.locator('#ovStats .ov-rank-row').count() == 2)
        gate(page)
        rp2 = page.evaluate('() => ({ n: window.TankReplay.list.length, tanks: window.TankReplay.list[0].tanks.length, mode: window.TankReplay.list[0].mode })')
        check('2 辆对局也保存回放', rp2['tanks'] == 2 and rp2['mode'] == 'warmup', rp2)

        # ==================== 10. 响应式 ====================
        print('\n[10] 响应式布局', flush=True)
        for w, h, tag in [(820, 1000, '820'), (390, 844, '390')]:
            page.set_viewport_size({'width': w, 'height': h})
            page.wait_for_timeout(350)
            sw = page.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
            check('%d 宽无横向溢出' % w, sw <= 1, 'overflow=%d' % sw)
            b = page.evaluate("""() => {
              const r = document.querySelector('#btnLadder').getBoundingClientRect();
              const q = document.querySelector('#btnQuick').getBoundingClientRect();
              return { l: r.left, r: r.right, w: r.width, visible: r.width > 0 && r.height > 0, ql: q.left, qr: q.right, vw: window.innerWidth };
            }""")
            check('%d 宽顶栏天梯按钮可见且在视口内' % w, b['visible'] and b['l'] >= -1 and b['r'] <= w + 1, b)
            # ≤820px 时 .top-actions .btn.ghost 整组隐藏（窄屏热身入口由战场下方「开始对战」承担），出现时必须在视口内
            if b['qr'] > 0:
                check('%d 宽热身测试按钮在视口内' % w, b['ql'] >= -1 and b['qr'] <= w + 1, b)
            else:
                check('%d 宽窄屏顶栏按设计收起文字按钮（热身走「开始对战」）' % w, b['ql'] == 0 and b['qr'] == 0, b)
            shot(page, 'online_10_mobile_%s.png' % tag, full=True)
        page.set_viewport_size({'width': 1440, 'height': 900})
        page.wait_for_timeout(200)

        check('全程无 JS 报错', len(errors) == 0, ' | '.join(errors[:5]))
        browser.close()

    print('\n==== 汇总：%d 通过 / %d 失败 · 总耗时 %.1fs ====' % (len(results) - len(failures), len(failures), time.time() - t0))
    if failures:
        print('失败项：', failures)
        sys.exit(1)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        print('\n[EXCEPTION]', e)
        traceback.print_exc()
        if results:
            print('已通过 %d / 已失败 %d' % (sum(1 for _, ok, _ in results if ok), sum(1 for _, ok, _ in results if not ok)))
        sys.exit(2)
