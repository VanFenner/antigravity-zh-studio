#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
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
  getMediaType,
  launchAntigravity,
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
  node cli.mjs opacity <0.02~0.85> 调节视频壁纸透明度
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

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

function launchctl(action, ...args) {
  const res = spawnSync('launchctl', [action, ...args], { encoding: 'utf8', timeout: 10000 });
  if (res.status !== 0) {
    throw new Error(`launchctl ${action} 失败，${res.error?.message || res.stderr?.trim() || '退出码 ' + res.status}`);
  }
  return res.stdout;
}

function agentState() {
  const rows = launchctl('list').trim().split(/\r?\n/);
  if (!rows[0]?.includes('Label')) throw new Error('无法识别 launchctl list 输出');
  const entry = rows.map(row => row.trim().split(/\s+/)).find(fields => fields[2] === PLIST_LABEL);
  if (!entry) return '未加载';
  return Number(entry[0]) > 0 ? '运行中' : '已加载但未运行';
}

async function waitForAgent(expected) {
  for (let attempt = 0; attempt < 10; attempt++) {
    if (agentState() === expected) return true;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return agentState() === expected;
}

function reportInjection(result, saved = '') {
  const { reason, injected = 0, totalTargets = 0 } = result;
  const prefix = saved ? `已保存${saved}。` : '';
  if (result.ok && injected > 0 && injected === totalTargets) {
    console.log(`${prefix}已注入 ${injected}/${totalTargets} 个页面。`);
    return;
  }
  const message = {
    'no-cdp-port': '未检测到 CDP 端口，请打开 Antigravity 后重试',
    'no-targets': '未找到可注入的 Antigravity 窗口',
    'cdp-unavailable': '无法获取 CDP 页面列表',
    'injection-failed': '所有页面均注入失败',
    partial: '部分页面注入失败',
  }[reason] || '未确认注入成功';
  fail(`${prefix}${message}（成功 ${injected}/${totalTargets}）。`);
}

async function applySetting(patch, description) {
  saveConfig(patch);
  reportInjection(await injectOnce(), description);
}

async function cmdStatus() {
  const config = loadConfig();
  const dict = loadMergedDict();
  const port = await discoverCdpPort(config.cdpPort);
  let cdp = '未检测到';
  if (!port) process.exitCode = 1;
  if (port) {
    try {
      const count = (await listTargets(port, config.mediaPort)).length;
      cdp = `已连接 (${port}, ${count} 个候选页面)`;
      if (!count) process.exitCode = 1;
    } catch {
      cdp = `端口 ${port} 可达，读取页面列表失败`;
      process.exitCode = 1;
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
  console.log(`CDP 调试端口:   ${cdp}`);
  const agent = agentState();
  console.log(`LaunchAgent:    ${agentInstalled ? '已安装' : '未安装'}，${agent}`);
  if (agentInstalled ? agent !== '运行中' : agent !== '未加载') process.exitCode = 1;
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
  await applySetting({ locale: nextLocale }, `语言设置 ${nextLocale}`);
}

async function cmdLaunch() {
  const config = loadConfig();
  const existingPort = await discoverCdpPort(config.cdpPort);
  if (existingPort) return reportInjection(await injectOnce(existingPort));
  if (!fs.existsSync(ANTIGRAVITY_BIN)) return fail(`未找到 Antigravity 可执行文件: ${ANTIGRAVITY_BIN}`);
  const started = await launchAntigravity(config.cdpPort);
  if (!started.ok) return fail(started.error || 'Antigravity 启动失败');
  let result;
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 600));
    const port = await discoverCdpPort(config.cdpPort);
    if (!port) continue;
    result = await injectOnce(port);
    if (result.reason !== 'no-targets' && result.reason !== 'cdp-unavailable') break;
  }
  if (result) reportInjection(result);
  else fail('等待 Antigravity 调试端口超时，请完全退出后再运行 launch。');
}

