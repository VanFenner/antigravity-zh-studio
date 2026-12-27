# Antigravity ZH Studio

专为 **Google Antigravity 2.x（macOS）** 设计的**零 `app.asar` 修改、零第三方 npm 依赖**无侵入式桌面增强插件。基于原生 Node.js（`>=22`）与 Chrome DevTools Protocol (CDP) 实现，**不破坏 macOS 应用签名，Antigravity 每次官方自动升级均自动保留**。

## 核心功能

1. **无侵入式中文汉化**
   - 仅通过本地 CDP 注入，采用 `WeakMap` 保存英文原文，支持随时 0ms 无损切换中/英文；
   - 严格隔离 Monaco 代码编辑器、终端、代码块、输入框与对话正文，避免误翻代码与路径；
   - 支持界面手动同步社区基础词库（不后台自动联网）、一键扫描当前页漏词并直接在面板填译保存（同步导出 `dict/untranslated.json`）。
2. **主题皮肤 & 阅读排版工作室**
   - 内置多套主题皮肤（原生默认 / 暖纸张 / 护眼青 / 暗夜黑 / 毛玻璃等），精准驱动 Antigravity 原生 CSS 变量；
   - 支持实时调节**对话栏最大宽度**与**阅读字号**。
3. **本地图片 / 4K 动态视频背景库**
   - 本地 `127.0.0.1:9223` 流媒体服务支持 `Range 206` 分片播放 4K MP4/WebM/MOV 及 PNG/JPG/WebP/GIF/SVG/AVIF；
   - 面板支持调用 macOS 原生 Finder 选文件、绑定文件夹自动扫描、实时调节**透明度 / 模糊度 / 铺满或完整显示**；切至后台自动暂停视频省电。
4. **开源参考界面特效 & Agent 运行可视化**
   - 内置 **樱花 / 星尘 / 烟花** 三套粒子与鼠标点击特效；
   - 内置 **`AGENT OPS / DISPATCH CENTER`** 科幻战术风实时可视化大屏（`http://127.0.0.1:9223/ops`），直连本地 `transcript.jsonl` 呈现真实文件节点、工具调用日志、2D 向量流场与 12 通道状态；
   - 可选拖拽式 **AI 像素办公室** 挂件。
5. **3 页滑动 Token 消耗统计卡片**
   - 直接解析本机 Antigravity 会话日志，支持左右箭头、圆点与鼠标/触控板滑动切换 3 页：
     - 第 1 页：累计总 Token + 非缓存输入 / 模型输出 / 缓存读取 / 缓存命中率；
     - 第 2 页：今日与近 7 天消耗统计；
     - 第 3 页：Top 5 模型消耗排行。
6. **轻量多账号切换（macOS 钥匙串隔离）**
   - 仅做账号存档、别名重命名、一键切换与「+ 登录新号」，不抓取内部额度、不做自动切号；
   - 元数据仅存 `dict/accounts.json`（已 gitignore，不含任何 token 明文），真实登录凭据保存在 macOS 系统钥匙串独立条目；
   - 切换前自动保存未存档账号，已有备份只在手动「保存/更新当前」时更新。切换前后检查钥匙串访问权限，写入后核对内容，校验失败时尝试恢复原登录项并停止重启。
   - 若 Antigravity 要求登录，先完成 Google 登录，再刷新账号状态。插件只能检查本地凭据和可见登录提示，无法离线判断 Google 是否已撤销会话。遇到授权异常时请停止切换，避免反复输入密码。
7. **可拖拽悬浮控制中心（4 栏重组）**
   - 悬浮标（`⋮⋮ 中 | Token | ⚙`）支持全屏自由拖拽并自动记忆位置，面板根据所在象限自适应展开方向；
   - 面板升级为 `312px` 宽 + 顶部账号状态栏 + **外观 / 背景 / 效率 / 账号** 4 个职责清晰的分栏。

## 快速开始

需要本机已安装 **Node.js >= 22**（macOS 推荐使用 Homebrew 安装：`brew install node`）。

```bash
git clone https://github.com/VanFenner/antigravity-zh-studio.git
cd antigravity-zh-studio

# 1. （可选）复制默认配置模板
cp dict/config.example.json dict/config.json

# 2. 校验脚本与词典完整性
node cli.mjs check

# 3. 安装 macOS LaunchAgent 后台守护服务
node cli.mjs install
```

安装完成后，**完全退出当前 Antigravity（`Cmd + Q`）**，再像平时一样从 Dock / 启动台打开原版 **Antigravity**，守护进程会自动带 `--remote-debugging-port=9222` 优雅接管一次并自动注入生效（不创建任何多余 `.app` 图标）。

## 常用 CLI 命令

| 命令 | 说明 |
|---|---|
| `node cli.mjs status` | 查看当前语言、CDP 端口连接、背景/特效与守护状态 |
| `node cli.mjs lang zh-CN` / `en` | 切换简体中文 / 恢复英文原版 |
| `node cli.mjs inject` | 立即向已开启 CDP 端口的 Antigravity 注入最新脚本 |
| `node cli.mjs sync-dict` | 手动从 GitHub 拉取最新社区基础中文词库 |
| `node cli.mjs fx on` / `off` | 开启 / 关闭粒子与鼠标交互特效 |
| `node cli.mjs video <路径\|off>` | 设置本地动态视频壁纸或关闭 |
| `node cli.mjs opacity <0.02~0.8>` | 调节背景透明度 |
| `node cli.mjs account list` | 查看当前登录与已保存账号 |
| `node cli.mjs account save [别名]` | 备份/更新当前登录凭据到钥匙串 |
| `node cli.mjs account switch <id\|别名>` | 备份当前号并切换重启至目标账号 |
| `node cli.mjs account add-new` | 备份当前号并清空登录态重启至登录页 |
| `node cli.mjs uninstall` | 卸载 macOS 后台守护并恢复英文原版 |

## 参考与致谢

本项目在架构、词库与动效设计上参考了以下优秀开源项目：

- [CHANPAJN/antigravity-langpack](https://github.com/CHANPAJN/antigravity-langpack)（GPL-3.0）：无侵入式 CDP 注入、`WeakMap` 原文还原及开源中文基础词库
- [yuexps/Antigravity-Hans](https://github.com/yuexps/Antigravity-Hans)：右下角中/英快捷切换胶囊交互
- [yiheng8023/antigravity-chinese](https://github.com/yiheng8023/antigravity-chinese)：桌面端与插件市场术语覆盖思路
- [moefyit/moefy-canvas](https://github.com/moefyit/moefy-canvas) / [D-Sketon/mouse-firework](https://github.com/D-Sketon/mouse-firework) / [tholman/cursor-effects](https://github.com/tholman/cursor-effects)：樱花、点击烟花与星尘拖尾特效
- [Anarcadia/chuanban-antigravity-theme](https://github.com/Anarcadia/chuanban-antigravity-theme) / [omid-io/antigravity-ui](https://github.com/omid-io/antigravity-ui)：主题排版设计参考

## License

本项目遵循 [GNU General Public License v3.0 (GPL-3.0)](./LICENSE) 开源。
