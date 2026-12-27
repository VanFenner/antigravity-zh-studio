import { findMainAntigravityProcess, canRestartForAccounts, quitAntigravity, launchAntigravity } from './lifecycle.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createSession, allowRequest, readJsonBody, parseByteRange, createTelemetryReader } from './local-service.mjs';
import { accountJobBusy, runAccountJob } from './account-jobs.mjs';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient, discoverCdpPort, listTargets, guardInjection } from './cdp.mjs';
import { createAccountManager } from './accounts.mjs';

const execute = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DICT_DIR = path.join(ROOT_DIR, 'dict');
export const CONFIG_FILE = path.join(DICT_DIR, 'config.json');
export const BASE_DICT_FILE = path.join(DICT_DIR, 'base.zh-CN.json');
export const CUSTOM_DICT_FILE = path.join(DICT_DIR, 'custom.zh-CN.json');
export const UNTRANSLATED_FILE = path.join(DICT_DIR, 'untranslated.json');
export const PRICING_FILE = path.join(DICT_DIR, 'pricing.json');
export const CUSTOM_CSS_FILE = path.join(DICT_DIR, 'custom.css');
export const INJECTOR_FILE = path.join(__dirname, 'injector.js');
export const OPS_HTML_FILE = path.join(__dirname, 'ops.html');
export const UPSTREAM_DICT_URL =
  'https://raw.githubusercontent.com/CHANPAJN/antigravity-langpack/main/dict/base.zh-CN.json';
export const BUILTIN_BG_DIR = path.join(ROOT_DIR, 'assets', 'backgrounds');
export { ANTIGRAVITY_BIN, hasPendingAccountQuery, launchAntigravity, quitAntigravity } from './lifecycle.mjs';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.jfif', '.webp', '.gif', '.svg', '.avif', '.bmp']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov']);

export function getMediaType(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return null;
}

export function getContentType(filePath) {
  const ext = path.extname(filePath || '').toLowerCase();
  switch (ext) {
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.mov':
      return 'video/quicktime';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
    case '.jfif':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.avif':
      return 'image/avif';
    case '.bmp':
      return 'image/bmp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    default:
      return 'application/octet-stream';
  }
}

export function loadConfig() {
  const defaults = {
    locale: 'zh-CN',
    floatingToggle: true,
    autoRelaunchCdp: true,
    customCss: true,
    themePreset: 'default',
    chatWidth: 960,
    fontSize: 14,
    effects: true,
    effectPreset: 'sakura',
    pixelOffice: false,
    bgEnabled: true,
    bgCurrentPath: '',
    bgFolders: [],
    bgItems: [],
    bgOpacity: 0.2,
    bgBlur: 0,
    bgFit: 'cover',
    mediaPort: 9223,
    cdpPort: 9222,
    pollIntervalMs: 2000,
  };
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      const merged = { ...defaults, ...parsed };
      if (!merged.bgCurrentPath && parsed.bgVideoPath) {
        merged.bgCurrentPath = parsed.bgVideoPath;
      }
      if (!Array.isArray(merged.bgFolders)) merged.bgFolders = [];
      if (!Array.isArray(merged.bgItems)) merged.bgItems = [];
      return merged;
    }
  } catch {
    // fallback to defaults
  }
  return defaults;
}

