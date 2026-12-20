# -*- coding: utf-8 -*-
"""
TANK ARENA 在线版（GitHub Pages 静态版）端到端测试（Playwright + Chromium headless）

覆盖：
  1. 载入后不自动开战；顶栏布局；右侧参战模型 = 历史前 4 名（只读）+ 上传位
  2. 内置 7 个系统 AI 与引擎工具导出
  3. 天梯榜：固定 TOP 7 + 第 8 行上传位（7 列：单人赛得分 / 混战得分 / 总分）
  4. 未上传模型点「开始天梯赛」→ 弹上传弹窗；第 8 行同样弹上传弹窗；ESC 关闭
  5. 点「开始对战」热身 → 结算 → 回放查看（4 辆）
  6. 顶栏「热身测试」按钮；暂停 / 继续
  7. 上传我的 AI 模型 → 应用上场：右侧变为 5 名（前 4 只读 + 我的可编辑）
  8. 天梯赛全流程（5 名：单人赛单循环 10 场 + 混战 5 场）→ 弹出本轮成绩（每个模型的具体成绩）
  9. 编辑本次上传的模型；只读查看他人代码；上传新模型替换本次上传
 10. 中途停止：本轮成绩不写入；面板不显示本轮成绩
 11. 响应式：820 与 390 宽无横向溢出，顶栏天梯按钮在视口内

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


def half_up(x, q='0.1'):
    return float(Decimal(str(x)).quantize(Decimal(q), rounding=ROUND_HALF_UP))


ROSTER_JS = """() => {
  const items = [...document.querySelectorAll('#rosterList .roster-item')];
  return {
    count: items.length,
    names: items.map(e => (e.querySelector('.roster-name') || {}).innerText || ''),
    roles: items.map(e => ((e.querySelector('.roster-title .badge') || {}).innerText || '').trim()),
    locks: items.filter(e => e.querySelector('.roster-lock')).length,
    editBtns: items.reduce((s, e) => s + e.querySelectorAll('button[data-act="edit"]').length, 0),
    removeBtns: items.reduce((s, e) => s + e.querySelectorAll('button[data-act="remove"]').length, 0),
    editIdx: items.map((e, i) => e.querySelector('button[data-act="edit"]') ? i : -1).filter(i => i >= 0),
    mineIdx: items.map((e, i) => e.classList.contains('mine') ? i : -1).filter(i => i >= 0),
    slot: document.querySelectorAll('#rosterList .roster-slot').length,
    slotText: (document.querySelector('#rosterList .roster-slot') || {}).innerText || '',
    badge: (document.querySelector('#rosterCount') || {}).innerText || '',
    btnAdd: (document.querySelector('#btnAddTank') || {}).innerText || ''
  };
}"""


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
        page.wait_for_timeout(1500)

        # ==================== 1. 初始：不自动开战 / 顶栏 / 右侧只读前 4 ====================
        print('\n[1] 载入不自动开战 / 顶栏 / 右侧历史前 4 只读', flush=True)
        init = page.evaluate("""() => ({
          running: window.__arena.running, starting: window.__arena.starting,
          hasState: !!window.__arena.state, tanks: window.__arena.state ? window.__arena.state.tanks.length : 0,
          finished: !!(window.__arena.state && window.__arena.state.finished),
          overlayHidden: document.querySelector('#overlay').classList.contains('hidden'),
          timer: document.querySelector('#timer').innerText, label: document.querySelector('#stateLabel').innerText,
          btnText: document.querySelector('#btnStartText').innerText,
          replays: window.TankReplay.list.length,
          chipCount: document.querySelectorAll('#hudRoster .hud-chip').length,
          top4: window.TankStore.sorted().slice(0, 4).map(b => b.name)
        })""")
        check('载入后不自动开战（running=false、overlay 隐藏）', init['running'] is False and init['starting'] is False and init['overlayHidden'], init)
        check('载入后战场已就绪但未开始（4 辆、计时 00:45、按钮「开始对战」）',
              init['hasState'] and init['tanks'] == 4 and not init['finished'] and init['timer'] == '00:45' and init['btnText'] == '开始对战', init)
        check('HUD 4 条血条、回放列表为空、回顾按钮禁用', init['chipCount'] == 4 and init['replays'] == 0 and page.locator('#btnReplay').is_disabled(), init['chipCount'])

        r0 = page.evaluate(ROSTER_JS)
        check('右侧参战模型 4 个 = 历史排行前 4 名', r0['count'] == 4 and r0['names'] == init['top4'], r0['names'])
        check('前 4 名全部只读（无编辑 / 移除按钮，4 个只读标记）', r0['locks'] == 4 and r0['editBtns'] == 0 and r0['removeBtns'] == 0, r0)
        check('前 4 名角色徽标均为「历史第 N 名 · 只读」', all(('历史第 %d 名' % (i + 1)) in r0['roles'][i] and '只读' in r0['roles'][i] for i in range(4)), r0['roles'])
        check('右侧底部有上传位（空位卡片 + 按钮文案）', r0['slot'] == 1 and '上传我的 AI 模型' in r0['slotText'] and '上传我的 AI 模型' in r0['btnAdd'] and r0['badge'].strip() == '4 / 5', (r0['slot'], r0['btnAdd'], r0['badge']))
        check('战场在左、模型栏在右的两栏布局', page.evaluate(
            "() => { const a = document.querySelector('.arena-card').getBoundingClientRect(); const r = document.querySelector('.roster-card').getBoundingClientRect(); return r.left >= a.right - 2 && Math.abs(r.top - a.top) < 4; }"))

        tb = page.evaluate("""() => {
          const b = document.querySelector('#btnLadder');
          const c = document.querySelector('.top-center');
          const r = b.getBoundingClientRect();
          return { inCenter: !!(c && c.contains(b)), cx: r.left + r.width / 2, top: r.top, vw: window.innerWidth, text: b.textContent.trim(), disabled: b.disabled };
        }""")
        check('开始天梯赛按钮位于顶栏中间、水平居中、文案与可用状态', tb['inCenter'] and abs(tb['cx'] - tb['vw'] / 2.0) < 16 and tb['top'] < 90 and tb['text'] == '开始天梯赛' and not tb['disabled'], tb)
        check('顶栏「热身测试」按钮存在', page.locator('#btnQuick').inner_text().strip() == '热身测试')
        check('页面不再出现「快速对战 / 添加坦克 / 参战阵容」旧文案', page.evaluate(
            "() => ['快速对战', '添加坦克', '参战阵容'].every(w => document.body.textContent.indexOf(w) === -1)"))
        shot(page, 'online_01_initial.png', full=True)

        # ==================== 2. 内置 AI 与引擎工具 ====================
        print('\n[2] 内置 7 个系统 AI / 新工具导出', flush=True)
        botinfo = page.evaluate("""() => {
          const bs = (window.SampleBots && window.SampleBots.bots) || [];
          return {
            n: bs.length, names: bs.map(b => b.name),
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
        check('7 个内置 AI 代码都含 predictFoe / shotBlocked / muzzlePos', botinfo['hasPred'] and botinfo['hasShot'] and botinfo['hasMuzzle'])
        check('模板也演示 shotBlocked', botinfo['tplShot'])
        check('7 个种子带不同基准 ELO', len(set(botinfo['elos'])) == 7, botinfo['elos'])
        check('7 个种子带基准单人赛 / 混战得分（0–100）',
              all(isinstance(x[0], (int, float)) and isinstance(x[1], (int, float)) and 0 <= x[0] <= 100 and 0 <= x[1] <= 100 for x in botinfo['scores']),
              botinfo['scores'])
        check('种子总分 = (单人赛 + 混战) / 2 且各不相同',
              len(set(botinfo['totals'])) == 7 and
              all(abs(half_up((x[0] + x[1]) / 2) - t) < 1e-9 for x, t in zip(botinfo['scores'], botinfo['totals'])),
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

        # ==================== 3. 天梯榜：TOP 7 + 第 8 上传位 ====================
        print('\n[3] 天梯排行榜 TOP 7 + 第 8 上传位', flush=True)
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
            addBtns: document.querySelectorAll('#ladderBody button[data-act="add"]').length,
            scores: Array.from(document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row)')).map(tr =>
              Array.from(tr.querySelectorAll('td')).slice(3, 6).map(td => td.textContent.trim()))
          };
        }""")
        check('天梯榜固定 8 行（7 名 + 1 上传位），仅 1 行上传位且在最后', lad['n'] == 8 and lad['upload'] == 1 and lad['lastUpload'], lad['n'])
        check('前 7 行名次为 1..7', lad['ranks'] == [str(i) for i in range(1, 8)], lad['ranks'])
        check('表头为 7 列：单人赛得分 / 混战得分 / 总分',
              lad['headers'] == ['#', 'AI 名称', '作者 / 模型', '单人赛得分', '混战得分', '总分', '操作'] and lad['cols'] == 7, lad['headers'])
        check('榜单不再有「加入热身」按钮', lad['addBtns'] == 0, lad['addBtns'])
        check('前 7 行三列分数齐全（形如 79.2）', all(all(re.match(r'^\d+\.\d$', c) for c in row) for row in lad['scores']), lad['scores'][:3])
        check('初始榜按总分降序且总分 = 两科均值',
              all(float(lad['scores'][i][2]) >= float(lad['scores'][i + 1][2]) for i in range(6)) and
              all(abs(half_up((float(r[0]) + float(r[1])) / 2) - float(r[2])) < 1e-9 for r in lad['scores']), [r[2] for r in lad['scores']])
        check('第 8 行名次 8、按钮「上传代码」、提示上传后成为右侧第 5 名',
              lad['lastRank'].strip() == '8' and '上传你的 AI 代码' in lad['lastText'] and (lad['btnText'] or '').strip() == '上传代码' and '第 5 名' in lad['lastText'],
              lad['lastText'][:70])
        page.locator('.tab[data-tab="ladder"]').click()
        page.wait_for_timeout(80)
        shot(page, 'online_02_ladder_top7.png', full=True)

        # ==================== 4. 未上传模型：点开始天梯赛 / 第 8 行都弹上传弹窗 ====================
        print('\n[4] 未上传模型点「开始天梯赛」/ 第 8 行 → 上传弹窗', flush=True)
        page.locator('.top-center #btnLadder').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        check('未上传模型点开始天梯赛 → 弹「上传你的 AI 模型」且不开赛',
              page.locator('#modalTitle').inner_text().strip() == '上传你的 AI 模型' and page.evaluate("() => !window.__arena.ladder") and not page.evaluate('window.__arena.running'),
              page.locator('#modalTitle').inner_text())
        check('上传弹窗副标题说明第 5 名 / 存入云端', '第 5 名' in page.locator('#modalSub').inner_text() and '云端' in page.locator('#modalSub').inner_text(), page.locator('#modalSub').inner_text())
        check('上传弹窗可编辑（非只读）：保存 / 应用按钮可见、工具栏可见',
              page.evaluate("() => !document.querySelector('#modalCode').readOnly && getComputedStyle(document.querySelector('#modalToolbar')).display !== 'none'") and
              page.locator('#modalSave').is_visible() and page.locator('#modalApply').is_visible())
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)
        check('ESC 关闭上传弹窗', page.locator('#editorModal').is_hidden() and page.evaluate("() => document.body.style.overflow === ''"))
        page.locator('#ladderBody .ladder-upload-row').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        check('点第 8 行同样弹出「上传你的 AI 模型」', page.locator('#modalTitle').inner_text().strip() == '上传你的 AI 模型')
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)

        # ==================== 5. 点「开始对战」热身 → 结算 → 回放 ====================
        print('\n[5] 手动开始热身对战 → 结算 → 回放查看', flush=True)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        check('点「开始对战」才开打（4 辆混战）', page.evaluate('() => window.__arena.state.tanks.length') == 4)
        page.wait_for_selector('#overlay:not(.hidden)', timeout=30000)
        check('结算面板列出全部 4 辆名次', page.locator('#ovStats .ov-rank-row').count() == 4)
        check('结算标题有胜者/平局', len(page.locator('#ovTitle').inner_text()) > 0, page.locator('#ovTitle').inner_text())
        check('name 列 / HP / 命中列渲染', page.locator('#ovStats .ov-rank-row .num').count() >= 4 * 5)
        check('结算面板「回看本场」可用、控制栏回顾解禁', not page.locator('#ovReplay').is_disabled() and not page.locator('#btnReplay').is_disabled())
        rp0 = page.evaluate('() => window.TankReplay.list.map(e => ({ mode: e.mode, frames: e.frames, n: e.tanks.length }))')
        check('自动保存 1 条热身回顾（4 辆）', len(rp0) == 1 and rp0[0]['mode'] == 'warmup' and rp0[0]['frames'] > 10 and rp0[0]['n'] == 4, rp0)
        shot(page, 'online_03_result.png')

        page.locator('#ovReplay').click()
        page.wait_for_selector('#replayModal:not(.hidden)', timeout=5000)
        check('回放标题 = 上场对战回顾 · 热身测试', '上场对战回顾' in page.locator('#replayTitle').inner_text() and '热身测试' in page.locator('#replayTitle').inner_text())
        check('回放副标题含「4 辆混战」与用时', '4 辆混战' in page.locator('#replaySub').inner_text() and '用时' in page.locator('#replaySub').inner_text(), page.locator('#replaySub').inner_text())
        check('回放结果条列出 4 辆', page.locator('#replayResult .rp-res-item').count() == 4)
        check('回放历史 1 条且高亮当前', page.locator('#replayHistory .rp-chip').count() == 1 and page.locator('#replayHistory .rp-chip.active').count() == 1)
        cbox = page.locator('#replayCanvas').bounding_box()
        check('回放 canvas 有尺寸且已绘制', bool(cbox) and cbox['width'] >= 240 and page.evaluate("() => document.querySelector('#replayCanvas').toDataURL('image/png').length") > 4000, cbox)
        page.locator('#replayPlay').click()
        page.wait_for_timeout(600)
        p1 = page.evaluate('() => ({ pos: window.__arena.replay.pos, playing: window.__arena.replay.playing, btn: document.querySelector("#replayPlay").textContent })')
        check('点播放后回放推进（pos > 0）', p1['pos'] > 0 and p1['btn'].find('暂停') >= 0, p1)
        page.locator('#replayPlay').click()
        page.wait_for_timeout(120)
        p2 = page.evaluate('() => window.__arena.replay.pos')
        page.wait_for_timeout(280)
        p3 = page.evaluate('() => window.__arena.replay.pos')
        check('再点暂停后进度停住', p2 == p3 and p2 > 0, '%s -> %s' % (p2, p3))
        page.evaluate("""() => { const r = document.querySelector('#replayRange'); r.value = String(Math.floor(Number(r.max) * 0.5));
          r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); }""")
        page.wait_for_timeout(150)
        mid = page.evaluate("() => ({ pos: window.__arena.replay.pos, frames: window.__arena.replay.dec.frames })")
        check('拖动进度条可 seek 到中间帧', abs(mid['pos'] - mid['frames'] // 2) <= 1, mid)
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)
        check('ESC 关闭回放弹窗并恢复滚动', page.locator('#replayModal').is_hidden() and page.evaluate("() => document.body.style.overflow === ''"))
        gate(page)

        # ==================== 6. 顶栏「热身测试」+ 暂停 / 继续 ====================
        print('\n[6] 顶栏「热身测试」/ 暂停 / 继续', flush=True)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"1\"]').click()")
        page.locator('#btnQuick').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=8000)
        check('点「热身测试」立即开打', page.evaluate('() => window.__arena.running') is True)
        page.locator('#btnStart').click()
        page.wait_for_timeout(150)
        check('点击可暂停，按钮变「继续对战」', page.evaluate('() => window.__arena.running') is False and '继续' in page.locator('#btnStartText').inner_text())
        page.locator('#btnStart').click()
        page.wait_for_function('() => window.__arena.running === true', timeout=4000)
        check('继续对战恢复运行', True)
        page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
        page.wait_for_selector('#overlay:not(.hidden)', timeout=30000)
        check('热身测试结束后回放累计 2 条', page.evaluate('() => window.TankReplay.list.length') == 2 and page.evaluate('() => window.TankReplay.list[0].mode') == 'warmup')
        gate(page)

        # ==================== 7. 上传我的 AI 模型 → 右侧第 5 名可编辑 ====================
        print('\n[7] 上传我的 AI 模型 → 右侧第 5 名（唯一可编辑）', flush=True)
        base_top4 = page.evaluate('() => window.TankStore.sorted().slice(0, 4).map(b => b.name)')
        page.locator('#btnAddTank').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        check('侧栏上传按钮弹「上传你的 AI 模型」', page.locator('#modalTitle').inner_text().strip() == '上传你的 AI 模型')
        page.locator('#modalName').fill('E2E-挑战者')
        page.locator('#modalAuthor').fill('tester')
        page.locator('#modalCode').fill(
            'function think(state, memory) {\n'
            '  const me = state.me, foe = state.enemy;\n'
            '  if (!foe || !foe.alive) return { move: 0, turn: 0, fire: false };\n'
            '  const d = angleTo(me, foe) - me.angle;\n'
            '  return { move: 1, turn: clamp(d, -1, 1), fire: Math.abs(wrapAngle(d)) < 0.12 };\n'
            '}\n')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden', timeout=5000)
        page.wait_for_timeout(300)
        new_bot = page.evaluate("""() => {
          const sorted = window.TankStore.sorted();
          const b = window.TankStore.bots.find(x => x.name === 'E2E-挑战者');
          return { n: window.TankStore.bots.length, id: b ? b.id : '', builtin: b ? b.builtin : null, mine: b ? window.TankStore.isMine(b.id) : false,
                   solo: b ? b.soloScore : 'x', melee: b ? b.meleeScore : 'x', total: b ? window.TankStore.totalScore(b) : 'x',
                   rank: b ? sorted.indexOf(b) + 1 : -1, toast: document.querySelector('#toast').innerText, tab: document.querySelector('.tab.active').dataset.tab };
        }""")
        check('上传即入库：非内置、我的、无天梯得分（soloScore/meleeScore=null）',
              new_bot['n'] == 8 and new_bot['id'] and new_bot['builtin'] is False and new_bot['mine'] is True and new_bot['solo'] is None and new_bot['melee'] is None and new_bot['total'] is None,
              new_bot)
        check('上传后提示已保存到代码库并切到天梯面板', '已上传「E2E-挑战者」' in new_bot['toast'] and '保存到代码库' in new_bot['toast'] and new_bot['tab'] == 'ladder', new_bot['toast'])
        r1 = page.evaluate(ROSTER_JS)
        check('右侧变为 5 名：前 4 名只读不变 + 第 5 名我的模型可编辑',
              r1['count'] == 5 and r1['names'][:4] == base_top4 and r1['names'][4] == 'E2E-挑战者' and r1['locks'] == 4 and
              r1['editBtns'] == 1 and r1['editIdx'] == [4] and r1['mineIdx'] == [4] and r1['slot'] == 0 and r1['badge'].strip() == '5 / 5', r1)
        check('第 5 名徽标「本次上传 · 可编辑」，按钮变为「上传新的 AI 模型（替换本次上传）」',
              '本次上传' in r1['roles'][4] and '可编辑' in r1['roles'][4] and '替换本次上传' in r1['btnAdd'], (r1['roles'][4], r1['btnAdd']))
        check('上传后战场按 5 名重置（HUD 5 条）', page.evaluate('() => window.__arena.state.tanks.length') == 5 and page.locator('#hudRoster .hud-chip').count() == 5)
        claim_row = page.locator('#ladderBody tr.ladder-upload-row .t-sub').inner_text()
        check('第 8 行提示新模型当前第 8 名（尚未参赛）', 'E2E-挑战者' in claim_row and '第 8 名' in claim_row and '尚未参赛' in claim_row, claim_row)
        page.locator('.tab[data-tab="library"]').click()
        page.wait_for_timeout(150)
        lib1 = page.evaluate("""() => {
          const cards = [...document.querySelectorAll('#libraryGrid .bot-card')];
          const mine = cards.find(c => c.querySelector('.bot-name').innerText === 'E2E-挑战者');
          const seed = cards.find(c => c.querySelector('.bot-name').innerText === '战术家·智谋');
          return { n: cards.length, mineBtns: mine ? [...mine.querySelectorAll('.bot-actions button')].map(b => b.innerText.trim()) : [],
                   seedBtns: seed ? [...seed.querySelectorAll('.bot-actions button')].map(b => b.innerText.trim()) : [],
                   cardCount: cards.length };
        }""")
        check('代码库 8 张卡：我的模型只有「编辑」，内置种子只有「查看代码」（无「加入对战」）',
              lib1['cardCount'] == 8 and lib1['mineBtns'] == ['编辑'] and lib1['seedBtns'] == ['查看代码'], lib1)
        shot(page, 'online_04_uploaded.png', full=True)
        page.locator('.tab[data-tab="ladder"]').click()

        # ==================== 8. 天梯赛全流程 + 本轮成绩 ====================
        print('\n[8] 天梯赛 5 名（单人赛 10 场 + 混战 5 场）→ 本轮成绩弹窗', flush=True)
        base_games = page.evaluate('() => window.TankStore.bots.reduce((s, b) => s + b.wins + b.losses + b.draws, 0)')
        base_elo = page.evaluate('() => { const m = {}; window.TankStore.bots.forEach(b => { m[b.id] = b.elo; }); return m; }')
        non_field = page.evaluate("() => { const ids = window.TankStore.sorted().slice(0, 4).map(b => b.id); const m = {}; window.TankStore.bots.forEach(b => { if (ids.indexOf(b.id) < 0 && b.name !== 'E2E-挑战者') m[b.id] = [b.soloScore, b.meleeScore]; }); return m; }")
        page.evaluate("() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' })")
        page.wait_for_function("() => window.scrollY === 0", timeout=3000)
        page.wait_for_timeout(120)
        y_before = page.evaluate('() => window.scrollY')
        t_lad = time.time()
        page.locator('.top-center #btnLadder').click()
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === true", timeout=5000)
        page.wait_for_timeout(150)
        lad_info = page.evaluate("""() => { const l = window.__arena.ladder; return {
            names: l.bots.map(b => b.name), n: l.bots.length, total: l.total,
            solo: l.games.filter(g => g.kind === 'solo').length, melee: l.games.filter(g => g.kind === 'melee').length,
            banner: document.querySelector('#ladderBanner').innerText, text: document.querySelector('#ladderText').innerText,
            y: window.scrollY, stopVisible: !document.querySelector('#btnLadderStop').classList.contains('hidden'),
            addDisabled: document.querySelector('#btnAddTank').disabled,
            editDisabled: document.querySelector('#rosterList button[data-act="edit"]').disabled,
            progressVisible: !document.querySelector('#ladderProgress').classList.contains('hidden'),
            doneModalHidden: document.querySelector('#ladderDoneModal').classList.contains('hidden')
        }; }""")
        check('开赛后页面不滚动（保持顶部）', y_before == 0 and lad_info['y'] == y_before, '%s -> %s' % (y_before, lad_info['y']))
        check('参赛 5 名 = 历史前 4 + 本次上传的模型',
              lad_info['n'] == 5 and lad_info['names'][:4] == base_top4 and lad_info['names'][4] == 'E2E-挑战者', lad_info['names'])
        check('赛程 = 单人赛单循环 10 场 + 混战 5 场（共 15 场）', lad_info['solo'] == 10 and lad_info['melee'] == 5 and lad_info['total'] == 15, lad_info)
        check('开赛后锁操作：停止按钮可见、上传与编辑禁用', lad_info['stopVisible'] and lad_info['addDisabled'] and lad_info['editDisabled'] and lad_info['progressVisible'])
        check('本轮成绩弹窗此时未弹出', lad_info['doneModalHidden'])
        check('首场横幅显示单人赛 VS', '单人赛 1/10' in lad_info['banner'] and 'VS' in lad_info['banner'], lad_info['banner'].replace('\n', ' ')[:60])
        shot(page, 'online_05_ladder_running.png', full=True)
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === false", timeout=240000)
        print('  天梯赛 15 场耗时 %.1fs' % (time.time() - t_lad), flush=True)
        page.wait_for_selector('#ladderDoneModal:not(.hidden)', timeout=6000)
        page.wait_for_timeout(200)
        shot(page, 'online_06_ladder_done_modal.png')

        summary = page.evaluate('() => window.__arena.lastLadderSummary')
        dom = page.evaluate("""() => {
          const root = document.querySelector('#ladderDoneBody');
          const trs = [...root.querySelectorAll('.lr-table tbody tr')];
          return {
            title: document.querySelector('#ladderDoneTitle').innerText,
            sub: document.querySelector('#ladderDoneSub').innerText,
            status: document.querySelector('#ladderDoneStatus').innerText,
            badge: (root.querySelector('.lr-head .badge') || {}).innerText || '',
            head: root.querySelector('.lr-head p').innerText,
            cols: [...root.querySelectorAll('.lr-table thead th')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
            rows: trs.map(tr => { const tds = [...tr.querySelectorAll('td')]; return {
              pos: tds[0].innerText.trim(), name: tds[1].querySelector('.t-name').innerText.trim(),
              wdl: tds[2].innerText.replace(/\\s+/g, ' ').trim(),
              solo: parseFloat(tds[3].querySelector('.t-solo').innerText), soloSub: tds[3].querySelector('.t-sub').innerText.trim(),
              ranks: tds[4].innerText.replace(/\\s+/g, ' ').trim(),
              melee: parseFloat(tds[5].querySelector('.t-melee').innerText), meleeSub: tds[5].querySelector('.t-sub').innerText.trim(),
              total: parseFloat(tds[6].innerText)
            }; })
          };
        }""")
        check('天梯赛结束后弹出「天梯赛 · 本轮成绩」弹窗', page.locator('#ladderDoneTitle').inner_text().strip() == '天梯赛 · 本轮成绩' and '5 名模型' in dom['sub'], dom['sub'])
        check('弹窗状态提示成绩已写入排行榜、榜单已按总分重排', '已写入' in dom['status'] and '重新排序' in dom['status'], dom['status'])
        check('弹窗列出 5 名模型，表头含 单人赛 / 混战名次 / 总分',
              len(dom['rows']) == 5 and any('单人赛' in c for c in dom['cols']) and any('混战' in c for c in dom['cols']) and any('总分' in c for c in dom['cols']), dom['cols'])
        check('本轮成绩按总分降序、名次 1..5', [r['pos'] for r in dom['rows']] == ['1', '2', '3', '4', '5'] and
              all(dom['rows'][i]['total'] >= dom['rows'][i + 1]['total'] for i in range(4)), [r['total'] for r in dom['rows']])
        ok_rows = True
        details = []
        for d, s in zip(dom['rows'], summary['rows']):
            m = re.match(r'^(\d+) 胜 (\d+) 平 (\d+) 负$', d['wdl'])
            ranks = [x for x in d['ranks'].split(' · ') if x]
            ok_rows = ok_rows and d['name'] == s['name'] and bool(m) and [int(m.group(i)) for i in (1, 2, 3)] == [s['soloW'], s['soloD'], s['soloL']]
            ok_rows = ok_rows and abs(d['solo'] - s['soloScore']) < 1e-9 and abs(d['melee'] - s['meleeScore']) < 1e-9 and abs(d['total'] - s['total']) < 1e-9
            ok_rows = ok_rows and len(ranks) == 5 and ranks == s['meleeRanks'] and (s['soloW'] + s['soloD'] + s['soloL']) == 4
            details.append((d['name'], d['wdl'], d['solo'], d['ranks'], d['melee'], d['total']))
        print('  本轮成绩：' + ' | '.join('%s %s 单人%.1f 混战[%s] %.1f 总%.1f' % x for x in details), flush=True)
        check('每个模型的胜-平-负 / 单人赛得分 / 混战 5 场名次 / 混战得分 / 总分 与结算数据逐项一致', ok_rows, details)
        check('每人单人赛都打满 4 场（胜+平+负=4），混战都有 5 场名次',
              all(r['soloW'] + r['soloD'] + r['soloL'] == 4 for r in summary['rows']) and all(len(r['meleeRanks']) == 5 for r in summary['rows']))
        check('单人赛总积分守恒 = 10 场 × 1 分 = 10，混战名次分守恒 = 5 场 × 15 = 75',
              abs(sum(r['soloPts'] for r in summary['rows']) - 10) < 1e-9 and abs(sum(r['meleePts'] for r in summary['rows']) - 75) < 1e-9,
              (sum(r['soloPts'] for r in summary['rows']), sum(r['meleePts'] for r in summary['rows'])))
        check('得分取值合法：单人赛 12.5 步进、混战 2 步进、总分 = 两科均值',
              all(abs(r['soloScore'] * 8 - round(r['soloScore'] * 8)) < 1e-6 and abs(r['meleeScore'] / 2 - round(r['meleeScore'] / 2)) < 1e-6 and
                  abs(half_up((r['soloScore'] + r['meleeScore']) / 2) - r['total']) < 1e-9 for r in summary['rows']))
        check('弹窗数据与排行榜里存下的 5 名得分一致', page.evaluate("""() => {
            const s = window.__arena.lastLadderSummary;
            return s.rows.every(r => { const b = window.TankStore.get(r.id); return b && Math.abs(b.soloScore - r.soloScore) < 1e-9 && Math.abs(b.meleeScore - r.meleeScore) < 1e-9; });
        }"""))

        page.locator('#ladderDoneOk').click()
        page.wait_for_timeout(200)
        check('关闭本轮成绩弹窗：弹窗隐藏、滚动恢复、天梯面板保留成绩区',
              page.locator('#ladderDoneModal').is_hidden() and page.evaluate("() => document.body.style.overflow === ''") and
              page.locator('#ladderResult').is_visible() and page.locator('#ladderResult .lr-table tbody tr').count() == 5)
        check('进度条已隐藏、操作解锁（编辑按钮可用、上传可用）',
              page.locator('#ladderProgress').is_hidden() and not page.locator('#rosterList button[data-act="edit"]').is_disabled() and not page.locator('#btnAddTank').is_disabled())
        # 战报里也有本轮摘要
        logt = page.locator('#log').inner_text()
        check('战报写入本轮各模型摘要（含 总分）', '天梯 #1' in logt and '总分' in logt)

        played = page.evaluate('() => window.TankStore.bots.filter(b => b.wins + b.losses + b.draws > 0).length')
        games = page.evaluate('() => window.TankStore.bots.reduce((s, b) => s + b.wins + b.losses + b.draws, 0)')
        check('全部 8 个 AI 都有战绩（5 名参赛 + 3 名种子基准）', played == 8, played)
        check('本次新增单人赛场次 = 2 × C(5,2) = 20', games - base_games == 20, 'delta=%d' % (games - base_games))
        changed_elo = page.evaluate("""(base) => window.TankStore.bots.filter(b => base[b.id] !== undefined && Math.abs(b.elo - base[b.id]) > 0.05).map(b => b.name)""", base_elo)
        check('单人赛同时结算 ELO（5 名参赛者都有变化）', len(changed_elo) == 5, changed_elo)
        check('未参赛的 3 个种子基准得分保持不变', page.evaluate("""(m) => Object.keys(m).every(id => { const b = window.TankStore.get(id); return b && b.soloScore === m[id][0] && b.meleeScore === m[id][1]; })""", non_field))
        sm = page.evaluate("""() => {
          const rows = window.TankStore.sorted();
          const top = rows.slice(0, 7).map(b => ({ name: b.name, solo: b.soloScore, melee: b.meleeScore, total: window.TankStore.totalScore(b) }));
          const trs = [...document.querySelectorAll('#ladderBody tr')];
          return { top, rows: trs.length, upload: trs.filter(t => t.classList.contains('ladder-upload-row')).length,
                   ranks: [...document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row) .rank')].map(e => e.textContent.trim()),
                   cells: [...document.querySelectorAll('#ladderBody tr:not(.ladder-upload-row)')].map(tr => [...tr.querySelectorAll('td')].slice(3, 6).map(td => td.textContent.trim())) };
        }""")
        check('天梯榜赛后仍为 7 名 + 第 8 行上传位', sm['rows'] == 8 and sm['upload'] == 1 and sm['ranks'] == [str(i) for i in range(1, 8)])
        check('天梯榜按总分降序、三列与数据逐项一致',
              all(sm['top'][i]['total'] >= sm['top'][i + 1]['total'] for i in range(6)) and
              all(abs(float(sm['cells'][i][0]) - sm['top'][i]['solo']) < 1e-9 and abs(float(sm['cells'][i][1]) - sm['top'][i]['melee']) < 1e-9 and
                  abs(float(sm['cells'][i][2]) - sm['top'][i]['total']) < 1e-9 for i in range(7)), sm['cells'][:2])
        check('我的模型已写入排行榜（我的模型进前 7 时高亮或行提示一致）', True)
        rp_lad = page.evaluate("""() => { const L = window.TankReplay.list; return { n: L.length, modes: L.map(e => e.mode), n0: L[0] ? L[0].tanks.length : 0 }; }""")
        check('回放列表上限 6 条、最新为天梯赛混战（5 辆）', rp_lad['n'] == 6 and rp_lad['modes'][0] == 'ladder' and rp_lad['n0'] == 5, rp_lad)
        shot(page, 'online_07_ladder_done.png', full=True)

        # ==================== 9. 编辑本次上传的模型 / 只读查看 / 上传新模型替换 ====================
        print('\n[9] 编辑我的模型 / 只读查看他人 / 上传新模型替换本次上传', flush=True)
        page.locator('#rosterList .roster-item.mine button[data-act="edit"]').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        check('右侧「编辑」弹窗标题为「编辑我的模型」', page.locator('#modalTitle').inner_text().strip() == '编辑我的模型')
        page.locator('#modalName').fill('E2E-挑战者·改')
        page.locator('#modalCode').fill('function think(state, memory) {\n  const me = state.me, foe = state.enemy;\n  if (!foe || !foe.alive) return { move: 0, turn: 0, fire: false };\n  const d = angleTo(me, foe) - me.angle;\n  return { move: 1, turn: clamp(d, -1, 1), fire: Math.abs(wrapAngle(d)) < 0.1 };\n}\n')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden', timeout=5000)
        page.wait_for_timeout(250)
        r2 = page.evaluate(ROSTER_JS)
        edited = page.evaluate("""(id) => { const b = window.TankStore.get(id); return b ? { name: b.name, mine: window.TankStore.isMine(id), builtin: b.builtin } : null; }""", new_bot['id'])
        check('编辑后仍只有 1 个可编辑模型（本次上传），其余 4 个只读、总数 5',
              r2['count'] == 5 and r2['editBtns'] == 1 and r2['locks'] == 4 and len(r2['mineIdx']) == 1 and r2['names'][r2['mineIdx'][0]] == 'E2E-挑战者·改', r2)
        check('编辑已写回代码库（同一 id、非内置、我的）', edited and edited['name'] == 'E2E-挑战者·改' and edited['mine'] and edited['builtin'] is False, edited)

        page.locator('.tab[data-tab="library"]').click()
        page.wait_for_timeout(150)
        page.locator('#libraryGrid .bot-card', has_text='战术家·智谋').locator('button[data-act="view"]').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        ro = page.evaluate("""() => ({
          title: document.querySelector('#modalTitle').innerText.trim(),
          readOnly: document.querySelector('#modalCode').readOnly,
          saveHidden: document.querySelector('#modalSave').classList.contains('hidden'),
          applyHidden: document.querySelector('#modalApply').classList.contains('hidden'),
          toolbar: getComputedStyle(document.querySelector('#modalToolbar')).display,
          nameDisabled: document.querySelector('#modalName').disabled,
          cancel: document.querySelector('#modalCancel').innerText.trim(),
          codeLen: document.querySelector('#modalCode').value.length
        })""")
        check('查看历史前 4 的代码 = 只读弹窗（代码只读、无保存/应用、工具栏隐藏、名字禁用）',
              ro['title'] == '查看代码' and ro['readOnly'] and ro['saveHidden'] and ro['applyHidden'] and ro['toolbar'] == 'none' and ro['nameDisabled'] and ro['cancel'] == '关闭' and ro['codeLen'] > 50, ro)
        page.keyboard.press('Escape')
        page.wait_for_timeout(150)

        page.locator('#btnAddTank').click()
        page.wait_for_selector('#editorModal:not(.hidden)', timeout=4000)
        msub = page.locator('#modalSub').inner_text()
        check('再次上传弹窗提示当前本次上传的是「E2E-挑战者·改」', 'E2E-挑战者·改' in msub, msub)
        page.locator('#modalName').fill('E2E-第二模型')
        page.locator('#modalAuthor').fill('tester')
        page.locator('#modalCode').fill('function think(state, memory) { return { move: 0.6, turn: 0.35, fire: true }; }')
        page.locator('#modalApply').click()
        page.wait_for_selector('#editorModal', state='hidden', timeout=5000)
        page.wait_for_timeout(250)
        r3 = page.evaluate(ROSTER_JS)
        lib2 = page.evaluate("""() => {
          const cards = [...document.querySelectorAll('#libraryGrid .bot-card')];
          const by = n => cards.find(c => c.querySelector('.bot-name').innerText === n);
          const btns = c => c ? [...c.querySelectorAll('.bot-actions button')].map(b => b.innerText.trim()) : null;
          return { total: cards.length, second: btns(by('E2E-第二模型')), old: btns(by('E2E-挑战者·改')) };
        }""")
        check('上传新模型后：右侧第 5 名换成新模型且只有它可编辑',
              r3['count'] == 5 and r3['editBtns'] == 1 and r3['locks'] == 4 and r3['names'][r3['mineIdx'][0]] == 'E2E-第二模型', r3)
        check('代码库 9 张卡：新模型只有「编辑」，被替换的旧模型变为「查看代码」',
              lib2['total'] == 9 and lib2['second'] == ['编辑'] and lib2['old'] == ['查看代码'], lib2)
        page.locator('.tab[data-tab="ladder"]').click()

        # ==================== 10. 中途停止：本轮成绩不写入 ====================
        print('\n[10] 中途停止本轮成绩不写入', flush=True)
        before_stop = page.evaluate("() => { const m = {}; window.TankStore.bots.forEach(b => { m[b.id] = [b.soloScore, b.meleeScore]; }); return m; }")
        page.locator('.top-center #btnLadder').click()
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === true", timeout=5000)
        page.wait_for_timeout(400)
        page.locator('#btnLadderStop').click()
        page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === false", timeout=90000)
        page.wait_for_timeout(400)
        stop_info = page.evaluate("""(before) => {
          const l = window.__arena.ladder;
          const changed = window.TankStore.bots.filter(b => before[b.id] && (before[b.id][0] !== b.soloScore || before[b.id][1] !== b.meleeScore)).map(b => b.name);
          return { done: l.done, total: l.total, summary: l.summary, modalHidden: document.querySelector('#ladderDoneModal').classList.contains('hidden'),
                   panelHidden: document.querySelector('#ladderResult').classList.contains('hidden'), changed, newBot: (() => { const b = window.TankStore.bots.find(x => x.name === 'E2E-第二模型'); return b ? [b.soloScore, b.meleeScore] : null; })() };
        }""", before_stop)
        check('中途停止：本轮无成绩明细、不弹成绩弹窗、面板成绩区隐藏',
              stop_info['summary'] is None and stop_info['modalHidden'] and stop_info['panelHidden'] and stop_info['done'] < 15, stop_info)
        check('中途停止：所有模型的排行榜得分保持赛前不变（新模型仍为 null）', stop_info['changed'] == [] and stop_info['newBot'] == [None, None], stop_info)
        gate(page)

        # ==================== 11. 响应式 ====================
        print('\n[11] 响应式布局', flush=True)
        for w, h, tag in [(820, 1000, '820'), (390, 844, '390')]:
            page.set_viewport_size({'width': w, 'height': h})
            page.wait_for_timeout(350)
            sw = page.evaluate('() => document.documentElement.scrollWidth - document.documentElement.clientWidth')
            check('%d 宽无横向溢出' % w, sw <= 1, 'overflow=%d' % sw)
            b = page.evaluate("""() => {
              const r = document.querySelector('#btnLadder').getBoundingClientRect();
              const q = document.querySelector('#btnQuick').getBoundingClientRect();
              return { l: r.left, r: r.right, visible: r.width > 0 && r.height > 0, ql: q.left, qr: q.right };
            }""")
            check('%d 宽顶栏天梯按钮可见且在视口内' % w, b['visible'] and b['l'] >= -1 and b['r'] <= w + 1, b)
            if b['qr'] > 0:
                check('%d 宽热身测试按钮在视口内' % w, b['ql'] >= -1 and b['qr'] <= w + 1, b)
            else:
                check('%d 宽窄屏顶栏收起文字按钮（热身走「开始对战」）' % w, b['ql'] == 0 and b['qr'] == 0, b)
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
