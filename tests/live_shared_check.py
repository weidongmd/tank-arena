# -*- coding: utf-8 -*-
"""线上共享后端验证：GitHub Pages 是否连上共享后端、是否渲染 TOP7+第8席、跨域写路径是否可达。
用法： python tests/live_shared_check.py [url]"""
import sys, json
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'https://weidongmd.github.io/tank-arena/'
API = 'https://tank-arena-16418.app.workbuddy.host/api/'
SC = '7IW5WGPLRM'
fails = []


def check(name, cond, detail=''):
    print(('  PASS ' if cond else '  FAIL ') + name + (('  -> ' + str(detail)) if detail != '' else ''))
    if not cond:
        fails.append(name)


with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 960})
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.goto(URL, wait_until='load')
    page.wait_for_function("() => window.__arena && window.__arena.state && window.__arena.running", timeout=15000)
    page.wait_for_timeout(1200)

    check('线上自动进入云端联机模式', page.evaluate("() => window.TankStore.mode") == 'remote',
          page.evaluate("() => window.TankStore.mode") + ' / ' + page.inner_text('#modeText'))
    bots = page.evaluate("() => window.TankStore.bots.map(b => ({name: b.name, elo: b.elo, solo: b.soloScore, melee: b.meleeScore}))")
    check('代码库来自共享后端（含 7 个种子）', len(bots) >= 7, len(bots))
    check('种子带基准单人赛 / 混战得分', all(isinstance(x['solo'], (int, float)) and isinstance(x['melee'], (int, float))
                                     for x in bots if x['name'] in ('战术家·智谋', '狙击手·预判', '猎手·截击', '铁壁·哨兵', '幽灵·绕后', '莽夫·冲锋', '摇摆舞者')),
          [(x['name'], x['solo'], x['melee']) for x in bots[:2]])

    page.click('.tab[data-tab="ladder"]')
    page.wait_for_timeout(300)
    check('天梯榜固定 8 行（TOP7 + 第 8 席）', page.locator('#ladderBody tr').count() == 8, page.locator('#ladderBody tr').count())
    check('第 8 行是上传位', page.locator('#ladderBody tr.ladder-upload-row').count() == 1)
    check('没有把别人的 AI 标成我的', page.locator('#ladderBody tr.mine').count() == 0)
    hdr = page.locator('.ladder-table thead th').all_inner_texts()
    check('表头含 单人赛得分 / 混战得分 / 总分', hdr == ['#', 'AI 名称', '作者 / 模型', '单人赛得分', '混战得分', '总分', '操作'], hdr)

    # 无副作用的跨域写探测：不存在的对局 -> 404 JSON，说明 CORS 预检 + POST 走通且不改数据
    probe = page.evaluate("""async () => {
      const r = await fetch('https://tank-arena-16418.app.workbuddy.host/api/matches?sharecode=7IW5WGPLRM', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({a: '__probe__', b: '__probe2__', scoreA: 1})
      });
      return { status: r.status, text: await r.text() };
    }""")
    check('跨域 POST 写路径可达（404 预期）', probe['status'] == 404 and 'error' in probe['text'], probe)
    probe2 = page.evaluate("""async () => {
      const r = await fetch('https://tank-arena-16418.app.workbuddy.host/api/ladder?sharecode=7IW5WGPLRM', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ updates: [] })
      });
      return { status: r.status, text: await r.text() };
    }""")
    check('跨域 /api/ladder 已上线（空 updates 返回 400 且不改数据）', probe2['status'] == 400 and 'error' in probe2['text'], probe2)
    check('页面无 JS 异常', len(errs) == 0, errs[:3])
    page.screenshot(path='tests/shots/shared_01_live.png')
    b.close()

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
