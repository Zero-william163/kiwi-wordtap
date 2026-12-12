# 点词 · Kiwi 英汉阅读助手

## 直接下载

- 主包（Manifest V3）：<https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.0.2.zip>
- Kiwi 兼容包（Manifest V2）：<https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.0.2-mv2.zip>

两个包的 SHA-256 见 [dist/SHA256SUMS.txt](dist/SHA256SUMS.txt)。

手机读英文新闻时，**轻点不认识的单词，在旁边显示中文释义**。不翻译整页，不需要拖动选中一大片。直接滑动仍按浏览器原来的方式阅读，弹窗随文章滚动收起。

本轮已实现并生成安装包；尚未在用户的 Kiwi 版本内安装、以真实手指操作南华早报验收，不应把本地 WebView 结果当作已完成该验收。

## 安装（Android Kiwi）

1. 下载 `dist/kiwi-wordtap-1.0.2.zip`。不要先解压，也不要把整个源码目录再压成 ZIP。
2. 在 Kiwi 地址栏输入 `kiwi://extensions`，或打开菜单 → 扩展程序。
3. 打开「开发者模式」。
4. 点击「+（from .zip/.crx/.user.js）」或当前版本对应的「加载」，从 Android 文件选择器中选中 ZIP。
5. 确认「点词 · 英汉阅读助手」已开启。安装可能提示能读取/更改网站数据，这是识别点词位置和插入释义卡所需；不是上传整页。
6. **刷新已打开的文章**，再轻点正文中的一个英文单词。南华早报需要先能正常打开文章；插件不绕过账号、付费墙或网站限制。

### 旧版兼容包

若主包提示 Manifest V3 / service worker 不支持，可安装 `dist/kiwi-wordtap-1.0.2-mv2.zip`。

- 两包功能、代码和词典相同，仅扩展清单及后台启动方式不同。
- **一次只启用一个包**，不要同时开两个，以免出现双重弹窗。
- 主包是 Manifest V3；兼容包是 Manifest V2 事件后台页。二者尚未在本机 Kiwi 安装验证，不能保证所有老版本都支持。非常旧的 Chromium 也可能不支持现代 JS 语法。
- ZIP 内的 `manifest.json` 位于根层，不需要重新打包。

## 怎么用

- **轻点单词**：英文单词 + 音标（词典有时提供）+ 中文释义 + 来源。
- **滑动文章**：正常滚动；滑动手势不触发查词，已有弹窗收起。
- **轻点空白、× 或按 Escape**：收起弹窗。
- **长按**：保留浏览器原本的选字菜单。选字没有被插件清除。
- **点链接、按钮、输入框**：不触发查词，不阻止原网页行为。若单词本身就是链接，优先保留链接功能。
- **词典设置**：点 Kiwi 菜单中的扩展图标，或弹窗的「词典设置」。
- **启用/关闭**：只使用 Kiwi 扩展管理中的开关，不做自动开关、不额外增加一层启停。开关、安装或更新后请刷新文章，避免旧内容脚本残留。

## 1.0.1：点词没反应的问题

1.0.0 把查词请求先发给扩展后台（MV3 service worker）。Kiwi 并不总是启动这个服务线程，于是轻点单词后弹窗只显示「无法连接扩展」——点词等于失效。1.0.1 把离线词典搬进了页面本身：

- 轻点单词时由页面内的内容脚本直接读取对应 `dict/` 分片，**不经过任何后台服务**，因此后台没启动也照常出释义。
- 后台只有在「在线优先」或点「联网补充」时才会用到；即便它不可用，也会改从页面直接请求 MyMemory，仍能联网。
- 词典分片通过 `web_accessible_resources` 只开放 `dict/*.json`，不开放脚本和设置页。

### 如果点词还是没有反应

