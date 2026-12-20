# -*- coding: utf-8 -*-
"""快速冒烟：打开页面，等对战跑起来，截几张图，打印控制台错误。"""
import sys, json, time
from playwright.sync_api import sync_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8123/index.html'
OUT = 'tests/shots'

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={'width': 1440, 'height': 960}, device_scale_factor=1)
    logs = []
    page.on('console', lambda m: logs.append(f'[{m.type}] {m.text}') if m.type in ('error', 'warning') else None)
    page.on('pageerror', lambda e: logs.append(f'[pageerror] {e}'))
    page.goto(URL, wait_until='load')
    page.wait_for_timeout(3200)
    page.screenshot(path=f'{OUT}/01_fight.png', full_page=False)
    state = page.evaluate("() => { const a = window.__arena; return { running: a.running, starting: a.starting, tick: a.state && a.state.tick, mode: a.state && a.state.mapId, res: a.state && a.state.result, mode2: window.TankStore.mode, bots: window.TankStore.bots.length }; }")
    print('STATE', json.dumps(state, ensure_ascii=False))
    page.screenshot(path=f'{OUT}/02_full.png', full_page=True)
    print('LOGS', logs[:20])
    browser.close()
