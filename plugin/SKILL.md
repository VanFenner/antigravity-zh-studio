---
name: antigravity-zh-studio
description: 管理本机 Antigravity 桌面端无侵入式中文汉化与界面增强插件（切换中英文、查看状态、同步词典、开关背景/特效、安装/卸载后台守护）。当用户要求“切换 Antigravity 中文/英文”、“检查汉化状态”、“补充 Antigravity 词条”或“启动汉化版 Antigravity”时触发。
---

# Antigravity ZH Studio 管理技能

假设插件克隆在 `<PLUGIN_DIR>` 目录（例如 `~/antigravity-zh-studio`）。

## 常用操作

- 查看状态：`node "<PLUGIN_DIR>/cli.mjs" status`
- 切换为中文：`node "<PLUGIN_DIR>/cli.mjs" lang zh-CN`
- 切回英文原版：`node "<PLUGIN_DIR>/cli.mjs" lang en`
- 立即注入当前窗口：`node "<PLUGIN_DIR>/cli.mjs" inject`
- 从 GitHub 同步最新基础词库：`node "<PLUGIN_DIR>/cli.mjs" sync-dict`
- 开启/关闭特效：`node "<PLUGIN_DIR>/cli.mjs" fx on|off`

## 补充自定义译文

编辑 `dict/custom.zh-CN.json` 添加 `"英文原文": "中文译文"`（或在界面右下角 `⚙ → 通用 → 🔍 扫描漏词` 中直接填译保存），修改后自动热更新生效，无需重启 Antigravity。