export function saveConfig(next) {
  const current = loadConfig();
  const merged = { ...current, ...next };
  const tmpFile = `${CONFIG_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(merged, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpFile, CONFIG_FILE);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
  return merged;
}

export function listMediaLibrary(config = loadConfig()) {
  const items = [];
  const seen = new Set();

  // 1. 单选文件
  for (const filePath of config.bgItems || []) {
    if (!filePath || seen.has(filePath)) continue;
    const type = getMediaType(filePath);
    if (!type || !fs.existsSync(filePath)) continue;
    seen.add(filePath);
    items.push({
      path: filePath,
      name: path.basename(filePath),
      type,
      source: 'file',
    });
  }

  // 2. 绑定文件夹（仅扫描当前一层目录）
  for (const folder of config.bgFolders || []) {
    if (!folder || !fs.existsSync(folder)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const fullPath = path.join(folder, entry.name);
      if (seen.has(fullPath)) continue;
      const type = getMediaType(fullPath);
      if (!type) continue;
      seen.add(fullPath);
      items.push({
        path: fullPath,
        name: entry.name,
        type,
        source: 'folder',
        folder,
      });
    }
  }

  // 2.5 内置星光壁纸库
  if (fs.existsSync(BUILTIN_BG_DIR)) {
    let entries = [];
    try {
      entries = fs.readdirSync(BUILTIN_BG_DIR, { withFileTypes: true });
    } catch {
      entries = [];
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      const fullPath = path.join(BUILTIN_BG_DIR, entry.name);
      if (seen.has(fullPath)) continue;
      const type = getMediaType(fullPath);
      if (!type) continue;
      seen.add(fullPath);
      items.push({
        path: fullPath,
        name: entry.name,
        type,
        source: 'builtin',
      });
    }
  }

  // 3. 当前激活路径若不在列表也补入
  if (
    config.bgCurrentPath &&
    !seen.has(config.bgCurrentPath) &&
    getMediaType(config.bgCurrentPath) &&
    fs.existsSync(config.bgCurrentPath)
  ) {
    items.unshift({
      path: config.bgCurrentPath,
      name: path.basename(config.bgCurrentPath),
      type: getMediaType(config.bgCurrentPath),
      source: 'file',
    });
  }

  return {
    folders: (config.bgFolders || []).filter((f) => fs.existsSync(f)),
    items,
  };
}

function isAllowedMediaPath(filePath, config) {
  if (!filePath || !getMediaType(filePath) || !fs.existsSync(filePath)) {
    return false;
  }
  const resolved = path.resolve(filePath);
  if (config.bgCurrentPath && path.resolve(config.bgCurrentPath) === resolved) {
    return true;
  }
  if ((config.bgItems || []).some((p) => path.resolve(p) === resolved)) {
    return true;
  }
  const dir = path.dirname(resolved);
  if (fs.existsSync(BUILTIN_BG_DIR) && path.resolve(BUILTIN_BG_DIR) === dir) {
    return true;
  }
  if ((config.bgFolders || []).some((f) => path.resolve(f) === dir)) {
    return true;
  }
  return false;
}

async function pickMacFiles() {
  const script = `
    set chosenFiles to choose file with prompt "选择背景图片或动态视频" of type {"public.image", "public.movie"} with multiple selections allowed
    set outList to {}
    repeat with f in chosenFiles
      set end of outList to POSIX path of f
    end repeat
    set AppleScript's text item delimiters to linefeed
    return outList as text
  `;
  const res = await execute('/usr/bin/osascript', ['-e', script], { encoding: 'utf8' }).catch(() => ({}));
  if (!res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && getMediaType(s) && fs.existsSync(s));
}

async function pickMacFolder() {
  const script = `
    set chosenFolder to choose folder with prompt "选择包含背景图片或视频的文件夹"
    return POSIX path of chosenFolder
  `;
  const res = await execute('/usr/bin/osascript', ['-e', script], { encoding: 'utf8' }).catch(() => ({}));
  if (!res.stdout) return null;
  const folder = res.stdout.trim().replace(/\/+$/, '');
  return folder && fs.existsSync(folder) ? folder : null;
}

export function loadMergedDict() {
  const merged = {};
  for (const file of [BASE_DICT_FILE, CUSTOM_DICT_FILE]) {
    if (!fs.existsSync(file)) continue;
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const [k, v] of Object.entries(data)) {
        if (!k.startsWith('_') && typeof v === 'string' && v.trim()) {
          merged[k] = v;
        }
      }
    } catch (err) {
      console.error(`[agy-zh] 读取词典失败 ${file}:`, err.message);
    }
  }
  return merged;
}

export function loadCustomCss(config) {
  if (config.customCss === false) return '';
  try {
    if (fs.existsSync(CUSTOM_CSS_FILE)) {
      return fs.readFileSync(CUSTOM_CSS_FILE, 'utf8');
    }
  } catch {
    // ignore read errors
  }
  return '';
}

const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const tokenUsageFileCache = new Map();

const POETIC_QUOTA_TIERS = [
  { maxPercent: 20, tier: 1, title: '云淡风轻 · 静水深流', hint: '余量充裕，适合长程探索与复杂重构' },
  { maxPercent: 45, tier: 2, title: '微澜初起 · 算力充沛', hint: '节奏稳健，缓存命中正稳步发力' },
  { maxPercent: 70, tier: 3, title: '星河渐阔 · 渐入佳境', hint: '已进入高频产出区间，注意保持上下文精简' },
  { maxPercent: 90, tier: 4, title: '长风破浪 · 锋芒正盛', hint: '近期吞吐较高，可按需开启新会话以维持高缓存率' },
  { maxPercent: 100, tier: 5, title: '潮汐将满 · 宜暂歇', hint: '本地参考配额接近上限，建议稍作休整或切换轻量模型' },
];

function parseTranscriptUsageRows(logPath, mtimeMs, size) {
  const cached = tokenUsageFileCache.get(logPath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.rows;
  }
  const rows = [];
  try {
    const raw = fs.readFileSync(logPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      if (!line || !line.includes('PLANNER_RESPONSE')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (entry.type !== 'PLANNER_RESPONSE') continue;
      const inputTokens = Math.max(0, Number(entry.input_tokens) || 0);
      const cacheReadTokens = Math.max(0, Number(entry.cache_read_tokens) || 0);
      const outputTokens = Math.max(0, Number(entry.output_tokens) || 0);
      const realTokens = inputTokens + outputTokens;
      const parsedTs = Date.parse(entry.created_at || '');
      const ts = Number.isFinite(parsedTs) ? parsedTs : mtimeMs;
      rows.push({
        ts,
        model: String(entry.model || 'unknown'),
        inputTokens,
        cacheReadTokens,
        outputTokens,
        realTokens,
      });
    }
  } catch {
    // ignore unreadable transcript
  }
  tokenUsageFileCache.set(logPath, { mtimeMs, size, rows });
  return rows;
}

function loadPricingConfig() {
  const fallback = {
    rules: [
      { match: 'opus', input: 15.0, output: 75.0, cacheRead: 1.5 },
      { match: 'sonnet', input: 3.0, output: 15.0, cacheRead: 0.3 },
      { match: 'haiku', input: 0.8, output: 4.0, cacheRead: 0.08 },
      { match: 'flash', input: 0.3, output: 2.5, cacheRead: 0.075 },
      { match: 'neon', input: 0.3, output: 2.5, cacheRead: 0.075 },
      { match: 'pro', input: 1.25, output: 10.0, cacheRead: 0.3125 },
      { match: 'hydrogen', input: 1.25, output: 10.0, cacheRead: 0.3125 },
      { match: 'carbon', input: 1.25, output: 10.0, cacheRead: 0.3125 },
    ],
    default: { input: 1.0, output: 4.0, cacheRead: 0.25 },
  };
  try {
    if (fs.existsSync(PRICING_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PRICING_FILE, 'utf8'));
      if (Array.isArray(parsed.rules) && parsed.default) return parsed;
    }
  } catch {
    // fallback to built-in pricing
  }
  return fallback;
}

function getModelPricingPerMillion(modelName, pricingCfg) {
  const m = String(modelName || '').toLowerCase();
  for (const rule of pricingCfg.rules || []) {
    if (rule.match && m.includes(String(rule.match).toLowerCase())) {
      return rule;
    }
  }
  return pricingCfg.default || { input: 1.0, output: 4.0, cacheRead: 0.25 };
}

function calcRowCostUsd(row, pricingCfg) {
  const p = getModelPricingPerMillion(row.model, pricingCfg);
  const actual =
    (row.inputTokens * p.input +
      row.outputTokens * p.output +
      row.cacheReadTokens * p.cacheRead) /
    1_000_000;
  const saved = (row.cacheReadTokens * Math.max(0, p.input - p.cacheRead)) / 1_000_000;
  return { actual, saved };
}

function formatLocalDayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function readTokenUsageSummary() {
  const now = Date.now();
  const pricingCfg = loadPricingConfig();
  const todayDate = new Date(now);
  todayDate.setHours(0, 0, 0, 0);
  const todayStart = todayDate.getTime();
  const fiveHoursAgo = now - 5 * 3600 * 1000;
  const baseline5h = 5_000_000;
  const baseline7d = 35_000_000;

  let sessionsCount = 0;
  let scannedFiles = 0;
  let requestsCount = 0;
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalRealTokens = 0;
  let totalCostUsd = 0;
  let cacheSavedUsd = 0;

  const modelMap = new Map();
  const todayWin = { requests: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, realTokens: 0, allTokens: 0, costUsd: 0 };
  const win5h = { requests: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, realTokens: 0, oldestTs: null };
  const win7d = { requests: 0, inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, realTokens: 0, allTokens: 0, costUsd: 0, oldestTs: null };

  // 初始化近 7 天每日槽位（按本机日期）
  const dailyMap = new Map();
  for (let i = 6; i >= 0; i--) {
    // Local dates may span 23 or 25 hours at a daylight-saving transition.
    const day = new Date(todayStart);
    day.setDate(todayDate.getDate() - i);
    const key = formatLocalDayKey(day);
    dailyMap.set(key, {
      date: key,
      label: key.slice(5),
      requests: 0,
      allTokens: 0,
      realTokens: 0,
      costUsd: 0,
    });
  }

  try {
    if (fs.existsSync(BRAIN_DIR)) {
      const seenPaths = new Set();
      for (const entry of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const logPath = path.join(BRAIN_DIR, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
        let st;
        try {
          st = fs.statSync(logPath);
        } catch {
          continue;
        }
        seenPaths.add(logPath);
        scannedFiles += 1;
        const rows = parseTranscriptUsageRows(logPath, st.mtimeMs, st.size);
        let seenSession = false;
        for (const row of rows) {
          if (row.ts > now) continue;
          if (!seenSession) {
            sessionsCount += 1;
            seenSession = true;
          }
          requestsCount += 1;
          totalInputTokens += row.inputTokens;
          totalCacheReadTokens += row.cacheReadTokens;
          totalOutputTokens += row.outputTokens;
          totalRealTokens += row.realTokens;

          const m = modelMap.get(row.model) || {
            model: row.model,
            requests: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            realTokens: 0,
          };
          m.requests += 1;
          m.inputTokens += row.inputTokens;
          m.cacheReadTokens += row.cacheReadTokens;
          m.outputTokens += row.outputTokens;
          m.realTokens += row.realTokens;
          modelMap.set(row.model, m);

          const rowAll = row.inputTokens + row.cacheReadTokens + row.outputTokens;
          const rowCost = calcRowCostUsd(row, pricingCfg);
          totalCostUsd += rowCost.actual;
          cacheSavedUsd += rowCost.saved;

          const dayKey = formatLocalDayKey(row.ts);
          const dayBucket = dailyMap.get(dayKey);
          if (row.ts >= todayStart) {
            todayWin.requests += 1;
            todayWin.inputTokens += row.inputTokens;
            todayWin.cacheReadTokens += row.cacheReadTokens;
            todayWin.outputTokens += row.outputTokens;
            todayWin.realTokens += row.realTokens;
            todayWin.allTokens += rowAll;
            todayWin.costUsd += rowCost.actual;
          }
          if (row.ts >= fiveHoursAgo) {
            win5h.requests += 1;
            win5h.inputTokens += row.inputTokens;
            win5h.cacheReadTokens += row.cacheReadTokens;
            win5h.outputTokens += row.outputTokens;
            win5h.realTokens += row.realTokens;
            if (win5h.oldestTs === null || row.ts < win5h.oldestTs) {
              win5h.oldestTs = row.ts;
            }
          }
          if (dayBucket) {
            dayBucket.requests += 1;
            dayBucket.allTokens += rowAll;
            dayBucket.realTokens += row.realTokens;
            dayBucket.costUsd += rowCost.actual;

            win7d.requests += 1;
            win7d.inputTokens += row.inputTokens;
            win7d.cacheReadTokens += row.cacheReadTokens;
            win7d.outputTokens += row.outputTokens;
            win7d.realTokens += row.realTokens;
            win7d.allTokens += rowAll;
            win7d.costUsd += rowCost.actual;
            if (win7d.oldestTs === null || row.ts < win7d.oldestTs) {
              win7d.oldestTs = row.ts;
            }
          }
        }
      }
      for (const cachedPath of tokenUsageFileCache.keys()) {
        if (!seenPaths.has(cachedPath)) tokenUsageFileCache.delete(cachedPath);
      }
    }
  } catch {
    // fallback to accumulated zeroes
  }

  const totalAllTokens = totalInputTokens + totalCacheReadTokens + totalOutputTokens;
  const totalContextTokens = totalInputTokens + totalCacheReadTokens;
  const cacheHitRate = totalContextTokens > 0 ? totalCacheReadTokens / totalContextTokens : 0;
  const models = Array.from(modelMap.values())
    .map((m) => {
      const mTotal = m.inputTokens + m.cacheReadTokens;
      return {
        ...m,
        allTokens: m.inputTokens + m.cacheReadTokens + m.outputTokens,
        cacheHitRate: mTotal > 0 ? m.cacheReadTokens / mTotal : 0,
      };
    })
    .sort((a, b) => b.allTokens - a.allTokens);

  const percent5h = Math.min(100, Math.round((win5h.realTokens / baseline5h) * 100));
  const percent7d = Math.min(100, Math.round((win7d.realTokens / baseline7d) * 100));
  const resetInSec5h =
    win5h.oldestTs !== null ? Math.max(0, Math.round((win5h.oldestTs + 5 * 3600 * 1000 - now) / 1000)) : 0;

  const loadPercent = Math.max(percent5h, percent7d);
  const poetic =
    POETIC_QUOTA_TIERS.find((item) => loadPercent <= item.maxPercent) ||
    POETIC_QUOTA_TIERS[POETIC_QUOTA_TIERS.length - 1];

  return {
    ok: true,
    updatedAt: new Date(now).toISOString(),
    sessionsCount,
    scannedFiles,
    requestsCount,
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalRealTokens,
    totalAllTokens,
    cacheHitRate,
    cost: {
      totalUsd: Number(totalCostUsd.toFixed(2)),
      todayUsd: Number(todayWin.costUsd.toFixed(2)),
      window7dUsd: Number(win7d.costUsd.toFixed(2)),
      cacheSavedUsd: Number(cacheSavedUsd.toFixed(2)),
    },
    daily7d: Array.from(dailyMap.values()).map((d) => ({
      ...d,
      costUsd: Number(d.costUsd.toFixed(2)),
    })),
    primaryModel: models[0]?.model || '',
    models,
    today: todayWin,
    window5h: {
      ...win5h,
      baselineTokens: baseline5h,
      percent: percent5h,
      resetInSec: resetInSec5h,
    },
    window7d: {
      ...win7d,
      baselineTokens: baseline7d,
      percent: percent7d,
    },
    poetic: {
      tier: poetic.tier,
      totalTiers: POETIC_QUOTA_TIERS.length,
      title: poetic.title,
      hint: poetic.hint,
      loadPercent,
    },
    scopeNote: '仅统计本机日志。近 7 天含今天与此前 6 个本地自然日，比例按本地参考基准估算。',
  };
}

function mapToolToActivity(toolName) {
  const n = (toolName || '').toLowerCase();
  if (n.includes('write') || n.includes('edit') || n.includes('replace')) {
    return { state: 'coding', label: '写代码中...' };
  }
  if (n.includes('command') || n.includes('terminal') || n.includes('task')) {
    return { state: 'terminal', label: '跑终端命令...' };
  }
  if (n.includes('search') || n.includes('web') || n.includes('tavily') || n.includes('browser')) {
    return { state: 'searching', label: '联网搜资料...' };
  }
  if (n.includes('read') || n.includes('list') || n.includes('find') || n.includes('grep')) {
    return { state: 'reading', label: '翻阅文件...' };
  }
  if (n.includes('subagent') || n.includes('swarm') || n.includes('workflow')) {
    return { state: 'delegating', label: '派发子任务...' };
  }
  return { state: 'thinking', label: '处理任务中...' };
}

function readLatestLogWindow() {
  let latestFile;
  let latestMtime = 0;
  for (const entry of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(BRAIN_DIR, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(file);
      if (st.isFile() && st.mtimeMs > latestMtime) {
        latestMtime = st.mtimeMs;
        latestFile = file;
      }
    } catch {
      // A conversation may not have a transcript yet.
    }
  }
  if (!latestFile) return null;

  const fd = fs.openSync(latestFile, 'r');
  let text;
  try {
    const { size } = fs.fstatSync(fd);
    const buf = Buffer.alloc(Math.min(size, 96 * 1024));
    const n = fs.readSync(fd, buf, 0, buf.length, size - buf.length);
    text = buf.toString('utf8', 0, n);
  } finally {
    fs.closeSync(fd);
  }
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trimStart().startsWith('{')) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // The first or last line can be incomplete.
    }
  }
  if (!entries.length) return null;
  const latest = entries.at(-1);
  const eventTime = Date.parse(latest.created_at || '');
  const updatedAt = Number.isFinite(eventTime) ? Math.min(eventTime, latestMtime) : latestMtime;
  const updatedAgoSec = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000));
  return { entries, latest, updatedAgoSec };
}

function describeActivity(snapshot) {
  const idle = { ok: true, state: 'idle', label: '喝咖啡待机中', tool: '', updatedAgoSec: 999 };
  if (!snapshot) return idle;
  const { latest, updatedAgoSec } = snapshot;
  const base = { ...idle, updatedAgoSec, model: latest.model || '' };
  if (updatedAgoSec > 25) return { ...base, label: '摸鱼休息中' };
  if (latest.type === 'USER_INPUT') return { ...base, state: 'thinking', label: '思考方案中...' };
  if (latest.type === 'PLANNER_RESPONSE') {
    const tools = Array.isArray(latest.tool_calls) ? latest.tool_calls : [];
    const tool = tools.find(t => typeof t?.name === 'string' && t.name !== 'update_focus' && t.name !== 'update_steps');
    if (tool) return { ...base, ...mapToolToActivity(tool.name), tool: tool.name };
    if (latest.content && updatedAgoSec >= 6) return base;
  }
  return { ...base, state: 'thinking', label: '整理回复中...' };
}

export function readLatestAgentStatus() {
  try {
    return describeActivity(readLatestLogWindow());
  } catch {
    return describeActivity(null);
  }
}

export function readAgentTelemetry() {
  const defaultRoster = [
    { id: '01', name: 'Retrieve', state: 'idle' },
    { id: '02', name: 'ReadFile', state: 'idle' },
    { id: '03', name: 'EditCode', state: 'idle' },
    { id: '04', name: 'Terminal', state: 'idle' },
    { id: '05', name: 'WebSearch', state: 'idle' },
    { id: '06', name: 'Planner', state: 'idle' },
    { id: '07', name: 'Browser', state: 'idle' },
    { id: '08', name: 'Subagent', state: 'idle' },
    { id: '09', name: 'MediaBus', state: 'idle' },
    { id: '10', name: 'ThemeCSS', state: 'idle' },
    { id: '11', name: 'Verify', state: 'idle' },
    { id: '12', name: 'Archive', state: 'idle' },
  ];

  const fallback = {
    ok: true,
    state: 'idle',
    label: 'STANDBY',
    activityLevel: 0.35,
    kpi: {
      totalSteps: null,
      toolCallsCount: 0,
      activeAgents: 0,
      totalAgents: defaultRoster.length,
      inputTokens: 0,
      outputTokens: null,
      cacheTokens: 0,
      model: '',
      updatedAgoSec: null,
    },
    sources: [],
    events: [],
    runtimeCode: {
      file: '—',
      lines: ['// Waiting for local transcript data...'],
    },
    roster: defaultRoster,
  };

  try {
    const snapshot = readLatestLogWindow();
    if (!snapshot) return fallback;
    const { entries, latest, updatedAgoSec } = snapshot;
    const status = describeActivity(snapshot);
    const sourcesMap = new Map();
    const events = [];
    let toolCallsCount = 0;
    const totalSteps = Number.isSafeInteger(latest.step_index) ? latest.step_index : null;
    let inputTokens = 0;
    let outputTokens = null;
    let cacheTokens = 0;
    let model = status.model || '';
    let lastCodeTitle = '—';
    let lastCodeLines = [];

    const activeRosterStates = new Map();
    const tagFromTool = (name) => {
      const n = (name || '').toLowerCase();
      if (n.includes('browser')) return { tag: 'WEB', slot: '07', st: 'running' };
      if (n.includes('subagent')) return { tag: 'AGENT', slot: '08', st: 'running' };
      if (n.includes('edit') || n.includes('write') || n.includes('replace')) return { tag: 'EDIT', slot: '03', st: 'writing' };
      if (n.includes('command') || n.includes('terminal')) return { tag: 'EXEC', slot: '04', st: 'running' };
      if (n.includes('read') || n.includes('list')) return { tag: 'READ', slot: '02', st: 'reading' };
      if (n.includes('search') || n.includes('web') || n.includes('tavily')) return { tag: 'FETCH', slot: '05', st: 'running' };
      return { tag: 'BUILD', slot: '06', st: 'running' };
    };

    for (const item of entries) {
      if (item.model) model = item.model;
      if (typeof item.input_tokens === 'number') inputTokens = item.input_tokens;
      if (typeof item.output_tokens === 'number') outputTokens = item.output_tokens;
      if (typeof item.cache_read_tokens === 'number') cacheTokens = item.cache_read_tokens;

      const ts = String(item.created_at || '').slice(11, 19);
      if (item.type === 'PLANNER_RESPONSE' && Array.isArray(item.tool_calls)) {
        for (const tc of item.tool_calls) {
          if (typeof tc?.name !== 'string' || !tc.name || tc.name === 'update_focus' || tc.name === 'update_steps') continue;
          toolCallsCount++;
          const info = tagFromTool(tc.name);
          const args = tc.arguments || tc.args || {};
          let targetLabel = tc.name;
          if (typeof args === 'object' && args !== null) {
            if (args.Path) targetLabel = path.basename(String(args.Path));
            else if (args.toolSummary) targetLabel = String(args.toolSummary);
            else if (args.CommandLine) targetLabel = String(args.CommandLine).slice(0, 48);
            else if (args.query) targetLabel = String(args.query).slice(0, 44);
            else if (args.Role) targetLabel = String(args.Role);
          }
          events.push({
            id: `${item.step_index || 0}`,
            tag: info.tag,
            text: `${tc.name} · ${targetLabel}`,
            ts,
          });
          const sourceKey = args.Path ? String(args.Path) : targetLabel;
          if (!sourcesMap.has(sourceKey)) {
            sourcesMap.set(sourceKey, {
              id: `${info.tag.slice(0, 3)}-${String(sourcesMap.size + 1).padStart(2, '0')}`,
              name: targetLabel.slice(0, 22),
              calls: 0,
              kind: info.tag,
            });
          }
          const source = sourcesMap.get(sourceKey);
          source.calls++;
          // Keep the last 11 distinct sources in access order, even for repeated reads.
          sourcesMap.delete(sourceKey);
          sourcesMap.set(sourceKey, source);
          // Only the most recent event may indicate current activity.
          if (item === latest) activeRosterStates.set(info.slot, info.st);
          if (typeof args === 'object' && args !== null) {
            if (args.Replacement) {
              lastCodeTitle = `${targetLabel} · ${info.slot} ${info.tag}`;
              lastCodeLines = String(args.Replacement).split(/\r?\n/).slice(0, 14);
            } else if (args.CommandLine) {
              lastCodeTitle = `shell.zsh · 04 Terminal`;
              lastCodeLines = String(args.CommandLine).split(/\r?\n/).slice(0, 10);
            } else if (args.Prompt) {
              lastCodeTitle = `subagent.prompt · 08 Subagent`;
              lastCodeLines = String(args.Prompt).split(/\r?\n/).slice(0, 10);
            }
          }
        }
        if (item.thinking && lastCodeLines.length === 0) {
          lastCodeTitle = 'reasoning.trace · 06 Planner';
          lastCodeLines = String(item.thinking).split(/\r?\n/).slice(0, 10);
        }
      }
    }

    const sources = Array.from(sourcesMap.values()).slice(-11);
    if (latest.type === 'USER_INPUT' || (latest.type === 'PLANNER_RESPONSE' && !activeRosterStates.size)) {
      activeRosterStates.set('06', 'running');
    }
    const isLive = status.state !== 'idle' && updatedAgoSec <= 25;
    const roster = defaultRoster.map((r) => {
      if (isLive && activeRosterStates.has(r.id)) {
        return { ...r, state: activeRosterStates.get(r.id) };
      }
      return { ...r, state: 'idle' };
    });
    const activeAgents = roster.filter((r) => r.state !== 'idle').length;

    return {
      ok: true,
      state: status.state,
      label: status.label,
      activityLevel: isLive ? 1.0 : updatedAgoSec < 45 ? 0.6 : 0.32,
      kpi: {
        totalSteps,
        toolCallsCount,
        activeAgents,
        totalAgents: roster.length,
        inputTokens,
        outputTokens,
        cacheTokens,
        model,
        updatedAgoSec,
      },
      sources,
      events: events.slice(-24).reverse(),
      runtimeCode: {
        file: lastCodeTitle,
        lines:
          lastCodeLines.length > 0
            ? lastCodeLines
            : ['// Waiting for next tool execution...', `// Last status: ${status.label}`],
      },
      roster,
    };
  } catch {
    return fallback;
  }
}

