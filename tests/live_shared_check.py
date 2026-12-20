# -*- coding: utf-8 -*-
"""线上共享后端验证（新交互）：
  1. GitHub Pages 载入后不自动开战，右侧 = 历史前 4 只读 + 上传位；
  2. 能连上共享后端（云端联机，超时放宽 + 自动重试）；
  3. 界面上传的模型写入云端（/api/state 可查），刷新 / 新访客仍可见，且只有本次上传可编辑；
  4. 排行榜表头、种子基准分、跨域写探测（无副作用）。
用法： python tests/live_shared_check.py [url]"""
import sys, json, urllib.request
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'https://weidongmd.github.io/tank-arena/'
API = 'https://tank-arena-16418.app.workbuddy.host/api/'
SC = '7IW5WGPLRM'
TEST_NAME = '线上自检样本'
TEST_AUTHOR = 'selfcheck'
TEST_CODE = ('function think(state, memory) {\n'
             '  const me = state.me, foe = state.enemy;\n'
             '  return { move: 0.5, turn: foe ? Math.max(-1, Math.min(1, (foe.x - me.x) / 200)) : 0, fire: !!foe };\n'
             '}\n')
fails = []


def check(name, cond, detail=''):
    print(('  PASS ' if cond else '  FAIL ') + name + (('  -> ' + str(detail)) if detail != '' else ''))
    if not cond:
        fails.append(name)


