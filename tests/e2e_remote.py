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
    seed_scores = [(b['name'], b.get('soloScore'), b.get('meleeScore')) for b in api_state()['bots'] if b.get('builtin')]
    check('服务器上的 7 个种子带基准单人赛 / 混战得分',
          len(seed_scores) == 7 and all(isinstance(x[1], (int, float)) and isinstance(x[2], (int, float)) for x in seed_scores), seed_scores[:2])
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
    check('新上传 AI 初始无天梯得分（soloScore / meleeScore = null）',
          saved[0].get('soloScore') is None and saved[0].get('meleeScore') is None, (saved[0].get('soloScore'), saved[0].get('meleeScore')))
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

    # 天梯赛走服务器结算（前 4 + 我的新 AI：单人赛 10 场 + 混战 5 场，各占 50%）
    page.wait_for_function("() => window.__arena.state.finished", timeout=60000)
    page.click('.tab[data-tab="ladder"]')
    before = {b['id']: b['elo'] for b in api_state()['bots']}
    page.click('#btnLadder')
    page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === true", timeout=10000)
    page.wait_for_timeout(200)
    lad_info = page.evaluate("""() => { const l = window.__arena.ladder; return {
        n: l.bots.length, total: l.total, names: l.bots.map(b => b.name),
        solo: l.games.filter(g => g.kind === 'solo').length,
        melee: l.games.filter(g => g.kind === 'melee').length }; }""")
    check('共享模式天梯赛 = 当前前 4 + 我新建的 AI（5 名：单人赛 10 场 + 混战 5 场）',
          lad_info['n'] == 5 and lad_info['total'] == 15 and lad_info['solo'] == 10 and lad_info['melee'] == 5 and
          '云端AI·E2E' in lad_info['names'], lad_info)
    page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === false", timeout=180000)
    page.wait_for_timeout(800)
    after_state = api_state()
    after = {b['id']: b['elo'] for b in after_state['bots']}
    games = sum(b['wins'] + b['draws'] + b['losses'] for b in after_state['bots'])
    check('服务器 ELO 已被天梯赛（单人赛）更新', before != after, f"{sum(before.values()):.1f} -> {sum(after.values()):.1f}")
    check('服务器 ELO 总和守恒', abs(sum(before.values()) - sum(after.values())) < 1.0)
    check('服务器记录了已赛场次（单人赛单循环新增 20 条）', games >= 20, games)
    check('页面 ELO 与服务器一致', abs(sum(b['elo'] for b in page.evaluate("() => window.TankStore.bots")) - sum(after.values())) < 0.01)
    by_name = {b['name']: b for b in after_state['bots']}
    check('服务器写回了 5 名参赛者的单人赛 / 混战得分',
          all(isinstance(by_name[n].get('soloScore'), (int, float)) and isinstance(by_name[n].get('meleeScore'), (int, float)) and
              0 <= by_name[n]['soloScore'] <= 100 and 0 <= by_name[n]['meleeScore'] <= 100 for n in lad_info['names']),
          {n: (by_name[n].get('soloScore'), by_name[n].get('meleeScore')) for n in lad_info['names']})
    check('新 AI 的天梯得分已写入服务器', by_name['云端AI·E2E'].get('soloScore') is not None and by_name['云端AI·E2E'].get('meleeScore') is not None,
          (by_name['云端AI·E2E'].get('soloScore'), by_name['云端AI·E2E'].get('meleeScore')))
    page_vals = page.evaluate("() => { const m = {}; window.TankStore.bots.forEach(b => { m[b.name] = [b.soloScore, b.meleeScore]; }); return m; }")
    check('页面得分与服务器一致', all(page_vals[n] == [by_name[n]['soloScore'], by_name[n]['meleeScore']] for n in lad_info['names']), page_vals)
    page.screenshot(path='tests/shots/15_remote_ladder.png')

    check('无页面异常', len(errs) == 0, errs[:3])
    browser.close()

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