export function startMediaServer(port = 9223, session = createSession()) {
  const telemetry = createTelemetryReader();
  let panelConnected = false;
  async function handle(req, res) {
    const host = req.headers.host;
    const bound = server.address()?.port;
    if (![`localhost:${bound}`, `127.0.0.1:${bound}`].includes(host) || !req.url?.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(403).end();
      return;
    }
    const parsedUrl = new URL(req.url, 'http://' + host);
    const urlPath = parsedUrl.pathname;
    if (!allowRequest(req, res, parsedUrl, session)) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '请在 Antigravity 内重新打开 Studio' }));
      return;
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }

    if (req.method === 'GET' && ['/agent-status', '/agent-telemetry', '/token-usage'].includes(urlPath)) {
      const result = await telemetry.read(urlPath);
      if (!panelConnected && result.ok && session.origins.has(req.headers.origin)) {
        panelConnected = true;
        console.log('[agy-zh] 已验证面板连接及统计服务');
      }
      res.writeHead(result.ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
      return;
    }

    if (urlPath === '/ops' && req.method === 'GET') {
      if (fs.existsSync(OPS_HTML_FILE)) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(fs.readFileSync(OPS_HTML_FILE, 'utf8'));
      } else {
        res.writeHead(404);
        res.end('ops.html not found');
      }
      return;
    }

    if (urlPath === '/open-ops' && req.method === 'POST') {
      await execute('/usr/bin/open', [`http://127.0.0.1:${port}/ops`], { timeout: 10000 });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, url: `http://127.0.0.1:${port}/ops` }));
      return;
    }

    // 0.5 手动同步上游基础中文词库（使用 macOS 原生 curl 走系统证书与代理，绝不自动后台联网）
    if (urlPath === '/sync-dict' && req.method === 'POST') {
      try {
        const beforeCount = Object.keys(loadMergedDict()).length;
        const curlRes = await execute('/usr/bin/curl', ['-fsSL', '--max-time', '15', UPSTREAM_DICT_URL], {
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
        });
        if (!curlRes.stdout) {
          throw new Error(curlRes.stderr?.trim() || `curl exit ${curlRes.status}`);
        }
        const parsed = JSON.parse(curlRes.stdout);
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' ||
            !Object.keys(parsed).length || Object.values(parsed).some(v => typeof v !== 'string')) {
          throw new Error('词库格式不正确，保留原词库');
        }
        fs.writeFileSync(BASE_DICT_FILE, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        const afterDict = loadMergedDict();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            beforeCount,
            afterCount: Object.keys(afterDict).length,
            baseCount: Object.keys(parsed).length,
            dict: afterDict,
          })
        );
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 0.6 导出扫描到的漏词到 dict/untranslated.json
    if (urlPath === '/save-untranslated' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const list = Array.isArray(body.items)
          ? body.items.filter((s) => typeof s === 'string' && s.trim())
          : [];
        const payload = {
          _updatedAt: new Date().toISOString(),
          _count: list.length,
          items: Object.fromEntries(list.map((s) => [s, ''])),
        };
        fs.writeFileSync(
          UNTRANSLATED_FILE,
          JSON.stringify(payload, null, 2) + '\n',
          'utf8'
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, count: list.length, file: UNTRANSLATED_FILE }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 0.7 添加单条自定义译文到 dict/custom.zh-CN.json
    if (urlPath === '/add-translation' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        const value = typeof body.value === 'string' ? body.value.trim() : '';
        if (!key || !value) {
          throw new Error('key 和 value 不能为空');
        }
        let custom = {};
        if (fs.existsSync(CUSTOM_DICT_FILE)) {
          try {
            custom = JSON.parse(fs.readFileSync(CUSTOM_DICT_FILE, 'utf8'));
          } catch {
            custom = {};
          }
        }
        custom[key] = value;
        fs.writeFileSync(
          CUSTOM_DICT_FILE,
          JSON.stringify(custom, null, 2) + '\n',
          'utf8'
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, key, value, dict: loadMergedDict() }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 0.8 多账号管理与切换（仅元信息落盘，凭据仅存 macOS 系统钥匙串）
    if (urlPath === '/accounts' && req.method === 'GET') {
      try {
        const allowInteraction = parsedUrl.searchParams.get('interactive') === '1';
        const result = allowInteraction
          ? await runAccountJob('getStatus', { allowInteraction: true })
          : accountManager.getSavedStatus();
        result.lastActionError = lastAccountError;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (urlPath === '/accounts/save-current' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await runAccountJob('saveCurrent', { alias: body?.alias || '' });
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (urlPath === '/accounts/rename' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await runAccountJob('renameAccount', { id: body?.id, alias: body?.alias });
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (urlPath === '/accounts/remove' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const result = await runAccountJob('removeAccount', { id: body?.id });
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (['/accounts/switch', '/accounts/add-new'].includes(urlPath) && req.method === 'POST') {
      const respond = (code, result) => {
        res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      };
      try {
        const body = await readJsonBody(req);
        if (accountJobBusy() || accountManager.isBusy()) {
          respond(409, { ok: false, error: '正在切换账号，请稍候' });
          return;
        }
        lastAccountError = '';
        // The manager holds its lock from preflight through quit and relaunch.
        const onReady = () => {
          if (res.destroyed) return false;
          respond(202, { ok: true, switching: true });
          return true;
        };
        const result = urlPath === '/accounts/switch'
          ? await runAccountJob('switchTo', { id: body?.id }, onReady)
          : await runAccountJob('addNewAccount', {}, onReady);
        if (!res.headersSent) respond(result.ok ? 200 : 400, result);
        else if (!result.ok) {
          lastAccountError = result.error;
          console.error('[agy-zh] 账号操作已中止:', result.error);
        }
      } catch (err) {
        if (!res.headersSent) respond(400, { ok: false, error: err.message });
        else lastAccountError = '账号操作异常中止，请检查登录状态';
      }
      return;
    }

    // 1. 获取媒体库列表
    if (urlPath === '/media-list' && req.method === 'GET') {
      const config = loadConfig();
      const lib = listMediaLibrary(config);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          currentPath: config.bgCurrentPath || '',
          ...lib,
        })
      );
      return;
    }

    // 2. 原生文件选择器（添加单/多文件）
    if (urlPath === '/pick-file' && req.method === 'POST') {
      const picked = await pickMacFiles();
      const config = loadConfig();
      if (picked.length > 0) {
        const nextItems = Array.from(new Set([...(config.bgItems || []), ...picked]));
        saveConfig({
          bgItems: nextItems,
          bgCurrentPath: picked[0],
          bgEnabled: true,
        });
      }
      const nextConfig = loadConfig();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          picked,
          currentPath: nextConfig.bgCurrentPath,
          ...listMediaLibrary(nextConfig),
        })
      );
      return;
    }

    // 3. 原生文件夹选择器（绑定文件夹）
    if (urlPath === '/pick-folder' && req.method === 'POST') {
      const folder = await pickMacFolder();
      const config = loadConfig();
      if (folder) {
        const nextFolders = Array.from(
          new Set([...(config.bgFolders || []), folder])
        );
        saveConfig({ bgFolders: nextFolders, bgEnabled: true });
      }
      const nextConfig = loadConfig();
      const lib = listMediaLibrary(nextConfig);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          folder,
          currentPath: nextConfig.bgCurrentPath,
          ...lib,
        })
      );
      return;
    }

    // 4. 从列表移除单个文件或解绑文件夹（绝不删除硬盘原文件）
    if (urlPath === '/remove-item' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const config = loadConfig();
        if (body.kind === 'folder' && body.path) {
          const nextFolders = (config.bgFolders || []).filter(
            (f) => f !== body.path
          );
          saveConfig({ bgFolders: nextFolders });
        } else if (body.path) {
          const nextItems = (config.bgItems || []).filter(
            (p) => p !== body.path
          );
          const patch = { bgItems: nextItems };
          if (config.bgCurrentPath === body.path) {
            patch.bgCurrentPath = '';
          }
          saveConfig(patch);
        }
        const nextConfig = loadConfig();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: true,
            currentPath: nextConfig.bgCurrentPath,
            ...listMediaLibrary(nextConfig),
          })
        );
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 5. 更新配置
    if (urlPath === '/config' && req.method === 'POST') {
      try {
        const patch = await readJsonBody(req);
        const allowed = {};
        if (patch.locale === 'zh-CN' || patch.locale === 'en') {
          allowed.locale = patch.locale;
        }
        if (typeof patch.customCss === 'boolean') {
          allowed.customCss = patch.customCss;
        }
        if (
          patch.themePreset === 'default' ||
          patch.themePreset === 'warm' ||
          patch.themePreset === 'matcha' ||
          patch.themePreset === 'obsidian' ||
          patch.themePreset === 'obsidian-glass' ||
          patch.themePreset === 'warm-glass' ||
          patch.themePreset === 'daylight-glass' ||
          patch.themePreset === 'starlight-glass'
        ) {
          allowed.themePreset = patch.themePreset;
        }
        if (
          typeof patch.chatWidth === 'number' &&
          patch.chatWidth >= 720 &&
          patch.chatWidth <= 1600
        ) {
          allowed.chatWidth = patch.chatWidth;
        }
        if (
          typeof patch.fontSize === 'number' &&
          patch.fontSize >= 12 &&
          patch.fontSize <= 20
        ) {
          allowed.fontSize = patch.fontSize;
        }
        if (typeof patch.effects === 'boolean') {
          allowed.effects = patch.effects;
        }
        if (typeof patch.pixelOffice === 'boolean') {
          allowed.pixelOffice = patch.pixelOffice;
        }
        if (
          patch.effectPreset === 'sakura' ||
          patch.effectPreset === 'stardust' ||
          patch.effectPreset === 'firework' ||
          patch.effectPreset === 'meteor'
        ) {
          allowed.effectPreset = patch.effectPreset;
        }
        if (typeof patch.bgEnabled === 'boolean') {
          allowed.bgEnabled = patch.bgEnabled;
        }
        if (typeof patch.bgCurrentPath === 'string') {
          allowed.bgCurrentPath = patch.bgCurrentPath;
        }
        if (
          typeof patch.bgOpacity === 'number' &&
          patch.bgOpacity >= 0.02 &&
          patch.bgOpacity <= 0.85
        ) {
          allowed.bgOpacity = patch.bgOpacity;
        }
        if (
          typeof patch.bgBlur === 'number' &&
          patch.bgBlur >= 0 &&
          patch.bgBlur <= 24
        ) {
          allowed.bgBlur = patch.bgBlur;
        }
        if (patch.bgFit === 'cover' || patch.bgFit === 'contain') {
          allowed.bgFit = patch.bgFit;
        }
        const updated = saveConfig(allowed);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, config: updated }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    // 6. 流式媒体服务（支持图片与视频 Range 206）
    if (urlPath === '/media' || urlPath === '/bg-video') {
      const config = loadConfig();
      const targetPath =
        parsedUrl.searchParams.get('path') || config.bgCurrentPath || '';
      if (!isAllowedMediaPath(targetPath, config)) {
        res.writeHead(404);
        res.end('Media not found or not allowed');
        return;
      }
      let stat;
      try {
        stat = fs.statSync(targetPath);
        if (!stat.isFile()) throw new Error('Not a file');
      } catch {
        res.writeHead(404);
        res.end('File unreadable');
        return;
      }
      const total = stat.size;
      const contentType = getContentType(targetPath);
      const range = req.method === 'GET' ? parseByteRange(req.headers.range, total) : null;

      const pipeFileStream = (stream) => {
        stream.on('error', () => {
          if (!res.headersSent) {
            res.writeHead(500);
            res.end();
          } else {
            res.destroy();
          }
        });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.pipe(res);
      };

      if (range) {
        const { start, end } = range;
        if (range.invalid) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Content-Type': contentType,
          'Cache-Control': 'no-cache',
        });
        pipeFileStream(fs.createReadStream(targetPath, { start, end }));
      } else {
        res.writeHead(200, {
          'Content-Length': total,
          'Accept-Ranges': 'bytes',
          'Content-Type': contentType,
          'Cache-Control': 'no-cache',
        });
        if (req.method === 'HEAD') res.end();
        else pipeFileStream(fs.createReadStream(targetPath));
      }
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  }
  const server = http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  server.on('close', telemetry.stop);
  server.on('error', (err) => {
    console.error(`[agy-zh] 本地媒体服务监听失败 (127.0.0.1:${port}):`, err.message);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[agy-zh] 本地插件服务已启动: http://127.0.0.1:${server.address().port}`);
  });
  return server;
}