def api_state():
    req = urllib.request.Request(API + 'state?sharecode=' + SC, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode('utf-8'))


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 960})
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto(URL, wait_until='load')
    # 载入后：战场就绪但不自动开战，右侧前 4 只读
    page.wait_for_function("() => window.TankStore && window.TankStore.ready && document.querySelectorAll('#rosterList .roster-item').length >= 4", timeout=45000)
    page.wait_for_timeout(800)
    init = page.evaluate("""() => ({
      running: window.__arena.running, starting: window.__arena.starting,
      hasState: !!window.__arena.state, overlayHidden: document.querySelector('#overlay').classList.contains('hidden'),
      btnText: document.querySelector('#btnStartText').innerText,
      mode: window.TankStore.mode, modeText: document.querySelector('#modeText').innerText,
      roster: [...document.querySelectorAll('#rosterList .roster-item')].map(e => ({
        name: (e.querySelector('.roster-name') || {}).innerText || '',
        role: ((e.querySelector('.roster-title .badge') || {}).innerText || '').trim(),
        lock: !!e.querySelector('.roster-lock'),
        edit: !!e.querySelector('button[data-act="edit"]')
      })),
      slot: document.querySelectorAll('#rosterList .roster-slot').length,
      badge: (document.querySelector('#rosterCount') || {}).innerText || '',
      top4: window.TankStore.sorted().slice(0, 4).map(b => b.name)
    })""")
    check('线上载入后不自动开战（running=false、overlay 隐藏、按钮「开始对战」）',
          init['running'] is False and init['starting'] is False and init['overlayHidden'] and init['hasState'] and init['btnText'] == '开始对战', init['running'])
    check('线上自动连上共享后端（云端联机）', init['mode'] == 'remote' and init['modeText'] == '云端联机', (init['mode'], init['modeText']))

    # 等前 4 渲染出来（连上后端后 renderLibrary 重绘）
    page.wait_for_function("() => window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 4", timeout=30000)
    page.wait_for_timeout(500)
    r0 = page.evaluate("""() => ({
      names: [...document.querySelectorAll('#rosterList .roster-name')].map(e => e.innerText.trim()),
      roles: [...document.querySelectorAll('#rosterList .roster-item .roster-title .badge')].map(e => e.innerText.trim()),
      locks: document.querySelectorAll('#rosterList .roster-lock').length,
      edits: document.querySelectorAll('#rosterList button[data-act="edit"]').length,
      slot: document.querySelectorAll('#rosterList .roster-slot').length,
      badge: document.querySelector('#rosterCount').innerText.trim(),
      top4: window.TankStore.sorted().slice(0, 4).map(b => b.name)
    })""")
    check('右侧初始 4 名 = 历史排行前 4，全部只读',
          r0['names'] == r0['top4'] and r0['locks'] == 4 and r0['edits'] == 0 and all('只读' in x for x in r0['roles']), r0['names'])
    check('右侧底部有上传位（4 / 5）', r0['slot'] == 1 and r0['badge'] == '4 / 5', (r0['slot'], r0['badge']))

    bots = api_state()['bots']
    check('共享后端代码库含 7 个种子', len(bots) >= 7, len(bots))
    check('种子带基准单人赛 / 混战得分', all(isinstance(x.get('soloScore'), (int, float)) and isinstance(x.get('meleeScore'), (int, float))
                                     for x in bots if x.get('builtin') and x['name'] in ('战术家·智谋', '狙击手·预判', '猎手·截击', '铁壁·哨兵', '幽灵·绕后', '莽夫·冲锋', '摇摆舞者')),
          [(x['name'], x.get('soloScore'), x.get('meleeScore')) for x in bots[:2]])

    page.click('.tab[data-tab="ladder"]')
    page.wait_for_timeout(300)
    check('天梯榜固定 8 行（TOP7 + 第 8 上传位）', page.locator('#ladderBody tr').count() == 8, page.locator('#ladderBody tr').count())
    check('第 8 行是上传位且仅 1 行', page.locator('#ladderBody tr.ladder-upload-row').count() == 1)
    check('初始没有把别人的 AI 标成我的', page.locator('#ladderBody tr.mine').count() == 0)
    hdr = page.locator('.ladder-table thead th').all_inner_texts()
    check('表头含 单人赛得分 / 混战得分 / 总分', hdr == ['#', 'AI 名称', '作者 / 模型', '单人赛得分', '混战得分', '总分', '操作'], hdr)

    # 界面真实上传：写入云端并持久化
    page.click('#btnAddTank')
    page.wait_for_selector('#editorModal:not(.hidden)', timeout=5000)
    check('上传弹窗标题为「上传你的 AI 模型」', page.locator('#modalTitle').inner_text().strip() == '上传你的 AI 模型', page.locator('#modalTitle').inner_text())
    page.fill('#modalName', TEST_NAME)
    page.fill('#modalAuthor', TEST_AUTHOR)
    page.fill('#modalCode', TEST_CODE)
    page.click('#modalApply')
    page.wait_for_selector('#editorModal', state='hidden', timeout=15000)
    page.wait_for_function("() => window.TankStore.bots.some(b => b.name === %s)" % json.dumps(TEST_NAME), timeout=15000)
    page.wait_for_timeout(500)
    up = page.evaluate("""() => {
      const b = window.TankStore.bots.find(x => x.name === '线上自检样本');
      return { id: b ? b.id : '', mine: b ? window.TankStore.isMine(b.id) : false, solo: b ? b.soloScore : 'x', melee: b ? b.meleeScore : 'x',
        mode: window.TankStore.mode,
        names: [...document.querySelectorAll('#rosterList .roster-name')].map(e => e.innerText.trim()),
        roles: [...document.querySelectorAll('#rosterList .roster-item .roster-title .badge')].map(e => e.innerText.trim()),
        edits: document.querySelectorAll('#rosterList button[data-act="edit"]').length,
        locks: document.querySelectorAll('#rosterList .roster-lock').length,
        badge: document.querySelector('#rosterCount').innerText.trim(),
        btnAdd: document.querySelector('#btnAddTank').innerText.trim() };
    }""")
    check('界面上传成功并成为「我的」本次上传模型', up['id'] and up['mine'] and up['mode'] == 'remote', up['id'])
    check('上传的模型已写入云端 /api/state（含作者与代码）', any(x['name'] == TEST_NAME and x.get('author') == TEST_AUTHOR and 'think' in x.get('code', '') for x in api_state()['bots']),
          [x['name'] for x in api_state()['bots'] if x['name'] == TEST_NAME])
    check('云端保存的新模型初始无天梯得分', up['solo'] is None and up['melee'] is None, (up['solo'], up['melee']))
    check('上传后右侧 5 名：前 4 只读 + 本次上传可编辑',
          len(up['names']) == 5 and up['names'][:4] == r0['top4'] and up['names'][4] == TEST_NAME and up['locks'] == 4 and up['edits'] == 1 and up['badge'] == '5 / 5', up['names'])
    check('第 5 名徽标「本次上传 · 可编辑」、按钮变「替换本次上传」', '本次上传' in up['roles'][4] and '可编辑' in up['roles'][4] and '替换本次上传' in up['btnAdd'], (up['roles'][4], up['btnAdd']))
    page.screenshot(path='tests/shots/shared_02_uploaded.png')

    # 第二个访客（全新上下文）：看到同一个 AI，不是「我的」，右侧仍只有前 4 + 上传位
    ctx2 = b.new_context(viewport={'width': 1440, 'height': 960})
    p2 = ctx2.new_page()
    p2.goto(URL, wait_until='load')
    p2.wait_for_function("() => window.TankStore && window.TankStore.ready && window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 4", timeout=45000)
    p2.wait_for_function("() => window.TankStore.bots.some(b => b.name === %s)" % json.dumps(TEST_NAME), timeout=20000)
    p2.click('.tab[data-tab="library"]')
    p2.wait_for_timeout(500)
    card2 = p2.locator('#libraryGrid .bot-card', has_text=TEST_NAME).first
    vis = {
        'card': card2.count() == 1,
        'text': card2.inner_text().replace('\n', ' ')[:80] if card2.count() == 1 else '',
        'btns': [x.strip() for x in card2.locator('.bot-actions button').all_inner_texts()] if card2.count() == 1 else [],
        'isMine': p2.evaluate("() => { const b = window.TankStore.bots.find(x => x.name === '线上自检样本'); return b ? window.TankStore.isMine(b.id) : null; }"),
        'rosterN': p2.locator('#rosterList .roster-item').count(),
        'slot': p2.locator('#rosterList .roster-slot').count(),
        'edits': p2.locator('#rosterList button[data-act="edit"]').count()
    }
    check('新访客看到云端保存的模型（标「玩家」不是「我的」，只有「查看代码」）',
          vis['card'] and '玩家' in vis['text'] and '我的' not in vis['text'] and vis['btns'] == ['查看代码'] and vis['isMine'] is False, vis)
    check('新访客右侧仍为前 4 只读 + 上传位（不能改别人的）', vis['rosterN'] == 4 and vis['slot'] == 1 and vis['edits'] == 0, (vis['rosterN'], vis['slot'], vis['edits']))
    ctx2.close()

    # 刷新后仍存在（来自云端）
    page.reload(wait_until='load')
    page.wait_for_function("() => window.TankStore && window.TankStore.ready && window.TankStore.mode === 'remote' && document.querySelectorAll('#rosterList .roster-item').length >= 5", timeout=45000)
    page.wait_for_timeout(500)
    again = page.evaluate("""() => ({
      mode: window.TankStore.mode,
      has: window.TankStore.bots.some(b => b.name === '线上自检样本'),
      fifth: (document.querySelectorAll('#rosterList .roster-item')[4] || {}).innerText || '',
      lock4: document.querySelectorAll('#rosterList .roster-lock').length,
      edits: document.querySelectorAll('#rosterList button[data-act="edit"]').length
    })""")
    check('刷新后仍为云端联机且能看到云端保存的模型', again['mode'] == 'remote' and again['has'], again['mode'])
    check('刷新后右侧第 5 名仍是本次上传（可编辑），前 4 只读', '本次上传' in again['fifth'] and again['lock4'] == 4 and again['edits'] == 1, (again['fifth'].replace('\n', ' ')[:40], again['lock4'], again['edits']))

    # 无副作用的跨域写探测
    probe = page.evaluate("""async () => {
      const r = await fetch('https://tank-arena-16418.app.workbuddy.host/api/matches?sharecode=7IW5WGPLRM', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({a: '__probe__', b: '__probe2__', scoreA: 1})
      });
      return { status: r.status, text: await r.text() };
    }""")
    check('跨域 POST /api/matches 可达（404 预期）', probe['status'] == 404 and 'error' in probe['text'], probe)
    probe2 = page.evaluate("""async () => {
      const r = await fetch('https://tank-arena-16418.app.workbuddy.host/api/ladder?sharecode=7IW5WGPLRM', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ updates: [] })
      });
      return { status: r.status, text: await r.text() };
    }""")
    check('跨域 POST /api/ladder 已上线（空 updates 返回 400 且不改数据）', probe2['status'] == 400 and 'error' in probe2['text'], probe2)
    check('页面无 JS 异常', len(errs) == 0, errs[:3])
    page.screenshot(path='tests/shots/shared_01_live.png')
    b.close()

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
