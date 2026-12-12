# 点词 · Kiwi 英汉阅读助手

## 直接下载

- 主包（Manifest V3）：<https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.2.0.zip>
- Kiwi 兼容包（Manifest V2）：<https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.2.0-mv2.zip>
- 自查包（排查“点了没反应”）：<https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.2.0-diag-mv2.zip>

SHA-256 见 [dist/SHA256SUMS.txt](dist/SHA256SUMS.txt)。

手机读英文新闻时，**轻点不认识的单词，在旁边显示中文释义**。不翻译整页，不需要拖动选中一大片。

## 安装（Android Kiwi）

1. 下载 ZIP，不要解压。
2. 打开 `kiwi://extensions`，**先移除所有旧的「点词」**（同名扩展不会自动替换，两份并存时只有先注入的那份工作）。
3. 打开「开发者模式」，点「+（from .zip/.crx/.user.js）」选择 ZIP。
4. 确认扩展开启，**刷新已打开的文章**，再轻点正文里的单词。
5. 若主包提示不支持 Manifest V3 / service worker，改装 `-mv2.zip`。

## 怎么用

| 操作 | 结果 |
| --- | --- |
| 单击单词（手指轻点） | 弹出该词释义 |
| 双击单词 | 查询浏览器选中的单词 |
| 鼠标拖动选择 | 查询选中的第一个单词，并提示“选中了几个词” |
| 键盘选词（Shift+方向键 / Ctrl+A） | 同上 |
| 长按 | 保留浏览器原生选字菜单 |
| 滑动 | 正常滚动，不误触；已开弹窗收起 |
| Esc / 点空白 / × | 收起弹窗 |
| 点链接、按钮、输入框 | 默认不触发，链接照常跳转；设置里可打开「允许查询链接里的文字」 |
| 双击 / 拖选链接里的词 | 始终可查，不会触发跳转 |

弹窗底部：**发音**（浏览器语音合成）、**收藏**、**联网补充**、**词典设置**。

## 词典与查询策略

设置页可切换四种策略：

| 策略 | 行为 |
| --- | --- |
| 离线优先（默认） | 先查内置 ECDICT，未收录才联网 |
| 纯离线 | 不发送任何单词 |
| 在线优先 | 先问 MyMemory，失败回退离线 |
| 双词典 | 同时查两边，同一个窗口显示离线释义 + 在线参考 |

- 离线词典：ECDICT 生成，**399,980 条**单词释义，按前两个字母分片，只加载用到的分片（内存最多保留 12 个）。支持词形回退（running→run、went→go、studies→study、people's→people、café→cafe）。
- 在线词典：**有道词典**的 `dict.youdao.com/jsonapi` 查询（`dict=ec`），返回中文释义和音标，属于词典数据而不是机器翻译。不需要 API Key，只发送当前单词；8 秒超时；成功结果本地缓存 300 词 / 30 天。
- 该接口没有 CORS 头，所以请求由扩展后台发出：**没有后台时在线词典不可用（离线照常）**。Kiwi 对 MV3 service worker 支持不稳定，需要在线时请装 MV2 兼容包。
- **本项目不使用 Google/DeepL/OpenAI 等翻译 API**，也没有把在线词典换成整段翻译。

## 生词本、历史与诊断

设置页（点工具栏图标）包含：

- **生词本**：收藏单词、音标、释义、来源、时间；可单个移除或清空。
- **查询历史**：最近 60 次查询，可再次查询、收藏、删除、清空。
- **诊断**：内容脚本是否注入（含最近注入的网址与时间）、离线词典实测（真实查一个词并显示耗时）、在线词典实测、最近一次查询、最近错误。
- **调试日志**开关：打开后控制台输出 `[Translator] ...`，并写入诊断页。

## 点词没反应时怎么查

1. 打开设置页 → 诊断：若「内容脚本」显示“还没有记录”，说明扩展没进入网页（多半是安装/清单问题，换 MV2 包并刷新）。
2. 「离线词典」显示不可用 → 词库读取失败，重装扩展。
3. 装上自查包后，页面左上角会显示脚本是否注入、词典能否读取、每次点击命中的元素、是否被其它扩展的固定浮层覆盖、释义框是否显示。
4. PDF、浏览器内部页、图片文字、跨域 iframe 不支持；这类页面点了不会有反应。

