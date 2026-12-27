import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const exec = promisify(execFile);
export const ANTIGRAVITY_BIN = '/Applications/Antigravity.app/Contents/MacOS/Antigravity';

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

export async function findMainAntigravityProcess(execute = exec) {
  let rows;
  try {
    const { stdout } = await execute('/bin/ps', ['-ax', '-o', 'pid=,etime=,command='], {
      encoding: 'utf8', timeout: 3000, maxBuffer: 8 * 1024 * 1024,
    });
    rows = stdout.trim().split(/\r?\n/);
  } catch {
    return { state: 'unknown' };
  }
  let parsed = false;
  for (const row of rows) {
    const match = row.trim().match(/^(\d+)\s+([0-9:-]+)\s+(.+)$/);
    if (!match) {
      if (row.includes(ANTIGRAVITY_BIN)) return { state: 'unknown' };
      continue;
    }
    parsed = true;
    const [, pid, elapsed, cmd] = match;
    if ((cmd === ANTIGRAVITY_BIN || cmd.startsWith(ANTIGRAVITY_BIN + ' ')) && !cmd.includes('--type=')) {
      return { state: 'running', pid: Number(pid), etimeSec: parseEtimeSeconds(elapsed),
        hasCdp: cmd.includes('--remote-debugging-port') };
    }
  }
  return { state: parsed ? 'stopped' : 'unknown' };
}

export function hasPendingAccountQuery(pid, rows) {
  const servers = new Set();
  const clients = [];
  for (const line of rows.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const [, child, parent, command] = match;
    if (Number(parent) === pid && command === '/Applications/Antigravity.app/Contents/Resources/bin/language_server') {
      servers.add(child);
    }
    if (command === '/usr/bin/security') clients.push(parent);
  }
  return clients.some(parent => Number(parent) === pid || servers.has(parent));
}

export async function canRestartForAccounts(pid) {
  try {
    const { stdout } = await exec('/bin/ps', ['-ax', '-o', 'pid=,ppid=,comm='], { timeout: 3000 });
    return stdout.split('\n').some(row => Number(row.trim().split(/\s+/)[0]) === pid) &&
      !hasPendingAccountQuery(pid, stdout);
  } catch {
    return false;
  }
}

export async function quitAntigravity({
  timeoutMs = 10000, inspect = findMainAntigravityProcess, execute = exec, canQuit = canRestartForAccounts,
} = {}) {
  const unsure = { ok: false, error: '无法确认 Antigravity 进程状态，已停止切换' };
  const initial = await inspect();
  if (initial.state === 'stopped') return { ok: true, alreadyStopped: true };
  if (initial.state !== 'running') return unsure;
  if (!await canQuit(initial.pid)) {
    return { ok: false, error: '无法确认钥匙串请求已结束，请先处理系统提示，已取消重启' };
  }
  try {
    await execute('/usr/bin/osascript', ['-e', 'if application id "com.google.antigravity" is running then tell application id "com.google.antigravity" to quit'], { timeout: 5000 });
  } catch {
    // If the application was already closing, still verify exit. Never override a cancelled quit.
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await inspect();
    if (current.state === 'stopped') return { ok: true };
    if (current.state !== 'running' || current.pid !== initial.pid) return unsure;
    if (Date.now() >= deadline) return { ok: false, error: 'Antigravity 尚未退出，已停止切换，请先处理未保存的工作' };
    await sleep(250);
  }
}

export async function launchAntigravity(cdpPort = 9222, {
  execute = exec, inspect = findMainAntigravityProcess, timeoutMs = 10000,
} = {}) {
  const port = Number(cdpPort) || 9222;
  try {
    await execute('/usr/bin/open', ['-a', '/Applications/Antigravity.app', '--args',
      '--remote-debugging-port=' + port], { timeout: 10000 });
  } catch {
    return { ok: false, error: '系统未能启动 Antigravity，请手动打开' };
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const current = await inspect();
    if (current.state === 'running') return { ok: true, port };
    if (current.state === 'unknown' || Date.now() >= deadline) {
      return { ok: false, error: '未能确认 Antigravity 已启动，请检查应用窗口' };
    }
    await sleep(250);
  }
}