function resolveStableNodePath() {
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

async function cmdInstall() {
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
  if (agentState() !== '未加载') {
    launchctl('unload', LAUNCH_AGENT_PATH);
    if (!(await waitForAgent('未加载'))) return fail('原服务仍已加载，已停止安装');
  }
  fs.writeFileSync(LAUNCH_AGENT_PATH, plist, 'utf8');
  launchctl('load', LAUNCH_AGENT_PATH);
  if (!(await waitForAgent('运行中'))) return fail('配置已写入，未确认守护服务运行，请检查后台日志');
  console.log(`安装完成，后台守护服务已启动: ${LAUNCH_AGENT_PATH}`);
  console.log('- 不会创建任何多余的 .app 图标，也不会修改原版 Antigravity.app。');
  console.log('- 提示：退出当前已打开的 Antigravity 后，直接从 Dock/启动台正常打开原版 Antigravity 即可自动汉化。');
}

async function cmdUninstall() {
  saveConfig({ locale: 'en' });
  const result = await injectOnce();
  if (!result.ok && result.reason !== 'no-cdp-port') reportInjection(result, '英文设置');
  if (agentState() !== '未加载') {
    launchctl('unload', LAUNCH_AGENT_PATH);
    if (!(await waitForAgent('未加载'))) return fail('服务仍已加载，已保留 LaunchAgent 文件');
  }
  if (fs.existsSync(LAUNCH_AGENT_PATH)) fs.unlinkSync(LAUNCH_AGENT_PATH);
  console.log('已移除后台服务。若窗口仍有插件界面，请退出并重新打开 Antigravity。');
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
  const src = path.join(ROOT_DIR, 'src');
  const filesToSyntaxCheck = [
    path.join(ROOT_DIR, 'cli.mjs'),
    ...fs.readdirSync(src, { recursive: true }).filter(file => /\.m?js$/.test(file))
      .sort().map(file => path.join(src, file)),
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

async function main() {
  switch (cmd) {
    case 'launch':
      await cmdLaunch();
      break;
    case 'inject':
      reportInjection(await injectOnce());
      break;
    case 'daemon':
      await runDaemon();
      break;
    case 'lang':
      await cmdLang(arg);
      break;
    case 'fx': {
      if (arg && arg !== 'on' && arg !== 'off') {
        fail('fx 仅支持 on 或 off');
        break;
      }
      if (!arg) {
        console.log(`当前动画特效: ${loadConfig().effects !== false ? '开启' : '关闭'}（用法: node cli.mjs fx on|off）`);
        break;
      }
      await applySetting({ effects: arg === 'on' }, `动画特效设置 ${arg}`);
      break;
    }
    case 'video': {
      if (!arg) {
        const cfg = loadConfig();
        console.log(`当前背景媒体: ${cfg.bgEnabled !== false && cfg.bgCurrentPath ? cfg.bgCurrentPath : '未开启'}（用法: node cli.mjs video <图片或视频路径|off>）`);
        break;
      }
      if (arg === 'off') {
        await applySetting({ bgEnabled: false }, '关闭背景媒体的设置');
        break;
      }
      const resolved = path.resolve(arg);
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile() || !getMediaType(resolved)) {
        fail(`媒体文件不存在或格式不支持: ${resolved}`);
        break;
      }
      const cfg = loadConfig();
      const nextItems = Array.from(new Set([...(cfg.bgItems || []), resolved]));
      await applySetting({ bgEnabled: true, bgCurrentPath: resolved, bgItems: nextItems }, `背景媒体 ${resolved}`);
      break;
    }
    case 'opacity': {
      const val = Number(arg);
      if (!Number.isFinite(val) || val < 0.02 || val > 0.85) {
        fail('请提供 0.02 ~ 0.85 之间的数字，例如: node cli.mjs opacity 0.22');
        break;
      }
      await applySetting({ bgOpacity: val }, `透明度 ${val}`);
      break;
    }
    case 'status':
      await cmdStatus();
      break;
    case 'install':
      await cmdInstall();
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
      if (cmd && !['help', '--help', '-h'].includes(cmd)) fail('未知命令');
      printHelp();
      break;
  }
}

try {
  await main();
} catch (err) {
  fail(err.message);
}
