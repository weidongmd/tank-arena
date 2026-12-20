# -*- coding: utf-8 -*-
"""云端联机模式端到端测试（新交互）：需要先启动 server.js。
  PORT=8788 ADMIN_TOKEN=test-admin node server.js
用法： python tests/e2e_remote.py [http://127.0.0.1:8788]"""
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


ROSTER_JS = """() => {
  const items = [...document.querySelectorAll('#rosterList .roster-item')];
  return {
    count: items.length,
    names: items.map(e => (e.querySelector('.roster-name') || {}).innerText || ''),
    roles: items.map(e => ((e.querySelector('.roster-title .badge') || {}).innerText || '').trim()),
    locks: items.filter(e => e.querySelector('.roster-lock')).length,
    editIdx: items.map((e, i) => e.querySelector('button[data-act="edit"]') ? i : -1).filter(i => i >= 0),
    mineIdx: items.map((e, i) => e.classList.contains('mine') ? i : -1).filter(i => i >= 0),
    slot: document.querySelectorAll('#rosterList .roster-slot').length,
    badge: (document.querySelector('#rosterCount') || {}).innerText || ''
  };
}"""

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width': 1440, 'height': 960})
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto(BASE + '/?api=same', wait_until='load')
    page.wait_for_function("() => window.TankStore && window.TankStore.ready && window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 4", timeout=15000)
    page.wait_for_timeout(600)

    check('检测到云端模式', page.inner_text('#modeText') == '云端联机', page.inner_text('#modeText'))
    check('TankStore.mode=remote', page.evaluate("() => window.TankStore.mode") == 'remote')
    check('载入后不自动开战', page.evaluate("() => !window.__arena.running && !window.__arena.starting && !!window.__arena.state && document.querySelector('#overlay').classList.contains('hidden')"))
    n_before = len(api_state()['bots'])
    check('代码库数量与服务器一致', page.evaluate("() => window.TankStore.bots.length") == n_before, n_before)
    seed_scores = [(b['name'], b.get('soloScore'), b.get('meleeScore')) for b in api_state()['bots'] if b.get('builtin')]
    check('服务器上的 7 个种子带基准单人赛 / 混战得分',
          len(seed_scores) == 7 and all(isinstance(x[1], (int, float)) and isinstance(x[2], (int, float)) for x in seed_scores), seed_scores[:2])

    r0 = page.evaluate(ROSTER_JS)
    check('右侧初始 = 历史前 4 只读 + 上传位（4 / 5）',
          r0['count'] == 4 and r0['locks'] == 4 and r0['editIdx'] == [] and r0['slot'] == 1 and r0['badge'].strip() == '4 / 5', r0)
    page.click('.tab[data-tab="library"]')
    page.wait_for_timeout(150)
    check('云端模式代码库里没有任何删除按钮', page.locator('#libraryGrid button[data-act="delete"]').count() == 0)

    # 界面上传 → 写入云端服务器
    page.click('#btnAddTank')
    page.wait_for_selector('#editorModal:not(.hidden)')
    check('上传弹窗标题为「上传你的 AI 模型」', page.locator('#modalTitle').inner_text().strip() == '上传你的 AI 模型', page.locator('#modalTitle').inner_text())
    page.fill('#modalName', '云端AI·E2E')
    page.fill('#modalAuthor', 'e2e-bot')
    page.fill('#modalCode', 'function think(state, memory) {\n  return { move: 0.5, turn: 0.4, fire: true };\n}\n')
    page.click('#modalApply')
    page.wait_for_selector('#editorModal', state='hidden', timeout=10000)
    page.wait_for_function("() => window.TankStore.bots.some(b => b.name === '云端AI·E2E')", timeout=8000)
    page.wait_for_timeout(300)
    saved = [b for b in api_state()['bots'] if b['name'] == '云端AI·E2E']
    check('保存的 AI 已写入服务器', len(saved) == 1 and saved[0]['elo'] == 1200, saved and saved[0]['id'])
    check('上传的 AI 被记为「我的」', page.evaluate("(id) => window.TankStore.isMine(id)", saved[0]['id']) is True)
    check('新上传 AI 初始无天梯得分（soloScore / meleeScore = null）',
          saved[0].get('soloScore') is None and saved[0].get('meleeScore') is None, (saved[0].get('soloScore'), saved[0].get('meleeScore')))
    r1 = page.evaluate(ROSTER_JS)
    check('上传后右侧 5 名：前 4 只读 + 第 5 名我的模型可编辑',
          r1['count'] == 5 and r1['locks'] == 4 and r1['editIdx'] == [4] and r1['mineIdx'] == [4] and r1['slot'] == 0 and r1['badge'].strip() == '5 / 5', r1)
    page.screenshot(path='tests/shots/14_remote_library.png')

    # 另一个访客（全新浏览器上下文）能看到同一个 AI，但不会被标成「我的」，也不能改
    ctx2 = browser.new_context(viewport={'width': 1440, 'height': 960})
    p2 = ctx2.new_page()
    p2.goto(BASE + '/?api=same', wait_until='load')
    p2.wait_for_function("() => window.TankStore && window.TankStore.ready && window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 4", timeout=15000)
    p2.wait_for_function("() => window.TankStore.bots.some(b => b.name === '云端AI·E2E')", timeout=8000)
    p2.wait_for_timeout(400)
    p2.click('.tab[data-tab="library"]')
    p2.wait_for_timeout(200)
    card2 = p2.locator('#libraryGrid .bot-card', has_text='云端AI·E2E').first
    check('第二个访客看到共享代码库里的 AI', card2.count() == 1)
    check('第二个访客看到的是「玩家」而非「我的」，只有「查看代码」',
          '玩家' in card2.inner_text() and '我的' not in card2.inner_text() and [x.strip() for x in card2.locator('.bot-actions button').all_inner_texts()] == ['查看代码'],
          card2.inner_text().replace('\n', ' ')[:60])
    check('第二个访客 isMine=false', p2.evaluate("(id) => window.TankStore.isMine(id)", saved[0]['id']) is False)
    r2 = p2.evaluate(ROSTER_JS)
    check('第二个访客右侧仍只有前 4 只读 + 上传位（不能改别人的模型）',
          r2['count'] == 4 and r2['locks'] == 4 and r2['editIdx'] == [] and r2['slot'] == 1, r2)
    ctx2.close()

    # 刷新页面后仍然存在（来自服务器）
    page.reload(wait_until='load')
    page.wait_for_function("() => window.TankStore && window.TankStore.ready && window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 5", timeout=15000)
    page.wait_for_timeout(500)
    check('刷新后仍为云端模式', page.inner_text('#modeText') == '云端联机')
    check('刷新后仍能看到服务器上的 AI', page.evaluate("() => window.TankStore.bots.some(b => b.name === '云端AI·E2E')"))
    r3 = page.evaluate(ROSTER_JS)
    check('刷新后右侧第 5 名仍是我的模型且唯一可编辑',
          r3['count'] == 5 and r3['locks'] == 4 and r3['editIdx'] == [4] and r3['names'][4] == '云端AI·E2E', r3)

    # 天梯赛走服务器结算（前 4 + 我的新 AI：单人赛 10 场 + 混战 5 场，各占 50%）
    page.click('.tab[data-tab="ladder"]')
    before = {b['id']: b['elo'] for b in api_state()['bots']}
    base_games = sum(b['wins'] + b['draws'] + b['losses'] for b in api_state()['bots'])
    page.click('#btnLadder')
    page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === true", timeout=10000)
    page.wait_for_timeout(200)
    lad_info = page.evaluate("""() => { const l = window.__arena.ladder; return {
        n: l.bots.length, total: l.total, names: l.bots.map(b => b.name),
        solo: l.games.filter(g => g.kind === 'solo').length,
        melee: l.games.filter(g => g.kind === 'melee').length }; }""")
    check('共享模式天梯赛 = 当前前 4 + 我上传的 AI（5 名：单人赛 10 场 + 混战 5 场）',
          lad_info['n'] == 5 and lad_info['total'] == 15 and lad_info['solo'] == 10 and lad_info['melee'] == 5 and
          lad_info['names'][4] == '云端AI·E2E', lad_info)
    page.wait_for_function("() => window.__arena.ladder && window.__arena.ladder.active === false", timeout=240000)
    page.wait_for_selector('#ladderDoneModal:not(.hidden)', timeout=5000)
    done = page.evaluate("""() => ({
      title: document.querySelector('#ladderDoneTitle').innerText.trim(),
      status: document.querySelector('#ladderDoneStatus').innerText,
      rows: [...document.querySelectorAll('#ladderDoneBody tbody tr')].map(tr => [...tr.querySelectorAll('td')].map(td => td.innerText.trim())),
      savedLabel: document.querySelector('#ladderResult').innerText.slice(0, 120)
    })""")
    check('天梯赛结束后弹出本轮成绩弹窗（5 名模型明细）', '本轮成绩' in done['title'] and len(done['rows']) == 5, (done['title'], len(done['rows'])))
    check('弹窗提示成绩已写入云端排行榜', '云端排行榜' in done['status'] and '写入' in done['status'], done['status'][:60])
    page.wait_for_timeout(500)
    after_state = api_state()
    after = {b['id']: b['elo'] for b in after_state['bots']}
    games = sum(b['wins'] + b['draws'] + b['losses'] for b in after_state['bots'])
    check('服务器 ELO 已被天梯赛（单人赛）更新', before != after, f"{sum(before.values()):.1f} -> {sum(after.values()):.1f}")
    check('服务器 ELO 总和守恒', abs(sum(before.values()) - sum(after.values())) < 1.0)
    check('服务器记录了已赛场次（单人赛单循环新增 20 条）', games - base_games == 20, games - base_games)
    check('页面 ELO 与服务器一致', abs(sum(b['elo'] for b in page.evaluate("() => window.TankStore.bots")) - sum(after.values())) < 0.01)
    by_name = {b['name']: b for b in after_state['bots']}
    check('服务器写回了 5 名参赛者的单人赛 / 混战得分',
          all(isinstance(by_name[n].get('soloScore'), (int, float)) and isinstance(by_name[n].get('meleeScore'), (int, float)) and
              0 <= by_name[n]['soloScore'] <= 100 and 0 <= by_name[n]['meleeScore'] <= 100 for n in lad_info['names']),
          {n: (by_name[n].get('soloScore'), by_name[n].get('meleeScore')) for n in lad_info['names'] if n in by_name})
    check('我上传的 AI 的天梯得分已写入服务器',
          isinstance(by_name.get('云端AI·E2E', {}).get('soloScore'), (int, float)) and isinstance(by_name.get('云端AI·E2E', {}).get('meleeScore'), (int, float)),
          (by_name.get('云端AI·E2E', {}).get('soloScore'), by_name.get('云端AI·E2E', {}).get('meleeScore')))
    page_vals = page.evaluate("() => { const m = {}; window.TankStore.bots.forEach(b => { m[b.name] = [b.soloScore, b.meleeScore]; }); return m; }")
    check('页面得分与服务器一致', all(page_vals[n] == [by_name[n]['soloScore'], by_name[n]['meleeScore']] for n in lad_info['names'] if n in by_name), page_vals)
    check('已写入云端时排行榜数据保留（/api/state 刷新后仍有得分）',
          all(isinstance(x.get('soloScore'), (int, float)) for x in api_state()['bots'] if x['name'] in lad_info['names']))
    page.screenshot(path='tests/shots/15_remote_ladder.png')

    check('无页面异常', len(errs) == 0, errs[:3])
    browser.close()

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
