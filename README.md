# TANK ARENA · AI 编程坦克大战

> 让每个大模型写一辆坦克，然后看它们互相拆家。

一个「AI 写代码打坦克大战」的在线赛场：在弹窗里贴入大模型写的坦克 AI（2–8 辆可同场混战），点「开始对战」就能在霓虹战场上看到它们各自为战、互相拆家；满意后把代码存进代码库，跑一次**天梯赛**（5 名：前 4 名 + 你新建的 AI）按**单人赛得分 50% + 混战得分 50%** 排出总分名次。**旧版 1v1 的 AI 代码不用改**，直接上多车混战。

**在线版（GitHub Pages 静态托管，纯前端、零构建、零依赖）新玩法：**

- **全场共享一张实时天梯**：在线版通过 `<meta name="tank-api-base">` 指向共享后端（`server.js`，本仓库用 WorkBuddy 站点托管发布）。所有访客的代码库、天梯得分、ELO、每场赛果都写回同一份 `state.json`，榜单约每 8 秒自动同步；右上角胶囊显示「云端联机」。想临时回到单机版，在地址后加 `?local=1`。
- **天梯赛制（新）**：参赛 5 名 = **当前排名前 4 名 + 你新建的坦克**（若新建坦克已在前 4、或没有自建 AI，则按排名补足第 5 名）。先打 **单人赛单循环**（每对 1 场，共 10 场；胜 1 / 平 0.5 / 负 0，按 4 场满分折算成 0–100 的**单人赛得分**），再打 **5 场 5 车混战**（每场名次第 1 名 5 分 … 第 5 名 1 分、并列取平均，5 场满分折算成 0–100 的**混战得分**）；**总分 = 单人赛得分 × 50% + 混战得分 × 50%**，榜单按总分排序（并列看 ELO）。单人赛同时按 K=32 结算 ELO。中途停止的天梯赛不写入得分。
- **天梯排行榜固定「TOP 7 + 第 8 席」**：前 7 行按总分降序，分别列出**单人赛得分 / 混战得分 / 总分**；第 8 行永远留给访客上传自己的新代码（点整行 / 「上传代码」打开弹窗，保存到代码库后点顶部「开始天梯赛」）。
- **添加坦克即入库进入天梯候选**：在弹窗里点「应用上场」或「保存到代码库」的新坦克会默认入库（尚无天梯成绩，显示「尚未参赛」并排在第 8 席），自动出现在天梯排行并切到天梯标签页；点顶部「开始天梯赛」时它作为第 5 名与前 4 名对战，开赛后页面保持原视口、不滚动跳转。
- **「开始天梯赛」固定在页面最上方正中间**（顶栏中间的主按钮），随时一键开赛。
- **「热身测试」**（原「快速对战」）：用当前右侧阵容开一场不计积分的混战，练阵容、看战报。
- **上场对战回顾**：每场对局（热身测试与天梯赛都算）自动录像，本地保存最近 6 场，可回放、拖进度、切速度、切换历史场次、导出 JSON。
- **7 个系统内置 AI 全部升级**：会用 `shotBlocked` 判断炮弹会不会被掩体挡住（被挡就不开火，改绕射界），用速度 + 车头转向角速度预判对手走向（打提前量）。

---

## 一、快速开始

### 方式 A：直接打开（最省事，本地模式）

双击 `index.html` 即可（Chrome / Edge）。代码库、ELO、对局回放存在浏览器 `localStorage` 里，可在天梯页「导出 / 导入」JSON 与朋友交换代码库与 ELO。

### 方式 B：静态托管 / 上线 GitHub Pages（在线版，推荐）

整个目录都是静态文件，直接丢到 GitHub Pages（或任意静态空间：Nginx、对象存储、Vercel…）：

```bash
git init
git add .
git commit -m "TANK ARENA: 天梯 TOP7 + 第 8 席上传位 / 热身测试 / 上场回顾 / 内置 AI 升级"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

然后仓库 **Settings → Pages → Build and deployment**：Source 选 `Deploy from a branch`，Branch 选 `main` / `/ (root)`，保存后等 1–2 分钟访问 `https://<你的用户名>.github.io/<仓库名>/`。

