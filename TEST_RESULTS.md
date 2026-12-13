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

## 1.2.0：链接策略、坐标回退、点击追踪与有道在线词典

### 七个词的实测（离线 ECDICT / 在线有道，均为真实查询）

| 单词 | 离线结果 | 在线结果（有道） |
| --- | --- | --- |
| beautiful | a. 美丽的 | adj. 美丽的，漂亮的；…（ˈbjuːtɪf(ə)l） |
| Ukraine | n. 乌克兰 | n. 乌克兰（juːˈkreɪn） |
| war | n. 战争, 战争状态… | n. 战争，战争状态…（wɔː(r)） |
| appears | v. 出现；呈现（appear 的三单） | v. 出现，显现…（əˈpɪəz） |
| grind | n. 磨, 碾, 苦差… | v. 磨碎，碾碎…（ɡraɪnd） |
| instability | n. 不安定, 不稳定 | n. （形势的）不稳定…（ˌɪnstəˈbɪləti） |
| resilience | n. 弹回, 有弹力, 恢复力 | n. 恢复力，复原力…（rɪˈzɪliəns） |

离线查询在体验页内对真实分片执行；在线查询在 Node 中直接请求 `dict.youdao.com/jsonapi?q=…&dict=ec`（真实网络，非模拟）。页面内直接请求会被 CORS 拒绝，这正是“在线经后台、离线在页面”这一架构存在的原因。

### 任务逐项结果

| 任务 | 结果 | 证据 |
| --- | --- | --- |
| 1 链接文字 | 通过 | `linkWords=false` 点链接内 `article`：弹窗 0 次、查询 0 次；改为 `true` 后显示 `article` 离线释义，1 次查询 |
| 2 坐标选词回退 | 通过 | 逐级回退 + 每步原因；SCMP 页面记录 `G 坐标识别方法 = caretRangeFromPoint` |
| 3 触屏事件 | 通过（合成） | 追踪记录 pointerType/pointerId/ms/px；450ms、14px 阈值；长按 460ms 不触发 |
| 4 点击追踪 A–L | 通过 | 设置页「诊断 → 最近点击追踪」显示每一步 ✓/✗ 与原因；日志用 JSON 序列化，无 `[object Object]` |
| 5 自检弹窗 | 通过 | 打开后点词先显示 `WordTap Test / Word: resilience / Status: Click detected` 700ms，再替换为词典结果 |
| 6 离线词典 | 通过 | 上表七词 + 打包词典 `--check`；实际执行查询，不是只看文件存在 |
| 7 在线词典 | 通过（Node 真实请求） | 有道 `jsonapi` 解析出音标与中文释义；失败有明确文案，且不影响离线 |
| 8 Kiwi 兼容 | 部分验证 | MV2 后台脚本含 `online.js`；内容脚本不依赖后台；`all_frames` 仍为 false（iframe 不支持） |
| 9 最终验收 | 见下表 | 10 项中 7 项通过，3 项只能标为未实测 |

### 验收 10 项

| # | 项目 | 结果 |
| --- | --- | --- |
| 1 | 单击普通单词 | 通过（体验页 + SCMP 正文 DOM） |
| 2 | 单击蓝色链接中的单词 | 通过（默认不查、可开启；双击/拖选始终可查） |
| 3 | 双击单词 | 通过 |
| 4 | 触屏选词 | 通过（合成） |
| 5 | 滑动文章 | 通过（不误触，滚动收起） |
| 6 | 动态加载文章 | **未实测** |
| 7 | 离线查询 | 通过 |
| 8 | 在线查询 | 通过（Node 真实请求；页面内受 CORS 限制） |
| 9 | 断网 | **未实测**（仅 Node 模拟错误分支） |
| 10 | 弹窗定位 | 通过（320px 视口在界内） |

### 自动化

