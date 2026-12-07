# WBSwitcher

一个 Chrome 扩展，用来在多个 WorkBuddy 网页端账号之间保存和切换登录会话，不需要切换 Chrome 个人资料。

## 安装

1. 打开 Chrome，进入 `chrome://extensions`
2. 打开右上角「开发者模式」
3. 点击「加载已解压的扩展程序」
4. 选择本目录

## 使用

1. 在 Chrome 里打开 <https://www.workbuddy.cn/app>，登录账号 A
2. 点击扩展图标，输入名称（例如「个人号」），点「保存」
3. 退出登录，再登录账号 B，同样保存为「工作号」
4. 之后在扩展里点对应账号的「切换」即可，扩展会替换会话并刷新相关标签页

「域名设置」默认包含 `workbuddy.cn`、`cloud.tencent.com`、`tencent.com`。如果登录还依赖其他域名，可以在里面补充，一行一个。

导出的备份是会保存登录态的 JSON 文件，只放在你自己电脑里，别外发。

## 实现说明

- 会话数据保存在 `chrome.storage.local`，不会同步到 Google 账号
- 保存内容：匹配域名的 Cookie，以及相关标签页的 `localStorage` / `sessionStorage`
- 切换时先清除当前域名的 Cookie 和页面存储，再写入目标账号的数据并刷新页面
- 存储的数据等同于登录凭证，扩展只在本地处理，不发送到任何服务器
