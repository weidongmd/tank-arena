# -*- coding: utf-8 -*-
"""server.js 接口测试（Python 标准库，无第三方依赖）。用法： python tests/server_test.py [base_url]"""
import sys, json, urllib.request, urllib.error

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8788'
TOKEN = 'test-admin'
fails = []


def req(method, path, body=None, headers=None):
    data = json.dumps(body).encode('utf-8') if body is not None else None
    h = {'Accept': 'application/json'}
    if data is not None:
        h['Content-Type'] = 'application/json'
    if headers:
        h.update(headers)
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            raw = resp.read()
            ct = resp.headers.get('Content-Type', '')
            return resp.status, (json.loads(raw.decode('utf-8')) if 'json' in ct and raw else raw.decode('utf-8', 'replace')), ct
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw.decode('utf-8')), e.headers.get('Content-Type', '')
        except Exception:
            return e.code, raw.decode('utf-8', 'replace'), e.headers.get('Content-Type', '')


def check(name, cond, detail=''):
    print(('  PASS ' if cond else '  FAIL ') + name + (('  -> ' + str(detail)) if detail != '' else ''))
    if not cond:
        fails.append(name)


# 1. 初始状态：内置 5 个示例
st, data, _ = req('GET', '/api/state')
check('GET /api/state 200', st == 200 and isinstance(data, dict), st)
bots = data.get('bots', [])
check('内置示例已播种（≥5）', len(bots) >= 5, [b['id'] for b in bots])
check('每个 bot 字段完整', all(k in bots[0] for k in ('id', 'name', 'author', 'code', 'elo', 'wins', 'losses', 'draws', 'soloScore', 'meleeScore')))
seeds = [b for b in bots if b.get('builtin')]
check('内置种子带基准单人赛 / 混战得分（0–100）',
      len(seeds) == 7 and all(isinstance(b.get('soloScore'), (int, float)) and isinstance(b.get('meleeScore'), (int, float)) and
                              0 <= b['soloScore'] <= 100 and 0 <= b['meleeScore'] <= 100 for b in seeds),
      [(b['name'], b.get('soloScore'), b.get('meleeScore')) for b in seeds])

# 2. 提交新 AI
code = 'function think(state, memory) {\n  return { move: 1, turn: 0, fire: state.tick % 30 === 0 };\n}'
st, data, _ = req('POST', '/api/bots', {'name': '云端测试', 'author': 'tester', 'code': code})
bot = data.get('bot') if isinstance(data, dict) else None
check('POST /api/bots 200 并返回新 bot', st == 200 and bot and bot.get('id'), st)
check('新 bot 初始 ELO 1200', bot and bot['elo'] == 1200, bot and bot['elo'])
bid = bot['id']

# 3. 同作者同 id 更新
st, data, _ = req('POST', '/api/bots', {'id': bid, 'name': '云端测试', 'author': 'tester', 'code': code + '\n// v2'})
check('同作者同 id 覆盖更新', st == 200 and data['bot']['id'] == bid and '// v2' in data['bot']['code'], st)

# 4. 别人不能覆盖
st, data, _ = req('POST', '/api/bots', {'id': bid, 'name': '盗版', 'author': 'hacker', 'code': code})
check('不同作者同 id 不会覆盖原 bot', st == 200 and data['bot']['id'] != bid and '盗版' in data['bot']['name'], data.get('bot', {}).get('id'))

# 5. 空代码 / 非法 JSON / 超长代码
st, data, _ = req('POST', '/api/bots', {'name': 'x', 'author': 'y', 'code': '   '})
check('空代码 400', st == 400, st)
st, data, _ = req('POST', '/api/bots', {'name': 'x', 'author': 'y', 'code': 'a' * 70000})
check('超长代码 413', st == 413, st)
r = urllib.request.Request(BASE + '/api/bots', data=b'{bad json', method='POST', headers={'Content-Type': 'application/json'})
try:
    urllib.request.urlopen(r, timeout=5)
    check('非法 JSON 400', False)
except urllib.error.HTTPError as e:
    check('非法 JSON 400', e.code == 400, e.code)

# 6. 上报对局
before = {b['id']: (b['elo'], b['wins'], b['losses']) for b in req('GET', '/api/state')[1]['bots']}
st, data, _ = req('POST', '/api/matches', {'a': bid, 'b': 'sample-rush', 'scoreA': 1})
after = {b['id']: (b['elo'], b['wins'], b['losses']) for b in data['bots']}
check('POST /api/matches 200', st == 200)
check('胜者加分 / 负者扣分且零和', after[bid][0] > before[bid][0] and after['sample-rush'][0] < before['sample-rush'][0] and abs(after[bid][0] + after['sample-rush'][0] - before[bid][0] - before['sample-rush'][0]) < 0.01,
      f"{before[bid][0]}->{after[bid][0]}, {before['sample-rush'][0]}->{after['sample-rush'][0]}")