export function buildInjectionExpression(config, dict, sessionKey) {
  const injectorSource = fs.readFileSync(INJECTOR_FILE, 'utf8').trim();
  const mediaPort = config.mediaPort || 9223;
  const lib = listMediaLibrary(config);
  const payload = JSON.stringify({
    sessionKey,
    dict,
    locale: config.locale,
    floatingToggle: config.floatingToggle,
    customCssEnabled: config.customCss !== false,
    customCss: loadCustomCss(config),
    themePreset: config.themePreset || 'default',
    chatWidth: typeof config.chatWidth === 'number' ? config.chatWidth : 960,
    fontSize: typeof config.fontSize === 'number' ? config.fontSize : 14,
    effects: config.effects !== false,
    effectPreset: config.effectPreset || 'sakura',
    pixelOffice: config.pixelOffice !== false,
    bgEnabled: config.bgEnabled !== false,
    bgCurrentPath: config.bgCurrentPath || '',
    bgOpacity: typeof config.bgOpacity === 'number' ? config.bgOpacity : 0.2,
    bgBlur: typeof config.bgBlur === 'number' ? config.bgBlur : 0,
    bgFit: config.bgFit === 'contain' ? 'contain' : 'cover',
    mediaLibrary: lib,
    apiBase: `http://127.0.0.1:${mediaPort}`,
  });
  return `(${injectorSource})(${payload});`;
}

