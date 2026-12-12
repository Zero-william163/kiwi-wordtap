# 本次验证结果

制作与验证日期：2026-12-12。范围是 `kiwi-wordtap/`，未修改其他工程、未操作用户 Kiwi、未发布商店或远程服务。

## 通过的检查

### 逻辑与实际入口脚本（Node，无第三方依赖）

使用 `node --test --test-isolation=none`：

- `tests/core.test.cjs`：6 项通过。单词边界/安全格式、手势判定、设置清理、320px/缩放视口定位、在线响应处理。
- `tests/engine.test.cjs`：7 项通过。离线优先不联网、跨分片回原形、纯离线未命中、在线成功缓存、联网失败回退、拒绝无效输入、同词并发合并。
- `tests/package.test.cjs`：2 项通过。MV3 清单权限及入口文件；实际打包词库中的新闻词与词形有中文释义，所有 702 个前缀（含空分片）均存在。
- `tests/background.test.cjs`：4 项通过。通过 Node VM 按 MV3 `importScripts` 与 MV2 顺序脚本执行实际 `background.js` 并走消息入口；线上目标固定、只发送单词及语言对、不携带 Cookie/Referrer；外部发送者/无效输入被拒绝。

共 19 项，分批运行。VM 中的浏览器 API 为替身，不是已在 Kiwi 运行服务工作线程的证据。

初始核心/引擎测试在生产模块未创建时因 MODULE_NOT_FOUND 失败，再实现后通过。打包入口测试在 manifest 不存在时失败，再补齐后通过；补加空分片测试先因 nq 分片缺失失败，生成器修复后通过。背景测试一度因跨 VM 的对象原型比较失败，改为比较返回字段后通过，不是产品逻辑修复。

本机 Node 26 的默认 `--test` 子进程隔离模式报 `expected absolute path: --test-concurrency=0`；改用官方 `--test-isolation=none` 后可执行。同机普通 JavaScript 语法检查成功。

### 本地浏览器实际 DOM 与合成手势

本地服务：`python3 -m http.server 8765 --bind 127.0.0.1 --directory kiwi-wordtap`（从工作区根启动）。打开 `http://localhost:8765/demo/`。

`runWordTapBrowserTests()` 的 11 项全部返回 pass=true（1.0.1 起为 12 项，新增后台不可用时的查词检查）：

1. 正文轻点只查一个词；显示中文、ECDICT 来源，不改原文结构。
2. 滑动/移回/取消不查词，各派发事件未被 preventDefault。
3. 长按与双指不误触。
4. 链接/按钮/输入框/可编辑内容不查词；按钮原有回调正常。
5. 选区保留，选区存在时不查词。
6. 空白不取附近的词。
7. 文档及内嵌容器滚动收起弹窗。
8. 迟到旧结果不会盖过新词。
9. 模拟恶意 HTML 释义按纯文字呈现，不生成图片/脚本。
10. 关闭、Escape、慢请求返回后不重新弹出。
11. 纯离线未命中不发在线请求，body/html 未锁滚动。

实测视口 360 × 764 CSS 像素；无横向溢出，释义框在视口内。截图存于**工作区根** `.harness/screenshots/20261212_172351.jpg`。

另在同源测试 iframe 内加载实际 `options.html` / `options.js`，以本地 storage 替身验证：正确读回纯离线设置、切换在线后保存、清除在线缓存、实际加载 meta 显示 399,980 条、344px 宽无横向溢出。设置页仍不是 Kiwi 扩展 API 真机验收。

这是 AndroidHarness 内置 WebView 中的内容脚本/真实词库/引擎演示，消息通道为测试适配器，指针为合成事件。它不能证明 Kiwi 扩展安装、浏览器级手势或 SCMP 实页已经通过。

浏览器控制台记录了工具注入代码的 `__harnessUpdateScroll` 与 appendChild 错误；项目文件无这两个标识/调用，页面脚本清单只含本项目 5 个外链脚本，交互结果全部通过。不能宣称控制台零错误。

### 真实免密钥在线服务

- 实际请求 MyMemory 官方 GET 端点 `q=resilience&langpair=en|zh-CN`，HTTP 200。
- 在本地 WebView 中通过同一查词引擎选择在线优先，实际返回 `status=ok`、`source=online`、`translation=复原力。`。
- 之后恢复演示页纯离线。未提供 API Key、邮箱或账号。
- 不证明所有词准确、长期可用或不限额；离线词典与在线参考翻译是不同来源。

### 数据与安装包

- `python3 scripts/build_dictionary.py --check` 成功，分片与生成器对固定版本输入逐字节一致。
- 399,980 条单词释义、270 个额外别名、702 个 JSON 分片，总分片 42,722,322 字节。保留 ECDICT 原始 MIT 许可。
- `python3 scripts/package.py` 成功生成两个 ZIP，随后 `python3 scripts/package.py --check` 成功。
- 每包 717 个文件；ZIP CRC 正常，根层有 manifest.json，无多套目录，无 demo、原始 CSV 或测试文件；与当前 `extension/` 源码逐字节匹配，MV2 仅清单由生成器转换。
- MV3：10,855,078 字节，SHA-256 `51f5c1eb81a6a5e3124fd199623d0728cdd957fb135228346130895efb5e62f2`。
- MV2：10,855,091 字节，SHA-256 `b918267fab88eb046f36733fc2fed16673bd4cd105eb3f2ccd669af16725cd8d`。