- `node --test --test-isolation=none tests/*.test.cjs`：**27 项通过**（core 9 / engine 9 / online 4 / background 4 / package 1）。
- 体验页 `demo/?background=dead`：**14/14 通过**，连续两次运行结果一致。
- `scripts/package.py --check`、`build_dictionary.py --check` 通过；MV2 清单含 `online.js` 后台脚本。

## 1.2.1：在线请求链路与专有名词

### 为什么之前显示 “CORS”

内容脚本在后台消息失败后会退回到网页上下文直接请求有道——页面上下文没有扩展权限，请求必然被浏览器按跨域拦截，于是唯一能看到的就是 CORS。1.2.1 删除了这条兜底，并加入后台健康检查，把真实原因分开：

| 真实情况 | 现在的提示 |
| --- | --- |
| MV3 worker 没启动 | 扩展后台未启动：Kiwi 没有运行 MV3 Service Worker… |
| worker 启动后被挂起 | 后台在处理完请求前被浏览器关闭… |
| 后台 2 秒无响应 | 后台 2 秒内没有响应…请点「重试联网」 |
| 有道 429 / 403 / 5xx | 对应 HTTP 状态说明 |
| 网络不可达 | 网络请求失败（可能断网）；离线词典仍然可用 |
| 该词未收录 | 有道词典未收录「…」 |

### 11 项测试结果（本机能测的都实测）

| # | 项目 | 结果 | 说明 |
| --- | --- | --- | --- |
| 1 | beautiful | 通过 | 离线 `a. 美丽的`；在线（Node 真实请求）`adj. 美丽的…` |
| 2 | resilience | 通过 | 离线 `n. 弹回…`；在线 `n. 恢复力，复原力` |
| 3 | 人名 Haorong | 通过 | 离线未收录 → 后台探测 → 显示「可能是人名/专有名词」，保留大写 |
| 4 | 地名 Miami | 通过 | 离线 `n. 迈阿密`，显示保留 `Miami` |
| 5 | 离线模式 | 通过 | 体验页 14/14；不发任何联网请求 |
| 6 | 在线模式 | 通过（Node 真实网络） | 有道 jsonapi，七词全部解析出音标+释义 |
| 7 | 自动模式 | 通过 | 离线命中不联网；未收录才走后台 |
| 8 | 断网 | 仅模拟 | Node 模拟网络错误；未真机关飞行模式 |
| 9 | 429 | 仅模拟 | 走 `parseYoudao`/`fetchJson` 分支测试 |
| 10 | 后台不可用 | 通过 | 复现台 `?mode=dead`：弹窗给出「扩展后台未启动…」 |
| 11 | 后台超时 | 通过 | 注入永不回调的 sendMessage：2 秒后提示「后台无响应，请重试」 |

- `node --test`：**29/29 通过**（新增 ping、专有名词、包结构断言）。
- 体验页交互检查：**14/14 通过**（后台不可用场景下依然成立）。
- MV2 包结构：`manifest_version=2`、`background.scripts` 含 `online.js`、权限含 `https://dict.youdao.com/*`、无 `service_worker`。

### 未完成：Kiwi 真机安装验证

本轮**没有**在真机 Kiwi 上完成 MV2 包的安装验收——这个环境无法操作 Kiwi 的安装界面（无 Shizuku/root，也没有 UI 自动化）。安装后请打开设置页 → 诊断，把「扩展后台」那一行发我：显示「正常」即后台可用、在线词典应当生效；显示「未启动」说明该 Kiwi 版本仍不跑后台。

## 1.3.0：英式 / 美式双发音

### 环境限制（先说清楚）

本机 AndroidHarness 的 WebView **没有 speechSynthesis**（`typeof speechSynthesis === 'undefined'`），所以**真机语音无法在这里验证**。本轮用两种方式代替，并如实标注：

1. `voice-manager.js` 用假语音引擎做单元测试（9 项）。
2. 另建 `.debug/voice-harness.html`，注入一个**模拟语音引擎**（一个 en-GB、一个 en-US 语音），加载**未改动的** `voice-manager.js` 与 `content.js`，验证按钮、状态、切换与错误提示。

