#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverCdpPort, listTargets } from './src/cdp.mjs';
import {
  ANTIGRAVITY_BIN,
  BASE_DICT_FILE,
  CUSTOM_DICT_FILE,
  ROOT_DIR,
  accountManager,
  injectOnce,
  loadConfig,
  loadMergedDict,
  runDaemon,
  saveConfig,
} from './src/daemon.mjs';

const PLIST_LABEL = 'com.antigravity.zh-studio';
const LAUNCH_AGENT_PATH = path.join(
  os.homedir(),
  'Library',
  'LaunchAgents',
  `${PLIST_LABEL}.plist`
);
const LOG_FILE = path.join(os.homedir(), 'Library', 'Logs', 'antigravity-zh.log');

const UPSTREAM_DICT_URL =
  'https://raw.githubusercontent.com/CHANPAJN/antigravity-langpack/main/dict/base.zh-CN.json';

function printHelp() {
  console.log(`
Antigravity 汉化插件 (CDP 无侵入式) - 用法:

  node cli.mjs install       安装 macOS 后台守护服务（自动接管原版 Antigravity 启动）
  node cli.mjs uninstall     卸载后台守护服务并恢复英文界面
  node cli.mjs launch        以支持汉化的调试端口启动 Antigravity 并立即注入
  node cli.mjs inject        对当前已开启调试端口的 Antigravity 立即执行一次注入
  node cli.mjs lang [zh-CN|en]  切换显示语言（zh-CN 中文 / en 英文原版）
  node cli.mjs fx [on|off]      开启或关闭氛围背景与鼠标交互动画
  node cli.mjs video [路径|off] 设置或关闭本地动态视频壁纸
  node cli.mjs opacity <0.05~0.5> 调节视频壁纸透明度（默认 0.18）
  node cli.mjs status        查看守护进程、CDP 端口与词典状态
  node cli.mjs sync-dict     从 GitHub (CHANPAJN/antigravity-langpack) 更新基础中文词库
  node cli.mjs check         校验脚本语法与词典 JSON 完整性
  node cli.mjs daemon        在前台运行后台监听守护进程

多账号管理（凭据仅存 macOS 系统钥匙串）:
  node cli.mjs account list              查看当前登录与已保存账号
  node cli.mjs account save [别名]       备份/更新当前账号到钥匙串
  node cli.mjs account rename <id> <别名> 修改账号别名
  node cli.mjs account switch <id|别名>  备份当前号并切换重启至目标账号
  node cli.mjs account remove <id>       移除非当前账号
  node cli.mjs account add-new           备份当前号、清空登录态并重启到登录页
`);
}

async function cmdStatus() {
  const config = loadConfig();
  const dict = loadMergedDict();
  const port = await discoverCdpPort(config.cdpPort);
  let targetCount = 0;
  if (port) {
    try {
      targetCount = (await listTargets(port)).length;
    } catch {
      targetCount = 0;
    }
  }
  const agentInstalled = fs.existsSync(LAUNCH_AGENT_PATH);

  console.log('=== Antigravity 汉化插件状态 ===');
  console.log(`当前语言:       ${config.locale}`);
  console.log(`悬浮切换按钮:   ${config.floatingToggle ? '开启' : '关闭'}`);
  console.log(`自定义 CSS:     ${config.customCss !== false ? '开启' : '关闭'}`);
  console.log(`界面动画特效:   ${config.effects !== false ? '开启' : '关闭'}`);
  console.log(
    `背景媒体:       ${
      config.bgEnabled !== false && config.bgCurrentPath
        ? `${config.bgCurrentPath} (透明度 ${Math.round((config.bgOpacity ?? 0.2) * 100)}%)`
        : '关闭'
    }`
  );
  console.log(`自动接管启动:   ${config.autoRelaunchCdp ? '开启' : '关闭'}`);
  console.log(`合并词典词条数: ${Object.keys(dict).length}`);
  console.log(
    `CDP 调试端口:   ${
      port
        ? `已连接 (${port}, ${targetCount} 个页面)`
        : '未检测到（重新打开原版 Antigravity 即可由守护进程自动接管）'
    }`
  );
  console.log(`LaunchAgent:    ${agentInstalled ? '已安装' : '未安装'}`);
}