## 1.0.1 修正：查词不再依赖扩展后台

用户报告在 Kiwi 里刷新文章后轻点单词仍然无效。仓库内的源文件在一次工作区回退中被清空，已按文件历史与 `dist/kiwi-wordtap-1.0.0.zip` 逐字节恢复（`content.js` SHA-256 `f70a2255…0b0a1`）后才开始定位。

### 实测复现（真实南华早报正文 DOM）

测试页由保存下来的 `www.scmp.com` 文章 HTML 生成（保留 154 个内联样式块与真实 `<article>` 结构，仅去掉本地无法加载的 Next.js 远程脚本）。页面加载 **未改动的** `core.js` / `engine.js` / `content.js`，并用适配层模拟 Kiwi 的 `chrome.*`：

- `?mode=dead`：`sendMessage` 只回 `lastError: Could not establish connection`，即扩展后台没启动。
- `?mode=live`：后台可用。

在 `?mode=dead` 下轻点正文里的 `fintech`，弹窗打开但内容是「**无法连接扩展 / 扩展已关闭或更新，请刷新文章后重试。**」——与用户描述一致。根因：1.0.0 的 `content.js` 把每次查词都发给 MV3 service worker，Kiwi 不保证启动它。

### 修正后同一页面实测

- 后台“死”着轻点 `robotics`：约 220ms 出现 `/rәu'bɔtiks/` + 「[计] 机器人学, 自动机工程学」，来源「离线词典 · ECDICT」，**没有任何后台消息**。
- 页面正文更深处（Ant Group chairman…）轻点 `chairman`：`n. 主席, 会长`。
- 后台“死”着点「联网补充」：先试后台，失败后从页面直接请求，显示「在线翻译 · MyMemory / 机器人技术」。
- `?mode=live` 且设为「在线优先」查 `fintech`（离线词典未收录）：经后台通道返回「金融科技」，消息类型 `wordtap:online`。
- 滚动文章后弹窗收起（`display:none`）；沿正文横向滑动不触发查词（新查询 0 条）；轻点作者链接 `Ann Cao` 不弹窗、不拦链接。
- 截图：`.harness/screenshots/20261212_182638.jpg`（标题区 `robotics`）、`.harness/screenshots/20261212_182800.jpg`（正文 `chairman`）。

### 自动化检查（本轮重跑）

- `node --test --test-isolation=none tests/*.test.cjs`：**20 项通过**（新增后台 `wordtap:online` 通道：只发单词与语言对、拒绝无效词与外部发送者）。
- 打包清单测试改为断言 `web_accessible_resources` **只**开放 `dict/*.json`，且内容脚本包含 `engine.js`。
- 体验页 `demo/?background=dead`（故意让后台连不上）运行交互检查：**13/13 通过**，新增两项分别为「离线查词不发送任何后台消息」与「后台不可用时未收录的词仍能联网补齐」。
- 最终复核时发现：`backgroundRetryAt` 只写了引用、漏写声明，点「联网补充」会报 `backgroundRetryAt is not defined`。已补声明；正是上面第 13 项覆盖的场景，现已通过。
- `python3 scripts/build_dictionary.py --check` 通过；`scripts/package.py` 重新生成两个 ZIP 后 `--check` 通过。
- 界面：`options.html` 版本号改为从 `chrome.runtime.getManifest()` 读取，避免以后再写死。

这些是本地 WebView 的真实 DOM 与合成指针事件，仍不等于 Kiwi 里的安装和真实手指操作；安装与手指验收仍列在下方「尚未验证」。

## 1.0.2 修正：指针序列丢失会让整页永久失去响应

排查“点了完全没有反应”时发现一个能让扩展**整页彻底哑掉**的缺陷：`content.js` 用 `Set` 记录按下的手指，只有在 `pointerup`/`pointercancel` 到达时才移除。一次丢失的 `pointerup`（页面重渲染、触发元素被移除、其它扩展介入）会让那根手指永久留在集合里，之后每次触摸都被判成“多指”而忽略，刷新页面前再无反应。

- 改为按时间戳记录（`Map`），超过 2.5 秒自动清理；窗口 `blur`、`visibilitychange`、`pagehide` 时整体重置。
- 增加 `click` 兜底：真实浏览器即使 pointer 序列异常也会补发 `click`，现在从 `click` 取词；滑动不产生 `click`，所以不会滑完又弹窗。已用 `lastLookupAt` + 同词判断去重，避免正常点击被查两次。
- 真机复现台（保存的南华早报正文 DOM，`?mode=dead` 模拟后台不启动）实测：先注入两个永不 `pointerup` 的指针，再轻点 `chairman`，仍能弹出「n. 主席, 会长」；滑动不触发；点空白收起。
- 体验页新增第 14 项「指针序列丢失后仍能点词」，`?background=dead` 下 **14/14 通过**；`node --test` 仍 **20/20 通过**；`package.py --check`、`build_dictionary.py --check` 通过。
- 另新增自查包（`scripts/diag.js` + `scripts/make_diagnostic.py`）：页面上显示内容脚本是否注入、词典能否读取、每次点击命中的元素、是否被固定浮层覆盖、释义框是否显示，用于在 Kiwi 内无开发者工具时取证。

