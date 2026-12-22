import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpClient, discoverCdpPort, listTargets } from './cdp.mjs';
import { createAccountManager } from './accounts.mjs';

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
export const ANTIGRAVITY_BIN =
  '/Applications/Antigravity.app/Contents/MacOS/Antigravity';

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

function pickMacFiles() {
  const script = `
    set chosenFiles to choose file with prompt "选择背景图片或动态视频" of type {"public.image", "public.movie"} with multiple selections allowed
    set outList to {}
    repeat with f in chosenFiles
      set end of outList to POSIX path of f
    end repeat
    set AppleScript's text item delimiters to linefeed
    return outList as text
  `;
  const res = spawnSync('osascript', ['-e', script], { encoding: 'utf8' });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && getMediaType(s) && fs.existsSync(s));
}

function pickMacFolder() {
  const script = `
    set chosenFolder to choose folder with prompt "选择包含背景图片或视频的文件夹"
    return POSIX path of chosenFolder
  `;
  const res = spawnSync('osascript', ['-e', script], { encoding: 'utf8' });
  if (res.status !== 0 || !res.stdout) return null;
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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 16384) {
        req.destroy();
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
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
  const sevenDaysAgo = now - 7 * 86400 * 1000;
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
    const dayTs = todayStart - i * 86400 * 1000;
    const key = formatLocalDayKey(dayTs);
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
        if (rows.length > 0) sessionsCount += 1;

        for (const row of rows) {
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
          if (dayBucket) {
            dayBucket.requests += 1;
            dayBucket.allTokens += rowAll;
            dayBucket.realTokens += row.realTokens;
            dayBucket.costUsd += rowCost.actual;
          }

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
          if (row.ts >= sevenDaysAgo) {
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
    scopeNote: '仅统计本机已保存会话日志；滑动比例基于本地参考基准，非服务端隐藏配额',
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

export function readLatestAgentStatus() {
  try {
    if (!fs.existsSync(BRAIN_DIR)) {
      return { ok: true, state: 'idle', label: '喝咖啡待机中', tool: '', updatedAgoSec: 999 };
    }
    let latestFile = null;
    let latestMtime = 0;
    for (const entry of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const logPath = path.join(BRAIN_DIR, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(logPath);
        if (st.mtimeMs > latestMtime) {
          latestMtime = st.mtimeMs;
          latestFile = logPath;
        }
      } catch {
        // ignore missing transcript
      }
    }
    if (!latestFile) {
      return { ok: true, state: 'idle', label: '喝咖啡待机中', tool: '', updatedAgoSec: 999 };
    }

    const updatedAgoSec = Math.max(0, Math.round((Date.now() - latestMtime) / 1000));
    const stat = fs.statSync(latestFile);
    const readSize = Math.min(stat.size, 24576);
    const fd = fs.openSync(latestFile, 'r');
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);

    const lines = buf
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('{'));
    const recent = [];
    for (let i = lines.length - 1; i >= 0 && recent.length < 6; i--) {
      try {
        recent.push(JSON.parse(lines[i]));
      } catch {
        // ignore truncated first line
      }
    }
    if (recent.length === 0) {
      return { ok: true, state: 'idle', label: '喝咖啡待机中', tool: '', updatedAgoSec };
    }

    const latest = recent[0];
    // 如果最后一次响应已经输出正文且无工具调用，且超过 6 秒未再更新，视为待机
    if (
      latest.type === 'PLANNER_RESPONSE' &&
      (!latest.tool_calls || latest.tool_calls.length === 0) &&
      latest.content &&
      updatedAgoSec >= 6
    ) {
      return {
        ok: true,
        state: 'idle',
        label: '喝咖啡待机中',
        tool: '',
        model: latest.model || '',
        updatedAgoSec,
      };
    }

    // 如果超过 25 秒没有任何日志写入，回到待机
    if (updatedAgoSec > 25) {
      return { ok: true, state: 'idle', label: '摸鱼休息中', tool: '', updatedAgoSec };
    }

    if (latest.type === 'USER_INPUT') {
      return { ok: true, state: 'thinking', label: '思考方案中...', tool: '', updatedAgoSec };
    }

    // 查找最近一条带 tool_calls 的 PLANNER_RESPONSE
    for (const item of recent) {
      if (item.type === 'PLANNER_RESPONSE' && Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
        const meaningful = item.tool_calls.find(
          (t) => t.name && t.name !== 'update_focus' && t.name !== 'update_steps'
        );
        const toolName = (meaningful || item.tool_calls[item.tool_calls.length - 1]).name || '';
        const act = mapToolToActivity(toolName);
        return {
          ok: true,
          state: act.state,
          label: act.label,
          tool: toolName,
          model: item.model || '',
          updatedAgoSec,
        };
      }
    }

    return {
      ok: true,
      state: 'thinking',
      label: '整理回复中...',
      tool: '',
      model: latest.model || '',
      updatedAgoSec,
    };
  } catch {
    return { ok: true, state: 'idle', label: '喝咖啡待机中', tool: '', updatedAgoSec: 999 };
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
    { id: '09', name: 'MediaBus', state: 'running' },
    { id: '10', name: 'ThemeCSS', state: 'running' },
    { id: '11', name: 'Verify', state: 'idle' },
    { id: '12', name: 'Archive', state: 'idle' },
  ];

  const fallback = {
    ok: true,
    state: 'idle',
    label: 'STANDBY',
    activityLevel: 0.35,
    kpi: {
      totalSteps: 0,
      toolCallsCount: 0,
      activeAgents: 2,
      totalAgents: 12,
      inputTokens: 0,
      outputTokens: 0,
      cacheTokens: 0,
      model: 'antigravity',
      updatedAgoSec: 999,
    },
    sources: [
      { id: 'SYS-01', name: 'daemon.mjs', progress: 0.92, kind: 'SYS' },
      { id: 'SYS-02', name: 'injector.js', progress: 0.88, kind: 'SYS' },
      { id: 'SYS-03', name: 'config.json', progress: 1.0, kind: 'CFG' },
      { id: 'SYS-04', name: 'cdp-stream', progress: 0.95, kind: 'NET' },
    ],
    events: [],
    runtimeCode: {
      file: 'daemon.mjs · 09 MediaBus',
      lines: [
        '// Antigravity Agent Ops Dispatch Center',
        '// Listening on local transcript & CDP event stream...',
      ],
    },
    roster: defaultRoster,
  };

  try {
    if (!fs.existsSync(BRAIN_DIR)) return fallback;
    let latestFile = null;
    let latestMtime = 0;
    for (const entry of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const logPath = path.join(BRAIN_DIR, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(logPath);
        if (st.mtimeMs > latestMtime) {
          latestMtime = st.mtimeMs;
          latestFile = logPath;
        }
      } catch {
        // ignore
      }
    }
    if (!latestFile) return fallback;

    const updatedAgoSec = Math.max(0, Math.round((Date.now() - latestMtime) / 1000));
    const stat = fs.statSync(latestFile);
    const readSize = Math.min(stat.size, 98304);
    const fd = fs.openSync(latestFile, 'r');
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);

    const rawLines = buf
      .toString('utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('{'));
    const entries = [];
    for (const line of rawLines) {
      try {
        entries.push(JSON.parse(line));
      } catch {
        // skip truncated boundary line
      }
    }
    if (entries.length === 0) return fallback;

    const status = readLatestAgentStatus();
    const sourcesMap = new Map();
    const events = [];
    let toolCallsCount = 0;
    let totalSteps = entries[entries.length - 1]?.step_index || entries.length;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheTokens = 0;
    let model = status.model || 'gemini-4';
    let lastCodeTitle = 'runtime.log · 06 Planner';
    let lastCodeLines = [];

    const activeRosterStates = new Map();
    const tagFromTool = (name) => {
      const n = (name || '').toLowerCase();
      if (n.includes('edit') || n.includes('write')) return { tag: 'EDIT', slot: '03', st: 'writing' };
      if (n.includes('command') || n.includes('terminal')) return { tag: 'EXEC', slot: '04', st: 'running' };
      if (n.includes('read') || n.includes('list')) return { tag: 'READ', slot: '02', st: 'reading' };
      if (n.includes('search') || n.includes('web') || n.includes('tavily')) return { tag: 'FETCH', slot: '05', st: 'running' };
      if (n.includes('browser') || n.includes('subagent')) return { tag: 'AGENT', slot: '08', st: 'running' };
      return { tag: 'BUILD', slot: '06', st: 'running' };
    };

    for (const item of entries) {
      if (item.model) model = item.model;
      if (typeof item.input_tokens === 'number') inputTokens = item.input_tokens;
      if (typeof item.output_tokens === 'number') outputTokens = item.output_tokens;
      if (typeof item.cache_read_tokens === 'number') cacheTokens = item.cache_read_tokens;

      const ts = (item.created_at || '').slice(11, 19);
      if (item.type === 'PLANNER_RESPONSE' && Array.isArray(item.tool_calls)) {
        for (const tc of item.tool_calls) {
          if (!tc?.name || tc.name === 'update_focus' || tc.name === 'update_steps') continue;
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
          if (!sourcesMap.has(targetLabel)) {
            sourcesMap.set(targetLabel, {
              id: `${info.tag.slice(0, 3)}-${String(sourcesMap.size + 1).padStart(2, '0')}`,
              name: targetLabel.slice(0, 22),
              progress: 0.65 + ((sourcesMap.size * 13) % 35) / 100,
              kind: info.tag,
            });
          }
          activeRosterStates.set(info.slot, info.st);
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
    while (sources.length < 8) {
      const idx = sources.length + 1;
      sources.push({
        id: `SRC-0${idx}`,
        name: ['transcript.jsonl', 'cdp-bridge.mjs', 'daemon.mjs', 'injector.js', 'config.json', 'base.zh-CN.json', 'ops.html', 'event-bus'][idx - 1],
        progress: 0.72 + ((idx * 7) % 28) / 100,
        kind: 'SYS',
      });
    }

    const isLive = status.state !== 'idle' && updatedAgoSec <= 15;
    const roster = defaultRoster.map((r) => {
      if (isLive && activeRosterStates.has(r.id)) {
        return { ...r, state: activeRosterStates.get(r.id) };
      }
      if (isLive && r.id === '06') return { ...r, state: 'running' };
      if (r.id === '09' || r.id === '10') return { ...r, state: 'running' };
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

export function startMediaServer(port = 9223) {
  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const urlPath = parsedUrl.pathname;

    // 0. 实时 Agent 工作状态（供像素办公室 & 指挥大屏可视化使用）
    if (urlPath === '/agent-status' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(readLatestAgentStatus()));
      return;
    }

    if (urlPath === '/agent-telemetry' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(readAgentTelemetry()));
      return;
    }

    if (urlPath === '/token-usage' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(readTokenUsageSummary()));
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
      const child = spawn('open', [`http://127.0.0.1:${port}/ops`], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, url: `http://127.0.0.1:${port}/ops` }));
      return;
    }

    // 0.5 手动同步上游基础中文词库（使用 macOS 原生 curl 走系统证书与代理，绝不自动后台联网）
    if (urlPath === '/sync-dict' && req.method === 'POST') {
      try {
        const beforeCount = Object.keys(loadMergedDict()).length;
        const curlRes = spawnSync('curl', ['-fsSL', '--max-time', '15', UPSTREAM_DICT_URL], {
          encoding: 'utf8',
          maxBuffer: 10 * 1024 * 1024,
        });
        if (curlRes.status !== 0 || !curlRes.stdout) {
          throw new Error(curlRes.stderr?.trim() || `curl exit ${curlRes.status}`);
        }
        const parsed = JSON.parse(curlRes.stdout);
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
        const result = accountManager.getStatus({ allowInteraction });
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
        const result = accountManager.saveCurrent({ alias: body?.alias || '' });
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
        const result = accountManager.renameAccount({ id: body?.id, alias: body?.alias });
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
        const result = accountManager.removeAccount({ id: body?.id });
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (urlPath === '/accounts/switch' && req.method === 'POST') {
      try {
        if (accountManager.isSwitching()) {
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(JSON.stringify({ ok: false, error: '正在切换账号，请稍候' }));
          return;
        }
        const body = await readJsonBody(req);
        const id = typeof body?.id === 'string' ? body.id.trim() : '';
        const check = accountManager.validateSwitchTarget(id);
        if (!check.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(JSON.stringify(check));
          return;
        }
        const backupRes = accountManager.backupCurrentBeforeAction();
        if (!backupRes.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(JSON.stringify(backupRes));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: true, switching: true, id }));
        setTimeout(() => {
          accountManager.switchTo({ id, relaunch: true, skipBackup: true }).then((result) => {
            if (!result.ok) {
              console.error('[agy-zh] 切换账号失败:', result.error);
            } else {
              console.log(`[agy-zh] 已切换账号至 ${result.switchedTo?.alias || result.switchedTo?.email || id}`);
            }
          }).catch((err) => {
            console.error('[agy-zh] 切换账号异常:', err);
          });
        }, 150);
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
      return;
    }

    if (urlPath === '/accounts/add-new' && req.method === 'POST') {
      try {
        if (accountManager.isSwitching()) {
          res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(JSON.stringify({ ok: false, error: '正在切换账号，请稍候' }));
          return;
        }
        const backupRes = accountManager.backupCurrentBeforeAction();
        if (!backupRes.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
          res.end(JSON.stringify(backupRes));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: true, switching: true }));
        setTimeout(() => {
          accountManager.addNewAccount({ relaunch: true, skipBackup: true }).then((result) => {
            if (!result.ok) {
              console.error('[agy-zh] 添加新账号重置登录态失败:', result.error);
            } else {
              console.log('[agy-zh] 已备份当前账号并重启 Antigravity 至登录页');
            }
          }).catch((err) => {
            console.error('[agy-zh] 添加新账号异常:', err);
          });
        }, 150);
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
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
      const picked = pickMacFiles();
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
      const folder = pickMacFolder();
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
      } catch {
        res.writeHead(404);
        res.end('File unreadable');
        return;
      }
      const total = stat.size;
      const contentType = getContentType(targetPath);
      const range = req.headers.range;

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
        const match = range.match(/bytes=(\d*)-(\d*)/);
        const start = match && match[1] ? Number.parseInt(match[1], 10) : 0;
        const end =
          match && match[2]
            ? Math.min(Number.parseInt(match[2], 10), total - 1)
            : total - 1;
        if (start >= total || start > end) {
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
        pipeFileStream(fs.createReadStream(targetPath));
      }
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  server.on('error', (err) => {
    console.error(`[agy-zh] 本地媒体服务监听失败 (127.0.0.1:${port}):`, err.message);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`[agy-zh] 本地插件服务已启动: http://127.0.0.1:${port}`);
  });
  return server;
}

export function buildInjectionExpression(config, dict) {
  const injectorSource = fs.readFileSync(INJECTOR_FILE, 'utf8').trim();
  const mediaPort = config.mediaPort || 9223;
  const lib = listMediaLibrary(config);
  const payload = JSON.stringify({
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

export async function injectOnce(port) {
  const config = loadConfig();
  const cdpPort = port || (await discoverCdpPort(config.cdpPort));
  if (!cdpPort) {
    return { ok: false, reason: 'no-cdp-port', injected: 0 };
  }

  const targets = await listTargets(cdpPort, config.mediaPort || 9223);
  const dict = loadMergedDict();
  const expr = buildInjectionExpression(config, dict);
  let injected = 0;

  for (const target of targets) {
    const client = new CdpClient(target.webSocketDebuggerUrl);
    try {
      await client.connect();
      await client.evaluate(expr);
      injected++;
    } catch {
      // ignore transient target errors
    } finally {
      client.close();
    }
  }
  return { ok: true, port: cdpPort, totalTargets: targets.length, injected };
}

function parseEtimeSeconds(etimeStr) {
  const trimmed = etimeStr.trim();
  let days = 0;
  let rest = trimmed;
  if (trimmed.includes('-')) {
    const [d, r] = trimmed.split('-');
    days = Number.parseInt(d, 10) || 0;
    rest = r;
  }
  const parts = rest.split(':').map((n) => Number.parseInt(n, 10) || 0);
  if (parts.length === 2) {
    return days * 86400 + parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return Number.POSITIVE_INFINITY;
}

function findMainAntigravityProcess() {
  const res = spawnSync('ps', ['-ax', '-o', 'pid=,etime=,command='], {
    encoding: 'utf8',
  });
  if (res.status !== 0 || !res.stdout) return null;

  for (const line of res.stdout.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+([0-9:-]+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number.parseInt(match[1], 10);
    const etimeSec = parseEtimeSeconds(match[2]);
    const cmd = match[3];
    if (cmd.startsWith(ANTIGRAVITY_BIN) && !cmd.includes('--type=')) {
      return {
        pid,
        etimeSec,
        hasCdp: cmd.includes('--remote-debugging-port'),
      };
    }
  }
  return null;
}

export async function quitAntigravity({ timeoutMs = 10000 } = {}) {
  const initial = findMainAntigravityProcess();
  if (!initial) return { ok: true, alreadyStopped: true };

  try {
    spawnSync('osascript', ['-e', 'tell application "Antigravity" to quit'], {
      stdio: 'ignore',
      timeout: 3000,
    });
  } catch {
    // fallback to SIGTERM below
  }

  const startAt = Date.now();
  let sentTerm = false;
  while (Date.now() - startAt < timeoutMs) {
    const proc = findMainAntigravityProcess();
    if (!proc) return { ok: true };
    if (!sentTerm && Date.now() - startAt >= 2500) {
      sentTerm = true;
      try {
        process.kill(proc.pid, 'SIGTERM');
      } catch {
        // ignore if already gone
      }
    }
    await sleep(250);
  }

  if (!findMainAntigravityProcess()) return { ok: true };
  return {
    ok: false,
    error: 'Antigravity 未能在规定时间内退出，已取消切换以防凭据损坏',
  };
}

export function launchAntigravity(cdpPort = 9222) {
  const port = Number(cdpPort) || 9222;
  const child = spawn(
    'open',
    ['-a', '/Applications/Antigravity.app', '--args', `--remote-debugging-port=${port}`],
    {
      detached: true,
      stdio: 'ignore',
    }
  );
  child.unref();
  return { ok: true, port };
}

export const accountManager = createAccountManager({
  lifecycle: {
    quitAntigravity,
    launchAntigravity: () => launchAntigravity(loadConfig().cdpPort || 9222),
  },
});

async function tryAutoRelaunchWithCdp(cdpPort) {
  const proc = findMainAntigravityProcess();
  if (!proc || proc.hasCdp) return false;
  if (proc.etimeSec > 20) return false;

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
    if (!findMainAntigravityProcess()) break;
  }

  if (findMainAntigravityProcess()) {
    console.log('[agy-zh] 原进程未在预期时间内退出，跳过重拉起。');
    return false;
  }

  launchAntigravity(cdpPort);
  return true;
}

export async function runDaemon() {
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
      cachedExpr = buildInjectionExpression(cfg, dict);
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
  const mediaServer = startMediaServer(initialConfig.mediaPort || 9223);

  const disposeEntry = (entry) => {
    if (!entry) return;
    if (entry.navTimer) {
      clearTimeout(entry.navTimer);
      entry.navTimer = null;
    }
    entry.client.close();
  };

  const cleanupAll = () => {
    for (const entry of clients.values()) {
      disposeEntry(entry);
    }
    clients.clear();
  };

  process.on('SIGINT', () => {
    cleanupAll();
    mediaServer.close();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanupAll();
    mediaServer.close();
    process.exit(0);
  });

  console.log('[agy-zh] 守护进程已启动，正在监听 Antigravity CDP 端口...');

  while (true) {
    const config = loadConfig();
    const port = await discoverCdpPort(config.cdpPort);

    if (!port) {
      cleanupAll();
      const now = Date.now();
      if (config.autoRelaunchCdp && !accountManager.isSwitching() && now - lastRelaunchAt > 60000) {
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
        const entry = { client, url: target.url, navTimer: null };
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
            if (entry.navTimer) clearTimeout(entry.navTimer);
            entry.navTimer = setTimeout(() => {
              entry.navTimer = null;
              if (!client.isOpen()) return;
              client.evaluate(getLatestExpr()).catch(() => {});
            }, 250);
          });
          await client.evaluate(getLatestExpr());
          clients.set(target.id, entry);
        } catch {
          disposeEntry(entry);
        }
      } else if (shouldReinject) {
        const entry = clients.get(target.id);
        try {
          await entry.client.evaluate(getLatestExpr());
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