### 自动化结果

- `node --test`：**38/38 通过**（新增 `tests/voice.test.cjs` 9 项）。
- 体验页交互检查：**14/14**，连续两次一致（本轮还修掉了一个真实缺陷：页面 reflow 触发的空 scroll 事件会取消手势/关闭刚打开的弹窗）。

### 模拟语音引擎下的实测（记录实际 voice.name / voice.lang）

| 操作 | 实际调用 |
| --- | --- |
| 点「🇬🇧 英式」 | `English United Kingdom`（en-GB），rate 0.9 |
| 点「🇺🇸 美式」 | `English United States`（en-US），rate 0.9 |
| 英式 → 美式切换 | 先 `cancel()` 再播放美式，队列里只有一条 |
| 播放中关闭弹窗 | `cancel()` 后停止，按钮恢复 |
| 设备只有 en-US 时点英式 | 不播放任何语音，提示「当前设备没有检测到英式英语语音（en-GB）。请在系统「文字转语音」设置中安装英语（英国）语音。」 |
| 语速设置 | 0.9 写入 utterance.rate；超出 0.7–1.2 自动夹紧 |

### 需求中的 9 项测试

| # | 项目 | 结果 |
| --- | --- | --- |
| 1 | 连续点击英式 | 通过（每次先 cancel） |
| 2 | 连续点击美式 | 通过 |
| 3 | 英式→美式 | 通过（记录到不同 voice） |
| 4 | 美式→英式 | 通过 |
| 5 | 缺少英式语音 | 通过（明确提示，不冒充） |
| 6 | 缺少美式语音 | 逻辑同 5，未单独跑 |
| 7 | 语音列表为空 | 通过（有界重试后提示，不无限轮询） |
| 8 | 播放中关闭弹窗 | 通过 |
| 9 | 快速连续点击不同单词 | 通过（新查询开始即 stop） |

### 未验证

**真机 Kiwi 上的实际英语语音**：是否存在 en-GB / en-US、voice.name 是什么、是否能真正发出对应口音。这取决于手机系统 TTS 引擎，本环境无法读取。安装后打开设置页「发音设置」，那里会列出设备真实返回的英语语音，并可直接测试两种发音。

## 1.4.1：「联网补充」空闪

根因：`engine.js` 的 `run()` 在 `mode !== 'online' && local` 时直接返回离线结果，`forceOnline` 只在后面的分支里用到，所以按钮的强制联网被忽略——请求数为 0，弹窗只是重绘一次。

复现：真实 SCMP 正文页点 `frontier` → 点「联网补充」→ 面板完全不变，`wordtap:*` 消息 0 条。
修复后：同一步骤产生 `wordtap:ping` 请求，后台不可用时显示「联网未成功，已显示离线释义。」；可重试。
新增两项引擎单测（强制联网确实调用在线；失败时保留离线并给出说明），总计 **48 项通过**。

## 1.4.0：有道在线原声发音

安装包：MV3 10,869,501 字节 `2a122e17d3bb2a2d349f9a550778c22f6bd03ed6618e5ca71d69d09064cf6a5f`；
MV2 10,869,518 字节 `128452ffc50a25d286fbdcc044bb6a43fbd139e0a0f70343d75522f98a7f829f`（720 个文件）。

### 接口实测（curl，真实网络）

8 个单词 × 2 个声道 = 16 个地址，全部 `HTTP 200`、`content-type: audio/mpeg`，大小 9.6 KB–122 KB。`privacy` 的 type=1 明显偏大（122,702 字节），仍可正常解码，但不排除服务端返回了不同长度的音频。

### 浏览器内解码实测（WebView 的真实媒体栈）

逐个用 `HTMLAudioElement` + `preload` 加载并等待 `loadedmetadata`（此环境无法取得可信用户手势，因此不做自动播放）：