async function evaluateTarget(client, target, expression) {
  const result = await client.evaluate(guardInjection(target, expression));
  if (typeof result?.updated !== 'boolean') throw new Error('窗口已切换或未完成注入');
}

export async function injectOnce(port, { list = listTargets, Client = CdpClient, config = loadConfig() } = {}) {
  const cdpPort = port || (await discoverCdpPort(config.cdpPort));
  const summary = { ok: false, port: cdpPort, injected: 0, totalTargets: 0 };
  if (!cdpPort) return { ...summary, reason: 'no-cdp-port' };
  let targets;
  try {
    targets = await list(cdpPort, config.mediaPort || 9223);
  } catch {
    return { ...summary, reason: 'cdp-unavailable' };
  }
  if (!targets.length) return { ...summary, reason: 'no-targets' };
  summary.totalTargets = targets.length;
  const expression = buildInjectionExpression(config, loadMergedDict());
  for (const target of targets) {
    const client = new Client(target.webSocketDebuggerUrl);
    try {
      await client.connect();
      await evaluateTarget(client, target, expression);
      summary.injected++;
    } catch {
      // Include failures in the CLI summary without emitting private page details.
    } finally {
      client.close();
    }
  }
  if (summary.injected === summary.totalTargets) return { ...summary, ok: true };
  return { ...summary, reason: summary.injected ? 'partial' : 'injection-failed' };
}

