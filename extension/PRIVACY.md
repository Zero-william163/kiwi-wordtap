# 点词 WordTap 隐私说明

- 扩展在普通 HTTP/HTTPS 网页内读取轻点位置的英文单词，用于显示释义。为此安装时浏览器可能提示「读取和更改所有网站上的数据」；没有后台扫描、整页上传或阅读历史采集。
- 纯离线模式：查词不向任何在线查词服务发送网络请求。词典是安装包内的本地文件，页面本身的联网行为不受本扩展控制。
- 默认「离线优先」：内置词典未收录时，向 `https://api.mymemory.translated.net/get` 发送所查英文单词及固定语言对 `en|zh-CN`。
- 「在线优先」或点击「联网补充」会把当前单词发送至同一服务。纯离线模式不提供「联网补充」。
- 在线请求不附带文章正文、页面网址、用户邮箱、API Key 或账号；请求设置了不发送 Cookie 和 Referrer。服务商仍能收到源网络 IP 及查询词，可能依其条款记录或保留数据；本扩展不能控制第三方的数据保留。
- 只调用 MyMemory 的只读 GET 查词接口，不调用提交翻译、注册或登录接口。免费匿名查询存在服务方限额；无可用性及准确性保证。
- 使用浏览器扩展本地存储保存查词模式与至多 300 个成功的在线查词结果。结果有效期 30 天，不在浏览器账号间同步。可在扩展设置页清除；卸载扩展通常也会清除该扩展的本地数据。
- 无广告、统计 SDK、遥测或远程执行代码。离线词典按所查词的前两个字母加载，避免扫描或改写网页全文。
- 网站自身脚本、浏览器、其他扩展及第三方网络的行为不属于本扩展可控制范围。不可在网页浮层中输入密码等秘密信息。

## 权限解释

- `storage`：本机设置及查词缓存。
- `https://api.mymemory.translated.net/*`：唯一内置的在线查词主机。
- HTTP/HTTPS 内容脚本匹配：在网页内识别轻点及呈现浮层。没有 `history`、`tabs`、Cookie、录音或下载权限。

## 第三方说明

- 离线词典 ECDICT：https://github.com/skywind3000/ECDICT ，MIT；本包内 `dict/ECDICT-LICENSE.txt` 保留上游版权及许可。
- MyMemory API 文档：https://mymemory.translated.net/doc/spec.php
- MyMemory 免费限额：https://mymemory.translated.net/doc/usagelimits.php
- MyMemory 服务与隐私条款：https://mymemory.translated.net/terms-and-conditions

「免 API Key」表示不用注册或配置密钥，不等于未使用公开 API，也不等于无限使用或不与第三方通信。