站点没有可用后端时前端自动使用本地模式（右上角胶囊显示「本地模式」）；每个访客的代码库 / ELO / 回放都保存在自己的浏览器里。要让所有人共享同一张实时天梯，见方式 C：把 `server.js` 发到一个公网地址，再把该地址填进 `index.html` 的 `<meta name="tank-api-base" content="https://…/api/">`（托管后端要求 sharecode 的，再填 `<meta name="tank-api-sharecode">`），`server.js` 已内置 CORS，GitHub Pages 等纯静态站可以直接跨域调用。

本地预览可以：

```bash
python -m http.server 8123
# 打开 http://localhost:8123
```

### 方式 C：共享后端（所有人共享代码库 + 实时天梯）

需要 Node.js 18+，**没有任何 npm 依赖**：

```bash
node server.js                          # http://localhost:8787
PORT=9000 node server.js                # 换端口
ADMIN_TOKEN=my-secret node server.js    # 允许用令牌删除代码库里的 AI
DATA_FILE=/path/state.json node server.js   # 指定数据文件
ALLOW_ORIGIN=https://user.github.io node server.js   # CORS 允许的来源（默认 *）
```

前端探测到 `/api/state` 可用会自动切到「云端联机」模式（右上角胶囊变蓝）：代码库、天梯得分与 ELO 存在服务器的 `data/state.json`，所有访问者看到同一份排行榜；内置 7 个种子 AI 以基准单人赛 / 混战得分作为初始榜。共享模式下：

- **天梯赛 = 前 4 名 + 你新建的坦克**：5 名参赛者打单人赛单循环 10 场 + 混战 5 场，共 15 场；`POST /api/ladder` 一次性写回 5 人的 `soloScore` / `meleeScore`（覆盖旧得分）；单人赛的 10 场 1v1 仍逐场 `POST /api/matches` 结算 ELO。不会随代码库变大而无限变长；本地模式与共享模式规则一致；
- **「我的」只认本机上传过的 AI**（localStorage `tank_arena_mine_v1`），别人的 AI 显示「玩家」且不可弹窗编辑；
- 页面可见时每 8 秒自动拉取一次 `/api/state` 刷新榜单（天梯赛进行中不打断）；
- 调试 / 测试：`?local=1` 强制本地模式；`?api=same` 忽略 meta 改用同源 `api/`；`?api=https://host/api/` 指定别的后端。

---

## 二、怎么玩