let lastAccountError = '';
export const accountManager = createAccountManager({
  lifecycle: {
    quitAntigravity,
    launchAntigravity: () => launchAntigravity(loadConfig().cdpPort || 9222),
  },
});

let blockedRelaunchPid = null;
async function tryAutoRelaunchWithCdp(cdpPort) {
  const proc = await findMainAntigravityProcess();
  if (proc.state !== 'running' || proc.hasCdp) return false;
  if (proc.etimeSec > 20 || blockedRelaunchPid === proc.pid) return false;
  if (!await canRestartForAccounts(proc.pid)) {
    blockedRelaunchPid = proc.pid;
    console.warn('[agy-zh] 钥匙串查询可能尚未结束，跳过本次自动重启');
    return false;
  }

  if (accountJobBusy() || accountManager.isBusy()) return false;
  console.log(
    `[agy-zh] 检测到刚启动的无调试端口 Antigravity (PID ${proc.pid}, ${proc.etimeSec}s)，正在优雅重拉起以启用插件...`
  );
  try {
    process.kill(proc.pid, 'SIGTERM');
  } catch {
    return false;
  }

  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const current = await findMainAntigravityProcess();
    if (current.state === 'unknown') return false;
    if (current.state === 'stopped') break;
  }

  if ((await findMainAntigravityProcess()).state !== 'stopped') {
    console.log('[agy-zh] 原进程未在预期时间内退出，跳过重拉起。');
    return false;
  }

  const result = await launchAntigravity(cdpPort);
  if (!result.ok) console.error('[agy-zh]', result.error);
  return result.ok;
}