async function cmdLang(nextLocale) {
  if (!nextLocale) {
    const config = loadConfig();
    console.log(`当前语言: ${config.locale}`);
    return;
  }
  if (nextLocale !== 'zh-CN' && nextLocale !== 'en') {
    console.error('仅支持 zh-CN 或 en');
    process.exit(1);
  }
  saveConfig({ locale: nextLocale });
  const res = await injectOnce();
  if (res.ok) {
    console.log(`已切换语言为 ${nextLocale}，并即时应用到 ${res.injected} 个窗口。`);
  } else {
    console.log(
      `已保存语言设置为 ${nextLocale}（当前未检测到 CDP 端口，下次打开 Antigravity 时生效）。`
    );
  }
}

async function cmdLaunch() {
  const config = loadConfig();
  const existingPort = await discoverCdpPort(config.cdpPort);
  if (existingPort) {
    console.log(`检测到 Antigravity 已在 CDP 端口 ${existingPort} 运行，正在注入...`);
    const res = await injectOnce(existingPort);
    console.log(`注入完成：${res.injected}/${res.totalTargets} 个页面。`);
    return;
  }

  if (!fs.existsSync(ANTIGRAVITY_BIN)) {
    console.error(`未找到 Antigravity 可执行文件: ${ANTIGRAVITY_BIN}`);
    process.exit(1);
  }

  console.log(`正在启动 Antigravity (--remote-debugging-port=${config.cdpPort})...`);
  const child = spawn(
    ANTIGRAVITY_BIN,
    [`--remote-debugging-port=${config.cdpPort}`],
    {
      detached: true,
      stdio: 'ignore',
    }
  );
  child.unref();

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 600));
    const port = await discoverCdpPort(config.cdpPort);
    if (port) {
      const res = await injectOnce(port);
      console.log(
        `Antigravity 已启动并完成汉化注入（端口 ${port}，${res.injected} 个页面）。`
      );
      return;
    }
  }
  console.log(
    '已触发启动。若原本已有未带调试端口的 Antigravity 实例在运行，请先完全退出 Antigravity 再重新打开。'
  );
}