1. 打开 `kiwi://extensions`，确认「点词 · 英汉阅读助手」是**开启**状态，且没有「权限不全」提示。
2. 确认装的是 1.0.2：旧版请先在扩展列表里**移除**，再装 1.0.2（同名扩展不会自动替换）。
3. 装完或更新后**刷新文章页**。扩展不会在已经打开的旧页面里生效。
4. 在自测页 `http://localhost:8765/demo/?background=dead` 里运行「交互检查」：这一页故意把后台打成「连不上」，用来复现 Kiwi 的情况；12 项应全部通过。
5. 仍然不行的话，把 `chrome://extensions` 的错误文字或弹窗里显示的那一行发出来，便于判断是安装、权限还是页面结构问题。

PDF、浏览器内部页、图片里的字、跨域 iframe 和封闭 Shadow DOM 都不支持查词；这类页面点多少下都不会有弹窗。

### 自查包（点了完全没反应时用）

[`dist/kiwi-wordtap-1.0.2-diag-mv2.zip`](https://github.com/Zero-william163/kiwi-wordtap/raw/main/dist/kiwi-wordtap-1.0.2-diag-mv2.zip) 是同一份扩展再加一个左上角的自查面板，用来在没有开发者工具的情况下看清发生了什么：

- 面板出现 = 内容脚本已注入；面板根本不出现 = 扩展没有在这个页面生效（安装/清单问题）。
- 「词典读取：成功」= 页面能读离线词库。
- 每次点击会列出：命中的元素、光标处的文字、是否被别的扩展的固定浮层盖住、释义框最后有没有显示。

用法：先移除所有旧的「点词」副本 → 装自查包 → 刷新文章 → 轻点一个词 → 把面板内容截图发我。

## 1.0.2：让“点了没反应”不再永久发生

1.0.1 解决了后台依赖，但还有一种情况会让扩展**整页彻底哑掉**：如果某次触摸的 `pointerup` 没有到达文档（页面中途重渲染、元素被移除、扩展互相干扰都可能造成），旧代码会把那根手指一直记成“按着”，之后每次触摸都被当成双指手势而直接忽略。

- 现在按时间清理超过 2.5 秒的陈旧指针，窗口切换 / 页面隐藏 / 卸载时也会重置。
- 同时加了兜底：即使 `pointerup` 序列丢了，真实浏览器仍会补一个 `click`，现在会从 `click` 里取词（滑动不会产生 `click`，所以不会滑完又弹窗）。
- 自查面板与新手势回归测试均为 14/14，Node 测试 20/20。

## 和别的扩展会不会冲突

- 本扩展在 capture 阶段只读指针事件，全部是 `passive`，不调用 `preventDefault` / `stopPropagation`，不捕获指针、不清除选区、不改写正文，所以 Bypass Paywalls、广告拦截、字幕翻译等扩展可以共存。
- 唯一会互相干扰的情况：另一个扩展在文章上盖了一层**固定定位、自身含文字**的浮层，点击命中那一层而不是正文。自查面板的「覆盖层」一行会指出具体是哪个元素。
- 不要同时保留两份「点词」（例如 1.0.0 和 1.0.1）：先注入的那份会占住弹窗元素，后一份启动时发现元素已存在会直接退出，容易出现“以为装了新版却还在跑旧版”。

## 离线 / 在线

| 模式 | 行为 |
| --- | --- |
| 离线优先（默认） | 先查内置 ECDICT，未收录才联网；已命中时也可主动点「联网补充」 |
| 纯离线 | 查词不向在线服务发送请求，未收录直接说明；不提供联网补充按钮 |
| 在线优先 | 先问 MyMemory，网络失败或限额时尝试内置词典 |

### 离线词典

本包由 ECDICT `ecdict.csv` 的 770,611 行数据生成，保留可逐词查询的 **399,980 条单词释义**，另有 270 个未直接收录词形的回原形别名。多词短语、无中文释义及不符合逐词格式的数据不计入条数。按前两个字母分片，只加载需要的分片，内存最多保留 12 个分片，不遍历或包装整页单词。

实际检查过 `resilience`、`uncertainty`、`inflation`、`infrastructure`、`transparency`、`accountability`、`sustainable`、`neighbourhood`、`went`、`running` 等查询。词典释义可能陈旧或含专业义项，不等于上下文 AI 翻译。

### 不用 API Key 的在线查词

使用 [MyMemory 官方公开接口](https://mymemory.translated.net/doc/spec.php)，**不用注册、邮箱或填写 API Key**。在线部分是单词级参考翻译，不是保证全词性、例句与语境消歧的专业在线词典。

- 免费匿名额度按官方文档为 **5,000 字符/天**，不是无限；IP 共享、服务变化或网络环境可能影响使用。[官方限额](https://mymemory.translated.net/doc/usagelimits.php)
- 只发送所查单词及 `en|zh-CN`，不发送文章正文、页面网址、浏览记录或用户账号；不携带 Cookie 或 Referrer。服务商仍能看到请求 IP 与查询词，可能依其条款记录/保留数据。[服务与隐私条款](https://mymemory.translated.net/terms-and-conditions)
- 最多 8 秒超时。成功结果本地缓存最多 300 个词，有效期 30 天；可在设置清除。
- 纯离线模式不联网，也不依赖在线缓存。
- 「免密钥」≠「完全没有 API」；本实现不用抓取未公开的有道/Google 私有接口冒充稳定服务。

完整 [隐私说明](extension/PRIVACY.md) · [第三方通知](extension/THIRD_PARTY_NOTICES.md) · [ECDICT 许可](extension/dict/ECDICT-LICENSE.txt)。

## 范围与限制

- 主要面向普通 HTTP/HTTPS 页面中的英文正文，不限定南华早报域名。
- 浏览器内部页、Chrome 商店、PDF 查看器、图片中的单词、跨域 iframe 及封闭 Shadow DOM 不支持。
- 如果一个单词被网页拆在多个文本 DOM 节点中，本版本可能只能识别其中一段；网页自己拦截触摸、全屏浮层或特殊排版也可能影响取词。
- 轻点才查词：移动超过 9 CSS 像素、持续超过 420ms、发生滚动或 pointercancel、双指操作均不查。
- 未设置 `touch-action`、不调用 `preventDefault` / `stopPropagation`、不捕获指针、不清除选区、不锁 body 滚动、不改写正文。
- 弹窗自己可滚动以容纳长释义；在弹窗外滑动文章会收起。词条变化后的旧异步请求不会覆盖新词或在关闭后再次弹出。
- Kiwi 官方仓库已宣布 2025 年 1 月后不再维护，使用旧浏览器有安全风险：[官方说明](https://github.com/kiwibrowser/src.next)。

## 已有验证与未完成验证

详见 [TEST_RESULTS.md](TEST_RESULTS.md)：Node 逻辑/打包结构测试、本地 WebView 合成手势与真实排版检查、真实 MyMemory 请求分别记录；Kiwi 内安装、实际手指滚动及南华早报实页仍待验证。

## 本地体验与开发

无 npm 依赖、不需要服务器端翻译服务。安装后离线词典随包运行；下面的本地服务器只用于体验/开发。

```sh
# 在 kiwi-wordtap 目录运行
python3 -m http.server 8765 --bind 127.0.0.1
# 打开 http://localhost:8765/demo/
# 复现 Kiwi 后台不启动的情况并跑交互检查：http://localhost:8765/demo/?background=dead

# 本机 Node 的隔离测试子进程有兼容问题，用同进程测试
node --test --test-isolation=none tests/*.test.cjs
python3 scripts/build_dictionary.py --check
python3 scripts/package.py
python3 scripts/package.py --check
```

词典重建原料已保存在 `data-source/`；不装进插件。上游固定版本及输入 SHA-256 在 `extension/dict/meta.json`。修改词典必须运行 `scripts/build_dictionary.py`，不手改分片。

- `extension/`：主包完整可加载扩展源码及离线词典。
- `demo/`：本地原创阅读页、浏览器 API 适配器、交互检查，不包含在安装包中。
- `tests/`：无依赖 Node 测试。
- `scripts/`：词典、图标与 ZIP 的可复现生成入口。
- `dist/`：两个可安装 ZIP 和 SHA-256 校验文件。

本扩展源码 MIT；ECDICT 数据保留上游独立 MIT 版权通知。未上传扩展商店、未发布到外部服务、未操作你的 Kiwi 设置。