export async function runDaemon() {
  const session = createSession();
  const clients = new Map();
  let dirty = true;
  let cachedExpr = null;
  let lastRelaunchAt = 0;

  const markDirty = () => {
    dirty = true;
    cachedExpr = null;
  };

  const getLatestExpr = () => {
    if (!cachedExpr) {
      const cfg = loadConfig();
      const dict = loadMergedDict();
      cachedExpr = buildInjectionExpression(cfg, dict, session.key);
    }
    return cachedExpr;
  };

  const WATCHED_DICT_FILES = new Set([
    'config.json',
    'base.zh-CN.json',
    'custom.zh-CN.json',
    'custom.css',
  ]);
  if (fs.existsSync(DICT_DIR)) {
    fs.watch(DICT_DIR, { persistent: false }, (_event, filename) => {
      if (!filename || WATCHED_DICT_FILES.has(String(filename))) {
        markDirty();
      }
    });
  }
  const srcDir = path.dirname(INJECTOR_FILE);
  const injectorBase = path.basename(INJECTOR_FILE);
  if (fs.existsSync(srcDir)) {
    fs.watch(srcDir, { persistent: false }, (_event, filename) => {
      if (!filename || String(filename) === injectorBase) {
        markDirty();
      }
    });
  }

  const initialConfig = loadConfig();
  const mediaServer = startMediaServer(initialConfig.mediaPort || 9223, session);
  await new Promise((resolve, reject) => {
    mediaServer.once('listening', resolve);
    mediaServer.once('error', reject);
  });

  const disposeEntry = (entry) => {
    if (!entry) return;
    entry.client.close();
  };

  const cleanupAll = () => {
    session.origins.clear();
    for (const entry of clients.values()) {
      disposeEntry(entry);
    }
    clients.clear();
  };

  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    cleanupAll();
    mediaServer.close();
    while (accountJobBusy()) await sleep(100);
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log('[agy-zh] 守护进程已启动，正在监听 Antigravity CDP 端口...');

  while (!closing) {
    const config = loadConfig();
    const port = await discoverCdpPort(config.cdpPort);

    if (!port) {
      cleanupAll();
      const now = Date.now();
      if (config.autoRelaunchCdp && !accountJobBusy() && !accountManager.isBusy() && now - lastRelaunchAt > 60000) {
        const relaunched = await tryAutoRelaunchWithCdp(config.cdpPort);
        if (relaunched) {
          lastRelaunchAt = now;
        }
      }
      await sleep(config.pollIntervalMs);
      continue;
    }

    let targets = [];
    try {
      targets = await listTargets(port, config.mediaPort || 9223);
    } catch {
      cleanupAll();
      await sleep(config.pollIntervalMs);
      continue;
    }

    if (closing) break;
    session.origins = new Set(targets.map(t => new URL(t.url).origin));
    const activeIds = new Set(targets.map((t) => t.id));
    for (const [id, entry] of clients.entries()) {
      if (!activeIds.has(id) || !entry.client.isOpen()) {
        disposeEntry(entry);
        clients.delete(id);
      }
    }

    const shouldReinject = dirty;
    if (shouldReinject) {
      cachedExpr = null;
      dirty = false;
    }

    for (const target of targets) {
      if (!clients.has(target.id)) {
        const client = new CdpClient(target.webSocketDebuggerUrl);
        const entry = { client, url: target.url, navigated: false };
        try {
          await client.connect();
          await client.send('Page.enable').catch(() => {});
          await client.send('Runtime.enable').catch(() => {});
          client.onEvent((method, params) => {
            const isTopNav = method === 'Page.frameNavigated' && !params?.frame?.parentId;
            const isMainCtx =
              method === 'Runtime.executionContextCreated' &&
              params?.context?.auxData?.isDefault !== false;
            if (!isTopNav && !isMainCtx) return;
            // A navigated renderer must pass target and listener checks again.
            entry.navigated = true;
          });
          await evaluateTarget(client, target, getLatestExpr());
          clients.set(target.id, entry);
          console.log('[agy-zh] 已确认 Antigravity 窗口注入成功');
        } catch {
          disposeEntry(entry);
        }
      } else {
        const entry = clients.get(target.id);
        if (!shouldReinject && !entry.navigated && entry.url === target.url) continue;
        entry.navigated = false;
        entry.url = target.url;
        try {
          await evaluateTarget(entry.client, target, getLatestExpr());
        } catch {
          disposeEntry(entry);
          clients.delete(target.id);
        }
      }
    }

    await sleep(config.pollIntervalMs);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