## 和别的扩展会不会冲突

- 本扩展只读指针事件（capture + passive），不 `preventDefault` / `stopPropagation`，不捕获指针、不清除选区、不改写正文，可与 Bypass Paywalls、广告拦截、字幕翻译共存。
- 唯一会互相干扰的情况：别的扩展在正文上盖了**固定定位且自身含文字**的浮层，点击命中该层。自查包会点名是哪个元素。
- 不要同时保留两份「点词」，后注入的那份会因为弹窗元素已存在而退出。

## 1.2.0 修了什么

- **在线词典换成有道词典**（真正的词典数据，独立 `online.js` 模块）；在线失败只影响在线，不再影响离线。
- **坐标选词三级回退**：`caretPositionFromPoint` → `caretRangeFromPoint` → 字符矩形扫描，每一步都记录失败原因。
- **点击追踪 A–L**：pointerdown / pointerup / click / 链接规则 / 选区 / 手势判定（含实测 ms 与 px）/ 取词方法 / 单词 / lookup / showState / 弹窗是否显示，全部写进设置页「诊断」。
- **触屏阈值**：位移放宽到 14px、时长压到 450ms（低于 Android 长按阈值），并在追踪里记录每次的实测值。
- **自检弹窗**：设置里打开后，点词先显示「WordTap Test / Status: Click detected」700ms，再出词典结果，用来证明弹窗链路本身正常。
- **链接策略**：单指点链接文字默认不查（保留跳转），双击/拖选链接文字始终可查；可在设置里开放单点。

## 1.1.0 修了什么

- **点击识别**：修复“指针序列丢失后整页永久无响应”（`pointerup` 未到达时旧代码会一直认为手指按着）；新增 `click` 兜底、双击、拖选、键盘选词，全部进入同一个查询入口。
- **单词提取**：支持重音字母（café、naïve）、连字符（well-known）、缩写（AI-powered）、所有格（people's）；拒绝数字/路径/中文误匹配。
- **词典**：统一引擎，新增“双词典”模式与词形回退；在线失败不再静默。
- **弹窗**：新增发音、收藏；双词典模式下同时显示离线释义与在线参考；错误永远有文字说明。
- **调试**：`[Translator]` 日志 + 设置页诊断面板 + 独立自查包。
- 1.0.1 起，查词不再依赖扩展后台（Kiwi 不总启动 MV3 service worker）。

## 范围与限制

- 主要面向普通 HTTP/HTTPS 页面的英文正文；不支持 PDF、浏览器内部页、图片文字、跨域 iframe、封闭 Shadow DOM。
- 一个单词被网页拆在多个 DOM 节点时，可能只能识别其中一段。
- 轻点判定：位移 ≤ 9px、时长 ≤ 420ms、无滚动、单指。
- 弹窗自己可滚动；弹窗外滑动文章会收起。
- 在线结果是单词级参考翻译，不保证贴合上下文。
- Kiwi 官方已于 2025 年 1 月停止维护，旧浏览器有安全风险。

## 本地开发与测试

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory kiwi-wordtap   # 从工作区根启动
# 体验/交互检查：http://localhost:8765/demo/
# 复现“后台不启动”：http://localhost:8765/demo/?background=dead
node --test --test-isolation=none tests/*.test.cjs
python3 scripts/build_dictionary.py --check
python3 scripts/package.py && python3 scripts/package.py --check
cd scripts && python3 make_diagnostic.py
```

- `extension/`：可加载扩展源码 + 离线词典。
- `demo/`：本地阅读体验页与 14 项交互检查（合成手势，不是真机验收）。
- `tests/`：无第三方依赖的 Node 测试。
- `scripts/`：词典、图标、ZIP、自查包的可复现生成入口。
- `dist/`：安装包与校验和。

本扩展源码 MIT；ECDICT 数据保留上游独立 MIT 版权通知。