check('胜负场累计', after[bid][1] == before[bid][1] + 1 and after['sample-rush'][2] == before['sample-rush'][2] + 1)
st, data, _ = req('POST', '/api/matches', {'a': bid, 'b': 'sample-rush', 'scoreA': 0.5})
mid = {b['id']: b['elo'] for b in data['bots']}
check('平局结算（双方均得 0.5 分）', st == 200 and abs(mid[bid] + mid['sample-rush'] - after[bid][0] - after['sample-rush'][0]) < 0.01)
st, data, _ = req('POST', '/api/matches', {'a': bid, 'b': 'no-such-bot', 'scoreA': 1})
check('不存在的对手 404', st == 404, st)

# 6b. 天梯得分上报（单人赛 + 混战，各 0–100）
st, data, _ = req('POST', '/api/ladder', {'updates': [
    {'id': 'sample-juke', 'solo': 87.5, 'melee': 64},
    {'id': bid, 'solo': 50, 'melee': 40}
]})
after2 = {b['id']: b for b in (data.get('bots') or [])}
check('POST /api/ladder 200 并写回 2 个 AI 的得分',
      st == 200 and after2['sample-juke']['soloScore'] == 87.5 and after2['sample-juke']['meleeScore'] == 64 and
      after2[bid]['soloScore'] == 50 and after2[bid]['meleeScore'] == 40, st)
persist = {b['id']: b for b in req('GET', '/api/state')[1]['bots']}
check('天梯得分已持久化（GET /api/state 一致）', persist['sample-juke']['soloScore'] == 87.5 and persist[bid]['meleeScore'] == 40)
st, data, _ = req('POST', '/api/bots', {'name': '空白新兵', 'author': 'tester', 'code': code})
newbie = {b['id']: b for b in data['bots']}[data['bot']['id']]
check('新上传 AI 的 soloScore / meleeScore 初始为 null', newbie.get('soloScore') is None and newbie.get('meleeScore') is None, newbie.get('soloScore'))
st, data, _ = req('POST', '/api/ladder', {'updates': [{'id': 'sample-juke', 'solo': 999, 'melee': 12.34}, {'id': 'nope', 'solo': 1, 'melee': 1}]})
juke = {b['id']: b for b in data['bots']}['sample-juke']
check('solo>100 钳到 100、melee 保留一位小数、未知 id 忽略', st == 200 and juke['soloScore'] == 100 and juke['meleeScore'] == 12.3, juke)
st, data, _ = req('POST', '/api/ladder', {'updates': [{'id': 'sample-juke', 'solo': 80, 'melee': -5}]})
check('负分 / 缺项被跳过，无有效成绩返回 400', st == 400, st)
st, data, _ = req('POST', '/api/ladder', {'updates': []})
check('空 updates 返回 400', st == 400, st)
check('无效上报未改动原得分', {b['id']: b for b in req('GET', '/api/state')[1]['bots']}['sample-juke']['soloScore'] == 100)

# 7. 删除：无令牌 403，有令牌 200
st, _, _ = req('DELETE', '/api/bots/' + bid)
check('无令牌删除 403', st == 403, st)
st, data, _ = req('DELETE', '/api/bots/' + bid, headers={'X-Admin-Token': TOKEN})
check('管理员令牌删除 200', st == 200 and all(b['id'] != bid for b in data['bots']), st)
st, _, _ = req('DELETE', '/api/bots/sample-rush', headers={'X-Admin-Token': TOKEN})
check('内置示例不可删除 400', st == 400, st)

# 8. 静态资源与防护
st, body, ct = req('GET', '/')
check('GET / 返回 index.html', st == 200 and 'text/html' in ct and 'TANK' in body, ct)
st, body, ct = req('GET', '/js/engine.js')
check('GET /js/engine.js 返回 JS', st == 200 and 'javascript' in ct, ct)
for p in ['/data/state.json', '/server.js', '/tests/sim.js', '/.workbuddy/x', '/README.md']:
    st, _, _ = req('GET', p)
    check('禁止访问 ' + p + ' (403)', st == 403, st)
st, _, _ = req('GET', '/..%2f..%2fwindows/win.ini')
check('路径穿越被拒绝', st in (400, 403, 404), st)
st, _, _ = req('GET', '/api/nope')
check('未知接口 404 JSON', st == 404, st)

print('\n' + ('全部通过' if not fails else '失败项：' + str(fails)))
sys.exit(0 if not fails else 1)