| 单词 | 英式(type=1) | 美式(type=2) |
| --- | --- | --- |
| beautiful | 解码 1.4s | 1.4s |
| family | 1.4s | 1.4s |
| water | 1.3s | 1.3s |
| schedule | 1.4s | 1.4s |
| advertisement | 1.9s | 1.6s |
| privacy | 1.3s | 1.4s |
| opportunity | 1.6s | 1.7s |
| thought | 1.3s | 1.2s |

**16/16 可解码**，说明音频地址真实可用，且浏览器确实把它当作 MP3 处理（不是 JSON、不是错误页）。

### 播放控制单测（假 Audio）

`tests/audio.test.cjs`：8 项通过。覆盖 URL 只用 `type=1/2`、`playbackRate` 夹紧 0.7–1.2、切换声道先暂停上一段、媒体错误码 2/3/4 的中文分类、`NotAllowedError` 提示“再点一次”、9 秒超时、同词同声道复用元素、`stop()` 清空 src。

### 需求中的 8 项测试

| # | 项目 | 结果 |
| --- | --- | --- |
| 1 | 英式音频播放 | 资源可用、可解码；**真实播放需可信手势，本环境无法验证** |
| 2 | 美式音频播放 | 同上 |
| 3 | 两种音频切换 | 通过（单测：切换时暂停上一段） |
| 4 | 不会同时播放 | 通过（单测） |
| 5 | 不装本地语音包也能工作 | 通过（按钮在无 `speechSynthesis` 的页面中照常显示） |
| 6 | 断网提示 | 通过（错误码 2 → “网络连接失败，音频服务器不可访问”） |
| 7 | 点词识别不受影响 | 通过（体验页 14/14） |
| 8 | Android Kiwi 实机 | **未验证**（本环境无法操作 Kiwi，也无法产生可信点击手势） |

### 本轮自动化合计

`node --test`：**46/46**（core 12 / engine 9 / online 4 / voice 9 / audio 8 / background 4 / package 1，按文件计）。体验页交互检查 14/14。

## 2.0.0：多词典聚合与原生划词

安装包：MV3 10,882,314 字节 `7ff796f6e6e4203547643bf2506045736cca800542dc06d9916f6e54e3785bd0`；MV2 10,882,337 字节 `0a0a11362f13af517c615cedadbe2033b506858d200a90b20aef3db75e26ecdd`。

### 词典来源实测

| 来源 | 状态 | 证据 |
| --- | --- | --- |
| ECDICT（离线） | 通过 | 真实分片查询，7 词全部有中文释义 |
| Free Dictionary | 通过 | 真实接口返回 200（需浏览器 UA），解析出英英释义、`/ˈbjuːtɪfəl/`、`-uk.mp3` / `-us.mp3` |
| Wiktionary | 通过 | Wikimedia REST 200，按词性分组、例句、HTML 已剥离 |
| 有道 | 通过 | 七词真实返回，音标+中文释义 |
| Merriam-Webster | 未配置 | 无 Key 时返回“未配置”，不联网、不伪装 |
| Collins | 未配置 | 无公开 API，明确报错 |

### 划词实测（真实 DOM Range + selectionchange）

| 场景 | 结果 |
| --- | --- |
| 选短语 `infrastructure improvements` | 卡片显示「短语」+ 原文，后台不可用时给出原因与「重试」 |
| 选单个词 | 打开多词典弹窗，标签为「全部 / ECDICT」 |
| 选 8999 字符 | 提示「超过上限 5000，请缩短选区」，未截断 |
| 连续 5 次快速改变选区（模拟拖手柄） | 只发出 **1** 次翻译请求，卡片显示最终选区 |

### 自动化

`node --test`：**58/58**（新增 online-dictionaries 7 项、selection 2 项）。体验页交互检查 **14/14**（多词典渲染后仍通过）。

### 未验证

- 真机 Kiwi 的**手指拖动原生选词手柄**：本环境无法产生真实触摸拖拽；上面用的是真实 DOM Range + 真实 `selectionchange`。
- 整句机器翻译的端到端结果：测试时 MyMemory 返回 **429（当日免费额度已用完）**，只能验证“额度用尽时有明确提示”，无法验证译文质量。