function resolveStableNodePath() {
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

function cmdInstall() {
  fs.mkdirSync(path.dirname(LAUNCH_AGENT_PATH), { recursive: true });
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const nodeBin = resolveStableNodePath();

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${nodeBin}</string>
    <string>${path.join(ROOT_DIR, 'cli.mjs')}</string>
    <string>daemon</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>
  <key>StandardErrorPath</key>
  <string>${LOG_FILE}</string>
</dict>
</plist>
`;
  fs.writeFileSync(LAUNCH_AGENT_PATH, plist, 'utf8');
  spawnSync('launchctl', ['unload', LAUNCH_AGENT_PATH], { stdio: 'ignore' });
  const loadRes = spawnSync('launchctl', ['load', LAUNCH_AGENT_PATH], {
    encoding: 'utf8',
  });

  console.log('安装完成：');
  console.log(`- 后台守护服务已配置并启动: ${LAUNCH_AGENT_PATH} (exit ${loadRes.status})`);
  console.log('- 不会创建任何多余的 .app 图标，也不会修改原版 Antigravity.app。');
  console.log('- 提示：退出当前已打开的 Antigravity 后，直接从 Dock/启动台正常打开原版 Antigravity 即可自动汉化。');
}

async function cmdUninstall() {
  saveConfig({ locale: 'en' });
  await injectOnce().catch(() => {});

  if (fs.existsSync(LAUNCH_AGENT_PATH)) {
    spawnSync('launchctl', ['unload', LAUNCH_AGENT_PATH], { stdio: 'ignore' });
    fs.unlinkSync(LAUNCH_AGENT_PATH);
    console.log(`已移除 LaunchAgent: ${LAUNCH_AGENT_PATH}`);
  }
  console.log('卸载完成，未修改过 Antigravity 原程序。');
}

async function cmdSyncDict() {
  console.log('正在从 GitHub 拉取最新基础词库...');
  const res = spawnSync('curl', ['-fsSL', '--max-time', '15', UPSTREAM_DICT_URL], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  if (res.status !== 0 || !res.stdout) {
    throw new Error(`下载失败: ${res.stderr?.trim() || `curl exit ${res.status}`}`);
  }
  const parsed = JSON.parse(res.stdout);
  fs.writeFileSync(BASE_DICT_FILE, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  console.log(`更新完成，当前基础词库共 ${Object.keys(parsed).length} 条。`);
}

function cmdCheck() {
  const filesToSyntaxCheck = [
    path.join(ROOT_DIR, 'cli.mjs'),
    path.join(ROOT_DIR, 'src', 'cdp.mjs'),
    path.join(ROOT_DIR, 'src', 'accounts.mjs'),
    path.join(ROOT_DIR, 'src', 'daemon.mjs'),
    path.join(ROOT_DIR, 'src', 'account-access.mjs'),
    path.join(ROOT_DIR, 'src', 'injector.js'),
  ];
  for (const file of filesToSyntaxCheck) {
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (res.status !== 0) {
      console.error(`语法检查失败 ${file}:\n${res.stderr}`);
      process.exit(1);
    }
  }
  for (const jsonFile of [BASE_DICT_FILE, CUSTOM_DICT_FILE]) {
    const data = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    if (typeof data !== 'object' || data === null) {
      throw new Error(`无效 JSON 对象: ${jsonFile}`);
    }
  }
  const merged = loadMergedDict();
  console.log(`检查通过：${filesToSyntaxCheck.length} 个脚本语法正常，合并词典有效词条 ${Object.keys(merged).length} 条。`);
}

async function cmdAccount(sub, rest) {
  const action = sub || 'list';
  if (action === 'list' || action === 'ls') {
    const status = accountManager.getStatus();
    console.log('=== Antigravity 多账号状态 ===');
    if (status.active.unavailable) {
      console.log(`当前登录: 无法读取 (${status.active.error})`);
    } else if (status.active.needsLogin) {
      console.log('请先在 Antigravity 完成 Google 登录');
    } else {
      const label = status.active.matchedAlias
        ? `${status.active.matchedAlias} (已存档)`
        : '未存档';
      console.log(`本地凭据: ${status.active.email || status.active.slot} · ${label}`);
    }
    if (status.accounts.length === 0) {
      console.log('已保存账号: 无（可运行 node cli.mjs account save 主号）');
      return;
    }
    console.log('已保存账号:');
    for (const a of status.accounts) {
      const mark = a.isActive ? '*' : ' ';
      console.log(
        `  ${mark} ${a.id} | ${a.alias || '未命名'} | ${a.email || '-'} | 最近使用: ${a.lastUsedAt || '-'}`
      );
    }
    return;
  }

  if (action === 'save') {
    const alias = rest.join(' ').trim();
    const res = accountManager.saveCurrent({ alias });
    if (!res.ok) {
      console.error(`保存失败: ${res.error}`);
      process.exit(1);
    }
    console.log(`已存档: ${res.savedAccount.id} | ${res.savedAccount.alias} | ${res.savedAccount.email || '-'}`);
    return;
  }

  if (action === 'rename') {
    const [id, ...aliasParts] = rest;
    const alias = aliasParts.join(' ').trim();
    const res = accountManager.renameAccount({ id, alias });
    if (!res.ok) {
      console.error(`重命名失败: ${res.error}`);
      process.exit(1);
    }
    console.log(`已重命名 ${id} -> ${alias}`);
    return;
  }

  if (action === 'switch') {
    const query = rest.join(' ').trim();
    if (!query) {
      console.error('用法: node cli.mjs account switch <id|别名|邮箱>');
      process.exit(1);
    }
    const status = accountManager.getStatus();
    const match = status.accounts.find(
      (a) => a.id === query || a.alias === query || a.email === query.toLowerCase()
    );
    if (!match) {
      console.error(`未找到匹配账号: ${query}`);
      process.exit(1);
    }
    console.log(`正在备份当前账号并切换重启至「${match.alias || match.email || match.id}」...`);
    const res = await accountManager.switchTo({ id: match.id, relaunch: true });
    if (!res.ok) {
      console.error(`切换失败: ${res.error}`);
      process.exit(1);
    }
    console.log(`已切换至: ${res.switchedTo.alias || res.switchedTo.email}`);
    return;
  }

  if (action === 'remove' || action === 'rm') {
    const id = (rest[0] || '').trim();
    if (!id) {
      console.error('用法: node cli.mjs account remove <id>');
      process.exit(1);
    }
    const res = accountManager.removeAccount({ id });
    if (!res.ok) {
      console.error(`移除失败: ${res.error}`);
      process.exit(1);
    }
    console.log(`已移除账号: ${id}`);
    return;
  }

  if (action === 'add-new') {
    console.log('正在备份当前账号、清空活跃登录态并重启 Antigravity 至登录页...');
    const res = await accountManager.addNewAccount({ relaunch: true });
    if (!res.ok) {
      console.error(`操作失败: ${res.error}`);
      process.exit(1);
    }
    console.log('已完成。请在新窗口登录新账号后执行: node cli.mjs account save <别名>');
    return;
  }

  console.error(`未知 account 子命令: ${action}`);
  process.exit(1);
}

const [, , cmd, arg, ...restArgs] = process.argv;

switch (cmd) {
  case 'launch':
    await cmdLaunch();
    break;
  case 'inject': {
    const res = await injectOnce();
    console.log(
      res.ok
        ? `已注入 ${res.injected} 个页面（端口 ${res.port}）。`
        : '未检测到 CDP 端口，请重新打开 Antigravity 或运行 launch。'
    );
    break;
  }
  case 'daemon':
    await runDaemon();
    break;
  case 'lang':
    await cmdLang(arg);
    break;
  case 'fx': {
    if (arg !== 'on' && arg !== 'off') {
      console.log(`当前动画特效: ${loadConfig().effects !== false ? '开启' : '关闭'}（用法: node cli.mjs fx on|off）`);
      break;
    }
    saveConfig({ effects: arg === 'on' });
    const res = await injectOnce();
    console.log(
      res.ok
        ? `已${arg === 'on' ? '开启' : '关闭'}动画特效，并即时应用到 ${res.injected} 个页面。`
        : `已保存动画特效设置（${arg}）。`
    );
    break;
  }
  case 'video': {
    if (!arg) {
      const cfg = loadConfig();
      console.log(`当前背景媒体: ${cfg.bgEnabled !== false && cfg.bgCurrentPath ? cfg.bgCurrentPath : '未开启'}（用法: node cli.mjs video <图片或视频路径|off>）`);
      break;
    }
    if (arg === 'off') {
      saveConfig({ bgEnabled: false });
      const res = await injectOnce();
      console.log(res.ok ? `已关闭背景媒体（${res.injected} 个页面）。` : '已关闭背景媒体。');
      break;
    }
    const resolved = path.resolve(arg);
    if (!fs.existsSync(resolved)) {
      console.error(`媒体文件不存在: ${resolved}`);
      process.exit(1);
    }
    const cfg = loadConfig();
    const nextItems = Array.from(new Set([...(cfg.bgItems || []), resolved]));
    saveConfig({ bgEnabled: true, bgCurrentPath: resolved, bgItems: nextItems });
    const res = await injectOnce();
    console.log(res.ok ? `已启用背景媒体: ${resolved}（${res.injected} 个页面）。` : `已保存背景媒体: ${resolved}`);
    break;
  }
  case 'opacity': {
    const val = Number.parseFloat(arg);
    if (Number.isNaN(val) || val < 0.02 || val > 0.85) {
      console.error('请提供 0.02 ~ 0.85 之间的数字，例如: node cli.mjs opacity 0.22');
      process.exit(1);
    }
    saveConfig({ bgOpacity: val });
    const res = await injectOnce();
    console.log(res.ok ? `已将背景透明度调整为 ${Math.round(val * 100)}%（${res.injected} 个页面）。` : `已保存透明度 ${val}。`);
    break;
  }
  case 'status':
    await cmdStatus();
    break;
  case 'install':
    cmdInstall();
    break;
  case 'uninstall':
    await cmdUninstall();
    break;
  case 'sync-dict':
    await cmdSyncDict();
    break;
  case 'check':
    cmdCheck();
    break;
  case 'account':
    await cmdAccount(arg, restArgs);
    break;
  case 'accounts':
    await cmdAccount('list', []);
    break;
  default:
    printHelp();
    break;
}