## 1.1.0：点击识别、统一词典、弹窗与调试

### 修掉的点击缺陷（有代码证据）

1. **指针序列泄漏（1.0.2 已修，1.1.0 保留回归测试）**：旧代码用 `Set` 记录手指，`pointerup` 一旦没到达文档就永久停留，之后每次触摸都被判为多指而忽略。现改为带时间戳的 `Map`（2.5s 清理 + blur/visibility/pagehide 重置）。
2. **选区即隐藏（1.1.0 修）**：旧版 `selectionchange` 一有选区就隐藏弹窗，导致新增的双击/拖选查词刚触发就被自己关掉。已移除该监听，并在双击 + mouseup 之间用 `lastLookupAt` 去重（实测一次双击只产生 1 次查询）。

### 实测矩阵（A–E）

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| A1 单击普通词 | 通过 | 体验页 14/14；真实 SCMP 正文 DOM 点 `sector` 出释义 |
| A2 双击单词 | 通过 | 合成 dblclick：弹窗显示，lookups 增加 1 |
| A3 鼠标拖选 | 通过 | 合成 mousedown/mouseup + 真实选区：显示 `resilience` |
| A4 键盘选词 | 未实测 | 代码路径仅在 `shift+方向键`/`Ctrl+A` 后 380ms 触发，无自动化用例 |
| A5 标点/缩写/连字符/所有格 | 通过 | `tests/core.test.cjs` 新增 Unicode 用例 |
| A6 重音字母（café/naïve） | 通过（逻辑） | Node 用例；页面内未造重音文本 |
| B1 离线常见词 | 通过 | 体验页与 SCMP 页面均命中 ECDICT |
| B2 离线生僻词/不存在词 | 通过 | 返回 `miss` 并显示“离线词典未收录” |
| B3 大小写 | 通过 | `Resilience` → 小写查询命中 |
| B4 离线词典不可用 | 未实测 | 只有代码路径（显示“离线词典读取失败”） |
| C1 在线正常 | 通过 | 设置页“测试在线词典”：`resilience → 复原力`（真实请求） |
| C2 断网/超时/HTTP 错误/解析失败 | 仅模拟 | Node 用例覆盖 429/403/非 200/空返回 |
| D1 双词典同时命中 | 通过 | 弹窗显示“离线词典 + 在线词典”与“在线参考：复原力。” |
| D2 一边失败另一边成功 | 通过 | Node：both 模式 online 抛错仍返回离线来源 |
| E1 普通/长篇文章 | 通过 | 355KB 的 SCMP 文章 DOM；14 项交互检查 |
| E2 动态加载文章 / iframe / 平板真机 / 极深色网页 | 未实测 | `all_frames:false`，iframe 明确不支持 |

### 本轮自动化

- `node --test --test-isolation=none tests/*.test.cjs`：**24 项通过**（core 8 / engine 9 / background 5 / package 2）。
- 体验页 `demo/?background=dead`：**14/14 通过**（后台不可用 + 常规交互 + 指针丢失回归）。
- 设置页在存储替身下实测：生词本、历史、诊断（注入时间、离线实测 77ms、最近查询、最近错误）均正常渲染；在线实测 81ms（缓存）。
- 真实页面复现台 `.debug/harness-scmp.html`（保存的南华早报正文 DOM）在 `?mode=dead` 下点词正常。
- `scripts/package.py --check`、`scripts/build_dictionary.py --check` 通过。

### 仍然没有验证的

- 在用户实际 Kiwi 版本上安装、真实手指单击/双击/长按/拖选。
- 断网、超时、限额耗尽在真机上的表现。
- 动态加载页面、iframe、平板尺寸、极深色主题的实际视觉效果。

## 尚未验证

- 在用户实际 Kiwi 版本安装 ZIP、加载 MV3 service worker 或 MV2 事件后台、重启后的生命周期及扩展开关行为。
- 实际 SCMP 登录/付费墙后的文章结构、网站手势与用户真实手指的轻点/滑动/长按/缩放。
- 不同 Android/Chromium 版本、极大系统字体、所有网站特殊排版或 CSP 行为。
- 真实达到 MyMemory 每日限额；限额/失败/超时响应目前只有逻辑与模拟覆盖，未人为耗尽免费额度。

建议用户安装主包并在已能阅读的 SCMP 正文轻点一个词、上下滑动一次、长按一次；如导入失败，尝试 MV2 兼容包并提供 Kiwi 版本和错误文字。已做成产品候选安装包，不把未做的真机验收写成通过。