## 3.0.0：无 API 重构（网站入口 + 原生划词）

### 约束变化

按新版要求删除所有第三方数据接口与 Key：`online-dictionaries.js`、`dictionary-manager.js`、`online.js` 全部移除；`manifest.permissions` 只剩 `storage`，无 `host_permissions`。运行时代码不再有任何 `fetch` 到词典或翻译服务。

### 网站可达性实测（curl，本机网络）

| 网站 | HTTP | 说明 |
| --- | --- | --- |
| 有道词典 result 页 | 302 | 浏览器会跟随到结果页 |
| 金山词霸 /word?w= | 302 | 同上 |
| 海词 dict.cn | 200 | |
| Cambridge | 200 | |
| Oxford Learner | 200 | |
| Merriam-Webster | 403 | 对脚本反爬；真实浏览器通常可开 |
| Collins | 403 | 同上 |
| Longman | 200 | |
| Wiktionary | 200 | |
| 百度翻译 hash 页 | 200 | |

这些只是“链接指向的页面存在”，**不代表**你的网络一定能打开；设置页里可以逐个标记可用性。

### 自动化

- `node --test`：**48/48**（新增 sites 5 项；移除已删除模块的测试）。
- 体验页交互检查：**14/14**，其中新增「弹窗给出网站入口且不发起任何网络请求」。
- 真实 SCMP 正文 DOM：点 `sector` → 弹窗显示「在线词典 · 有道词典 / 百度翻译」+ 10 个网站按钮 + ECDICT 释义块；选中短语 → 划词卡片出现。

### 未验证

- 真机 Kiwi 的手指拖动手柄（本环境无真实触摸拖拽）。
- 中国大陆与海外网络下的实际可达性（只有本机一次 curl 结果）。
- 网站改版后查询 URL 是否仍准确。

## 3.1.0：默认词典与单词级备用

| 场景 | 实测 |
| --- | --- |
| 默认词典 | 弹窗主按钮「在 有道词典 查『investment』」，标题写明默认词典 |
| 换一个词典 | 同一词切到「百度翻译」；再查下一个词（cooperation）自动回到有道 |
| 离线未收录 | 提示「离线词典未收录这个词，已临时改用『有道词典』；下次查词仍使用默认词典。」 |
| 离线 miss 文案 | 修复前会误写「扩展后台未启动」，现在只显示「ECDICT 未收录这个词」 |

`node --test` 48/48；体验页交互检查 14/14。

### 离线词库扩充：测量结果与未交付部分

- 现有离线词典：**399,980** 条单词（ECDICT 中带中文的单字词）。
- 实测：ECDICT 前 20 万行里就有 **99,228** 条含空格的短语，其中大量带中文释义（如 `headquarters for concerts`）。
- 这批短语目前**没有**打进离线包：完整并入需要重建 42 MB 分片并重新打包（预计加 15–25 MB），本轮没有完成端到端构建与验证，因此不宣称已扩充。已在需求侧记录为下一步。

## 尚未验证

- 在用户实际 Kiwi 版本安装 ZIP、加载 MV3 service worker 或 MV2 事件后台、重启后的生命周期及扩展开关行为。
- 实际 SCMP 登录/付费墙后的文章结构、网站手势与用户真实手指的轻点/滑动/长按/缩放。
- 不同 Android/Chromium 版本、极大系统字体、所有网站特殊排版或 CSP 行为。
- 真实达到 MyMemory 每日限额；限额/失败/超时响应目前只有逻辑与模拟覆盖，未人为耗尽免费额度。

建议用户安装主包并在已能阅读的 SCMP 正文轻点一个词、上下滑动一次、长按一次；如导入失败，尝试 MV2 兼容包并提供 Kiwi 版本和错误文字。已做成产品候选安装包，不把未做的真机验收写成通过。
