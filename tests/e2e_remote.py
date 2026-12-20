# -*- coding: utf-8 -*-
"""云端联机模式端到端测试：需要先启动 server.js（PORT=8788 ADMIN_TOKEN=test-admin）。"""
import sys, json, urllib.request
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8788'
fails = []


def check(name, cond, detail=''):
    print(('  PASS ' if cond else '  FAIL ') + name + (('  -> ' + str(detail)) if detail != '' else ''))
    if not cond:
        fails.append(name)


def api_state():
    with urllib.request.urlopen(BASE + '/api/state', timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width': 1440, 'height': 960})
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto(BASE + '/?api=same', wait_until='load')
    page.wait_for_function("() => window.__arena && window.__arena.state && window.__arena.running", timeout=8000)
    page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
    page.wait_for_timeout(600)

    check('检测到云端模式', page.inner_text('#modeText') == '云端联机', page.inner_text('#modeText'))
    check('TankStore.mode=remote', page.evaluate("() => window.TankStore.mode") == 'remote')
    n_before = len(api_state()['bots'])
    check('代码库数量与服务器一致', page.evaluate("() => window.TankStore.bots.length") == n_before, n_before)
    page.click('.tab[data-tab="library"]')
    check('云端模式隐藏删除按钮', page.locator('#libraryGrid button[data-act="delete"]').count() == 0)

    # 等当前对局结束，然后在弹窗里写一个新 AI 并保存到服务器
    page.wait_for_function("() => window.__arena.state.finished", timeout=60000)
    page.click('#btnAddTank')
    page.wait_for_selector('#editorModal:not(.hidden)')
    page.fill('#modalName', '云端AI·E2E')
    page.fill('#modalAuthor', 'e2e-bot')
    page.fill('#modalCode', 'function think(state, memory) {\n  return { move: 0.5, turn: 0.4, fire: true };\n}\nconsole.log("cloud bot ready");')
    page.click('#modalSave')
    page.wait_for_function("() => document.querySelector('#modalStatus').textContent.indexOf('已保存') >= 0", timeout=8000)
    saved = [b for b in api_state()['bots'] if b['name'] == '云端AI·E2E']
    check('保存的 AI 已写入服务器', len(saved) == 1 and saved[0]['elo'] == 1200, saved and saved[0]['id'])
    check('上传的 AI 被记为「我的」', page.evaluate("(id) => window.TankStore.isMine(id)", saved[0]['id']) is True)
    page.click('#modalCancel')
    page.wait_for_timeout(300)
    page.screenshot(path='tests/shots/14_remote_library.png')

    # 另一个访客（全新浏览器上下文）能看到同一个 AI，但不会被标成「我的」
    ctx2 = browser.new_context(viewport={'width': 1440, 'height': 960})
    p2 = ctx2.new_page()
    p2.goto(BASE + '/?api=same', wait_until='load')
    p2.wait_for_function("() => window.__arena && window.__arena.state && window.__arena.running", timeout=8000)
    p2.click('.tab[data-tab="library"]')
    card2 = p2.locator('#libraryGrid .bot-card', has_text='云端AI·E2E').first
    check('第二个访客看到共享代码库里的 AI', card2.count() == 1)
    check('第二个访客看到的是「玩家」而非「我的」', '玩家' in card2.inner_text() and '我的' not in card2.inner_text(), card2.inner_text().replace('\n', ' ')[:60])
    check('第二个访客 isMine=false', p2.evaluate("(id) => window.TankStore.isMine(id)", saved[0]['id']) is False)
    ctx2.close()

    # 刷新页面后仍然存在（来自服务器）
    page.reload(wait_until='load')
    page.wait_for_function("() => window.__arena && window.__arena.state && window.__arena.running", timeout=8000)
    page.evaluate("() => document.querySelector('#speedSeg button[data-speed=\"8\"]').click()")
    page.wait_for_timeout(800)
    check('刷新后仍为云端模式', page.inner_text('#modeText') == '云端联机')
    check('刷新后仍能看到服务器上的 AI', page.evaluate("() => window.TankStore.bots.some(b => b.name === '云端AI·E2E')"))

    # 天梯赛走服务器结算
    page.wait_for_function("() => window.__arena.state.finished", timeout=60000)
    page.click('.tab[data-tab="ladder"]')
    before = {b['id']: b['elo'] for b in api_state()['bots']}
    page.click('#btnLadder')
    page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.done >= 2", timeout=60000)
    lad_info = page.evaluate("() => ({ n: window.__arena.ladder.bots.length, total: window.__arena.ladder.total, names: window.__arena.ladder.bots.map(b => b.name) })")
    check('共享模式天梯赛 = 当前 TOP7 + 我的 AI（≤8 辆，双循环，我的 AI 在列）',
          lad_info['n'] == 7 and lad_info['total'] == 42 and '云端AI·E2E' in lad_info['names'], lad_info)
    page.click('#btnLadderStop')
    page.wait_for_function("() => window.__arena.ladder && !window.__arena.ladder.active", timeout=60000)
    page.wait_for_timeout(500)
    after_state = api_state()
    after = {b['id']: b['elo'] for b in after_state['bots']}
    games = sum(b['wins'] + b['draws'] + b['losses'] for b in after_state['bots'])
    check('服务器 ELO 已被天梯赛更新', before != after, f"{sum(before.values()):.1f} -> {sum(after.values()):.1f}")
    check('服务器 ELO 总和守恒', abs(sum(before.values()) - sum(after.values())) < 1.0)
    check('服务器记录了已赛场次', games >= 4, games)
    check('页面 ELO 与服务器一致', abs(sum(b['elo'] for b in page.evaluate("() => window.TankStore.bots")) - sum(after.values())) < 0.01)
    page.screenshot(path='tests/shots/15_remote_ladder.png')

    check('无页面异常', len(errs) == 0, errs[:3])
    browser.close()

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