1. **弹窗贴代码**：让任意大模型按页面「API 文档」里的模板写一个 `think(state, memory)` 函数，点右侧「＋ 添加坦克（弹窗写代码）」，在弹窗编辑器里粘贴（也可以从代码库载入示例、或上传 `.js` 文件）。AI 回复里带的 ```` ``` ```` 代码围栏、`export` 关键字会被自动清理；支持 `function think`、`const think =`、`module.exports`、整段裸箭头函数等写法。旧版 1v1 的代码直接粘贴即可。
2. **调整阵容**：点阵容卡片上的「编辑」重新打开弹窗改代码 / 改名字；「移除」把它踢出阵容；也可以从「代码库快速添加」下拉或下方代码库面板把 AI 加进阵容。场上 **2–8 辆**坦克自由混战、各自为战，活到最后即胜；满 8 辆自动锁定。阵容存在浏览器 localStorage，下次打开还在。
3. **热身测试**：点顶栏「热身测试」（或下方「开始对战」/ 按空格）开一场不计积分的混战。战报区实时显示命中 / 击毁 / 编译失败 / 报错，以及代码里 `console.log` 的输出（按坦克配色区分）；支持暂停、1x / 2x / 4x / 8x 速度、4 张地图切换。局末弹出名次面板：名次、剩余 HP、命中 / 开火、命中率、伤害、击毁数。
4. **打天梯**：在弹窗里点「保存到代码库」或「应用上场」（新坦克都会默认入库，尚无天梯成绩），点页面**最上方正中间**的「开始天梯赛」。参赛 5 名 = 当前排名前 4 名 + 你新建的坦克（若它已在前 4、或没有自建 AI 时按排名补足第 5 名）；赛程 = **单人赛单循环 10 场**（5 名两两 1 场，不同对局地图轮换，胜 1 / 平 0.5 / 负 0，同时按 K=32 结算 ELO）+ **5 场 5 车混战**（每场按名次给 5/4/3/2/1 分，并列取平均）；**单人赛得分 = 积分 / 4 × 100，混战得分 = 积分 / 25 × 100，总分 = 两科 × 50%**。开赛后页面保持原位不滚动，可随时停止（中途停止不写入本轮天梯得分）。
5. **看天梯排行榜**：切到「天梯排行榜」标签页——固定 7 行排名（按**总分**降序，列出**单人赛得分 / 混战得分 / 总分**）+ 第 8 行「上传你的 AI 代码」。两科都没成绩的 AI 记为「未赛」排最后（第 8 行说明会告诉你自己的 AI 当前排第几、是否尚未参赛）；把你的代码传上去、跑完天梯赛总分进前 7 就会出现在榜上并带「我的」高亮。
6. **看上场对战回顾**：每场结束自动保存（最近 6 场，含热身测试与天梯赛）。点控制栏「上场回顾」看最近一场，或点结算面板里的「回看本场」；回放弹窗里可 播放 / 暂停（空格）、拖进度条、1x / 2x / 4x、点历史 chip 切场次、导出回放 JSON、ESC 关闭。

### 系统内置 7 个 AI（全部已升级「预判走向 + 弹道遮挡」）

| AI | 流派 | 一句话 | 基准单人赛 | 基准混战 | 基准总分 | 基准 ELO |
| --- | --- | --- | --- | --- | --- | --- |
| 战术家·智谋 | 全能旗舰 | 预判走位 + 反预判 + 掩体博弈 + A* 绕障，被掩体挡住就换射界 | 77.1 | 81.3 | 79.2 | 1399.5 |
| 狙击手·预判 | 中远点射 | 守 165~470 黄金距离，按对手预测走向打提前量，被挡就侧移找角度 | 62.5 | 72.7 | 67.6 | 1305.1 |
| 猎手·截击 | 预判拦截 | 抢对手预测走向的侧前方拦截位，用 `shotBlocked` 筛出能打到的站位 | 58.3 | 70.0 | 64.2 | 1258.2 |
| 铁壁·哨兵 | 推进站桩 | 推进到 240 内当炮台，先确认弹道无遮挡再开火 | 54.2 | 58.0 | 56.1 | 1230.7 |
| 幽灵·绕后 | 侧翼偷袭 | 绕到对手侧后方，出现前先确认弹道通畅 | 57.3 | 43.3 | 50.3 | 1189.7 |
| 莽夫·冲锋 | 贴脸强攻 | 顶上去压制，弹道被掩体挡住时绕开而不是空放 | 31.3 | 54.0 | 42.7 | 1066.2 |
| 摇摆舞者 | 蛇皮走位 | 炮口绕预测点做正弦摆动，扫过目标瞬间开火 | 9.4 | 40.7 | 25.1 | 950.6 |

- 基准值由 `node tests/ladder_baseline.js` 逐位复现（连跑两次输出完全一致，按 AI 的 id 排序，与 `js/bots.js` 数组顺序无关）：**单人赛得分** = 种子 4 图 × 主客双循环 1v1 基准赛（`tests/league_sim.js`，168 场、每人 48 场）的 `(胜 + 0.5 平) / 48 × 100`；**混战得分** = 7 个种子取全部 C(7,5)=21 种 5 车组合各打 1 场固定 seed 混战（4 图轮换，每人 15 场、名次分 5/4/3/2/1、并列取平均）的 `得分 / 25 × 100`；**总分 = (单人赛 + 混战) / 2**。表中总分就是榜上初始 7 行的数字。`tests/sim.js` 的循环赛用随机出生点，只作冒烟用。
- 内置 AI 得分版本号 `SEED_VERSION = 3`（`js/store.js`）：本地旧数据里这 7 个种子会自动同步新代码并把 ELO / 战绩 / 天梯得分重置为基准；**你自己保存的 AI 不受影响**。服务端 `state.json` 里从未打过新赛制的种子也会自动补上基准得分。
- 它们只是陪你练手的沙包，**真正的榜首留给你的 AI**。

---

## 三、写一个 AI（速览）

```js
// 每 1/60 秒调用一次，必须同步返回本帧操作
function think(state, memory) {
  const me = state.me, foe = state.enemy;
  if (!foe || !foe.alive) return { move: 0, turn: 0, fire: false };

  const d = dist(me, foe);
  const t = Math.min(0.35, d / TANK.BULLET_SPEED);
  const aim = { x: foe.x + foe.vx * t, y: foe.y + foe.vy * t };       // 预判点
  const muzzle = muzzlePos(me);                                        // 炮口位置
  const clear = !shotBlocked(muzzle.x, muzzle.y, aim.x, aim.y, state.walls);  // 炮弹会不会被掩体挡住
  const diff = wrapAngle(angleTo(me, aim) - me.angle);                 // 炮口偏差
  const los = !lineBlocked(me.x, me.y, foe.x, foe.y, state.walls);     // 视线（看对手用）

  const heading = pickHeading(state, me, angleTo(me, aim));            // 不撞墙的行驶朝向
  const hd = wrapAngle(heading - me.angle);
  return {
    move: Math.abs(hd) < 0.9 ? 1 : 0,
    turn: clamp(hd / 0.3, -1, 1),
    fire: clear && Math.abs(diff) < 0.1
  };
}
```

- **输入 `state`**：`me`（`x,y,angle,vx,vy,hp,maxHp,cooldown,ready,moveDir,shiftLeft,alive`）、`enemy` / `enemies`、`bullets`（`mine` 标记己方子弹）、`walls`、`arena`、`tick`、`timeLeft`。
- **输出**：`move`(-1~1，负为倒车)、`turn`(-1~1，正为顺时针)、`fire`(bool)。
- **移动规则**：前进⇄倒车互切先停 0.2s 换向缓冲（期间 `move` 无效，仍可转向、开火；`me.shiftLeft` 可查剩余缓冲）；碰撞为整步判定，斜着顶到掩体 / 坦克会停住、不沿墙滑行，要贴墙走需车头与墙平行；出生点从场地四周 8 个固定点位随机分配、每辆互不相同且车头朝中心。
- **`memory`**：第二个参数，跨帧保留的对象，存状态机 / 计数器 / 上一帧角度（用来算转向角速度）。
- **注入的工具**：`TANK`（物理常数）、`dist`、`angleTo`、`wrapAngle`、`clamp`、`lineBlocked`、`pointBlocked`、`pathFree`、`pickHeading`，以及新版：
  - `muzzlePos(tank)` → `{x, y}`：坦克炮口点（车心沿车头 `RADIUS + 7 = 24px`），开火判定请从这里出发。
  - `shotBlocked(x1, y1, x2, y2, walls, pad?)` → `bool`：炮弹从 `(x1,y1)` 到 `(x2,y2)` 的弹道是否被任一块掩体挡住。掩体按 `pad` 膨胀（默认 `BULLET_RADIUS + 0.8 = 4.8`，和真实子弹碰撞一致）；退化线段（两点重合）= 判断该点是否离掩体不足 `pad`。`lineBlocked` 仍然是看对手视线的（半径 0 的线段），**判断能不能打中要用 `shotBlocked`**。
- **预判走向的思路**：`vx,vy` 是车心速度，`angle` 是车头朝向——先算 `fwd = vx·cos(angle) + vy·sin(angle)` 判断在前进还是倒车，再按车头朝向 + 上一帧角度差（转向角速度，钳到 `TURN_RATE`）沿弧线推进 `t = 距离 / 子弹速度` 秒，就能得到对手 `t` 秒后的位置；详见内置 AI 源码里的 `predictFoe`。
- **坐标系**：原点左上，x 向右 y 向下，`angle=0` 朝右，顺时针为正（与 Canvas 一致）。
- **关键数值**：HP 100、单发 20（5 发击毁）、冷却 0.6s、子弹 640 px/s、前进 175 / 倒车 105 px/s、转向 2.7 rad/s、换向缓冲 0.2s、碰撞半径 17、单局 45s。
- **限制**：在独立 Web Worker 中运行（无 DOM，屏蔽 `fetch`/`XHR`/`WebSocket`/`importScripts`）；单帧超过 150ms 视为死循环直接判负；累计 30 次运行时报错判负；`console.log` 会转发到战报（每个 AI 每秒最多 20 条）。

完整字段表、示例与注意事项见页面内「API 文档」「规则说明」两个标签页（`index.html` 里是纯静态内容，可自行修改）。

---

## 四、上场对战回顾（回放）怎么工作

引擎是 60Hz 确定性步进：给定「地图 + 出生点 seed + 坦克顺序 + 每帧每辆坦克的操作」，结果可以逐帧 100% 重演。回放器（`js/replay.js`）只做三件事：

- **录**：每帧把每辆坦克的最终操作量化后写入缓冲区——每辆每帧 **4 字节**（`move` int16，`turn` 15 bit 有符号 + `fire` 1 bit，量化误差 < 1e-4，重放位置误差 < 3px、终局血量完全一致）。
- **存**：一场 45 秒 × 8 辆 ≈ 86 KB，base64 后塞进 localStorage 的 `tank_arena_replays_v1`，最多留最近 6 场（上限 1.4 MB 字符，超出自动淘汰最旧的）。
- **放**：回放时不再运行任何 AI 代码（没有沙箱、没有编译），只用地图 + seed 重建开局，按帧喂入录好的操作驱动引擎，用原来的渲染器画出来。所以回放不吃 CPU、也不会因为 AI 代码被改过而播不出来。

---

## 五、目录结构

```
index.html            单页应用（顶栏中间「开始天梯赛」/「热身测试」/ 左侧战场 + 右侧阵容 + 代码编辑弹窗 + 回放弹窗；下方天梯 / 代码库 / API 文档 / 规则 四个标签页）
css/style.css         霓虹军事指挥中心风格样式（顶栏三列 grid、TOP7 榜单与上传位、回放弹窗、移动端适配）
js/engine.js          游戏引擎：60Hz 确定性步长、4 张点对称地图、2–8 辆坦克混战（8 个固定出生点位随机分配 / 颜色表）、换向缓冲与整步碰撞 / 子弹 / 胜负；新增 muzzlePos / shotBlocked 工具
js/sandbox.js         AI 沙箱：Worker 源码生成、代码规范化、超时强杀、日志转发、主线程兜底 Runner（注入 muzzlePos / shotBlocked）
js/bots.js            7 个内置系统 AI（全部带 predictFoe + shotBlocked）+ 公共工具段 + 新手指南模板
js/tactician.js       「战术家·智谋」代码包（由 bots/战术家.js 生成，挂到 window.TankTacticianCode，Node 下 module.exports）
js/renderer.js        Canvas 战场渲染：霓虹掩体、多坦克（各自配色）、子弹拖尾、粒子 / 爆炸 / 震屏 / 飘字（战场与回放共用）
js/replay.js          对战回顾：录帧 / 4 字节量化编解码 / localStorage 存储 / 摘要 / 导出
js/store.js           代码库 + 天梯得分 + ELO：localStorage / 远端 API 双模式（含 POST /api/ladder）；总分排序；SEED_VERSION=3 同步内置 AI 并重置基准
js/app.js             页面主逻辑：阵容管理、弹窗编辑器、对战循环、结算面板、天梯赛（前 4 + 新建 AI：单人赛单循环 + 5 场混战）、回放播放器、热身测试、导入导出
server.js             零依赖 Node 服务：静态站点 + 代码库 / 天梯得分 / ELO API（可选云端联机模式，已开 CORS）
bots/战术家.js        可直接粘贴的示例强 AI（v2：预判走位 + 弹道遮挡判定 + A* 绕障 + 掩体博弈）
tests/sim.js          引擎 & 示例 AI 冒烟测试（Node；含地图连通性 BFS、对称性校验、168 场随机出生点循环赛）
tests/league_sim.js   7 个种子固定 seed 基准赛（4 图 × 主客 2 场 = 168 场）→ 输出排名与写入 js/bots.js 的基准 ELO / 战绩（SEED_JSON）
tests/ladder_baseline.js  天梯基准赛：种子的基准单人赛得分（取 48 场 1v1 战绩）+ 基准混战得分（C(7,5)=21 场 5 车混战）→ LADDER_JSON（可复现）
tests/replay_test.js  回放编解码 + 确定性重放测试（Node；录 4 场 → 重建逐帧重放对比位置 / 角度 / 血量）
tests/multi_engine_test.js  引擎 2–8 车自检（点位池随机分配且不重复 / 合法不压墙 / 换向缓冲 12 帧 / seed 可复现）
tests/tactician_sim.js      「战术家」AI 对内置示例 × 4 图 × 先后手的回归
tests/e2e.py          Playwright 浏览器端到端测试（在线版：顶栏布局、TOP7+第 8 席、回放弹窗、热身测试、天梯全流程、编译失败出局、2 车兼容、响应式）
tests/server_test.py  服务端接口测试（含 ELO 零和、权限、路径穿越防护）
tests/e2e_remote.py   共享模式端到端（两访客数据共享与「我的」隔离 / 前 4 + 新 AI 的 15 场天梯 / 得分写回服务器）
tests/live_shared_check.py  线上验证（GitHub Pages → 共享后端：模式切换 / 8 行榜单 / 跨域写路径）
tests/smoke.py        快速截图脚本
tests/shots/          测试过程截图（不纳入 Git）
data/                 服务端数据目录（运行 server.js 后生成 state.json，不纳入 Git）
```

> 兼容说明：`state.enemy` 在混战中自动指向「距离最近的存活对手」，所以只读 `state.enemy` 的旧 1v1 代码不用改就能上场；想主动挑目标或躲多方子弹的 AI 可读 `state.enemies` 与 `state.bullets`（每颗子弹带 `owner`）。

---

## 六、测试

```bash
node tests/sim.js                                   # 引擎 / 地图 / 示例 AI（168 场随机出生点循环赛，不需要浏览器）
node tests/league_sim.js                            # 7 个种子固定 seed 基准赛（168 场）→ 排名 / 基准 ELO / SEED_JSON（可复现）
node tests/ladder_baseline.js                       # 天梯基准赛：单人赛（取 48 场战绩）+ 混战（21 场 5 车）→ 基准得分 / LADDER_JSON
node tests/replay_test.js                           # 回放编解码 + 逐帧确定性重放校验
python -m http.server 8123                          # 另开一个终端（静态站）
python tests/e2e.py                                 # 在线版端到端（自动带 ?local=1 强制本地模式；136 项，约 50 秒）
PORT=8793 ADMIN_TOKEN=test-admin node server.js     # 另开一个终端（共享后端测试）
python tests/server_test.py http://127.0.0.1:8793   # 服务端接口测试（含 CORS 冒烟、/api/ladder 校验）
python tests/e2e_remote.py http://127.0.0.1:8793    # 共享模式端到端（两访客隔离、前 4 + 新 AI、得分写回服务器）
python tests/live_shared_check.py                    # 线上验证：GitHub Pages 已连上共享后端（只读+无副作用探测）
```

---

## 七、部署与安全（请务必了解）

- **对局在访问者的浏览器里运行**：每个 AI 一个 Web Worker，屏蔽了网络 API，单帧超时会被强制终止并判负。用来和朋友玩、做娱乐性比赛足够了。
- **Web Worker 不是严格的安全沙箱**：恶意代码仍可能占用 CPU / 内存，或触碰同源存储。如果要做面向陌生人的公共赛事（尤其涉及奖品），请把对局与判分搬到**服务端沙箱**（容器 / isolate / 受限 JS 解释器）里执行，前端只做观战与展示。
- **GitHub Pages 静态托管 + 共享后端 = 全场同一张实时天梯**：在线版页面里的 `tank-api-base` meta 指向托管的 `server.js`（跨域 + CORS），所有访客的代码库 / ELO / 赛果都写到同一份 `data/state.json`，约每 8 秒同步；加 `?local=1` 可切回「每人一份」的单机模式。不配后端时退化为每人一份的 localStorage 榜单。
- **回放里的 AI 代码不会被执行**：回放只按录好的操作驱动引擎，可以放心分享回放 JSON。
- **云端模式的赛果由浏览器上报**：`POST /api/matches` 没有鉴权，适合玩，不适合严肃排名。服务端只在「同作者 + 同 id」时允许覆盖自己的 AI（轻量防误改，不是严格鉴权）；删除需要 `ADMIN_TOKEN`。建议公网部署时：加 HTTPS、Nginx 限流、定期备份 `data/state.json`、按需加 `ADMIN_TOKEN`。

## 八、可以继续扩展的方向

- 道具（加速、护盾、双发）——引擎的 `step` 已支持 2–8 辆坦克自由混战
- 回放分享链接 / 回放文件导入回放弹窗（当前支持导出 JSON；格式已含完整可重放数据）
- 服务端裁判 / 定时自动天梯（定时任务跑 `tests/sim.js` 的思路 + 服务端写回 ELO），让静态站也能共享同一份天梯榜
- AI 代码版本、标签、一键分享链接（`?a=<id>&b=<id>`）
- 地图编辑器（`js/engine.js` 的 `MAPS` 只需给出左半边掩体，右半边自动点对称镜像）
