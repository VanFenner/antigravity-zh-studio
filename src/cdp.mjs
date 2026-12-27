import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ANTIGRAVITY_USER_DATA_DIR = path.join(
  os.homedir(),
  'Library',
  'Application Support',
  'Antigravity'
);

export const DEVTOOLS_ACTIVE_PORT_FILE = path.join(
  ANTIGRAVITY_USER_DATA_DIR,
  'DevToolsActivePort'
);

/**
 * 读取 Antigravity 当前激活的 CDP 调试端口。
 * 优先读取 DevToolsActivePort，若不存在则探测默认端口。
 */
export async function discoverCdpPort(fallbackPort = 9222) {
  if (fs.existsSync(DEVTOOLS_ACTIVE_PORT_FILE)) {
    try {
      const content = fs.readFileSync(DEVTOOLS_ACTIVE_PORT_FILE, 'utf8').trim();
      const port = Number.parseInt(content.split(/\r?\n/)[0], 10);
      if (Number.isInteger(port) && port > 0 && port < 65536) {
        const ok = await probeCdpPort(port);
        if (ok) return port;
      }
    } catch {
      // ignore read errors
    }
  }
  if (fallbackPort && (await probeCdpPort(fallbackPort))) {
    return fallbackPort;
  }
  return null;
}

export async function probeCdpPort(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      redirect: 'error', signal: AbortSignal.timeout(800),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function isAntigravityUiTarget(target, mediaPort = 9223) {
  if (!target || !target.webSocketDebuggerUrl) return false;
  if (target.type !== 'page' && target.type !== 'app') return false;
  try {
    const url = new URL(target.url);
    if (!['http:', 'https:'].includes(url.protocol) || !['localhost','127.0.0.1'].includes(url.hostname) ||
        !url.port || url.username || url.password || Number(url.port) === Number(mediaPort)) return false;
    if (/^\/app\/?$/.test(url.pathname)) return true;
    return /antigravity/i.test(target.title || '') &&
      /^\/(?:c(?:\/[^/]+)?|index\.html|workspace(?:\/[^/]+)?|agent|manager|chat)?\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export async function listTargets(port, mediaPort = 9223) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    redirect: 'error', signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/list failed with status ${res.status}`);
  }
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  const candidates = targets.filter(t => {
    if (!isAntigravityUiTarget(t, mediaPort)) return false;
    try {
      const ws = new URL(t.webSocketDebuggerUrl);
      return ws.protocol === 'ws:' && ['127.0.0.1', 'localhost'].includes(ws.hostname) &&
        !ws.username && !ws.password && Number(ws.port) === Number(port) &&
        ws.pathname === '/devtools/page/' + t.id;
    } catch {
      return false;
    }
  });
  if (!candidates.length) return [];
  const origins = await verifiedOrigins(port, candidates);
  return candidates.filter(t => origins.has(new URL(t.url).origin));
}

/**
 * 轻量级原生 WebSocket CDP 客户端（零第三方依赖）。
 */
export class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
  }

  async connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let settled = false;

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
        reject(new Error('CDP WebSocket connect timeout'));
      }, timeoutMs);

      const onOpen = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(this);
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err instanceof Error ? err : new Error('WebSocket connection error'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        ws.removeEventListener('open', onOpen);
        ws.removeEventListener('error', onError);
      };

      ws.addEventListener('open', onOpen);
      ws.addEventListener('error', onError);

      ws.addEventListener('message', (event) => {
        let msg;
        try {
          msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
        } catch {
          return;
        }
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej, timer } = this.pending.get(msg.id);
          clearTimeout(timer);
          this.pending.delete(msg.id);
          if (msg.error) {
            rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            res(msg.result);
          }
        } else if (msg.method) {
          for (const handler of this.eventHandlers) {
            try {
              handler(msg.method, msg.params || {});
            } catch {
              // ignore handler error
            }
          }
        }
      });

      ws.addEventListener('close', () => {
        for (const [, pending] of this.pending) {
          clearTimeout(pending.timer);
          pending.reject(new Error('WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  onEvent(handler) {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  send(method, params = {}, timeoutMs = 5000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('WebSocket is not open'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: false,
      returnByValue: true,
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || 'Runtime.evaluate exception');
    }
    return res?.result?.value;
  }

  isOpen() {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  close() {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('WebSocket closed'));
    }
    this.pending.clear();
    this.eventHandlers.clear();
    if (
      this.ws &&
      (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
    ) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

// The UI port changes on each launch. Match both listeners to the same installed
// app instead of treating all local sites (or every file:// tab) as application UI.
export function ownedUiOrigins(port, candidates, listeners, processes) {
  const owners = new Map();
  let pid;
  for (const line of listeners.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    const socket = /^n(?:127\.0\.0\.1|\[::1\]):(\d+)$/.exec(line);
    if (socket && pid) owners.set(Number(socket[1]), pid);
  }
  const main = owners.get(Number(port));
  const app = '/Applications/Antigravity.app/Contents/';
  const allowed = new Set();
  let verified = false;
  for (const row of processes.split('\n')) {
    const match = row.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const [, child, parent, command] = match;
    if (Number(child) === main && command === app + 'MacOS/Antigravity') verified = true;
    if (Number(parent) === main && command === app + 'Resources/bin/language_server') {
      allowed.add(Number(child));
    }
  }
  if (!verified) return new Set();
  allowed.add(main);
  const result = new Set();
  for (const target of candidates) {
    const url = new URL(target.url);
    if (allowed.has(owners.get(Number(url.port)))) result.add(url.origin);
  }
  return result;
}

async function verifiedOrigins(port, candidates) {
  const ports = new Set([Number(port), ...candidates.map(t => Number(new URL(t.url).port))]);
  const [listeners, processes] = await Promise.all([
    execute('/usr/sbin/lsof', ['-nP', ...Array.from(ports, p => '-iTCP:' + p), '-sTCP:LISTEN', '-Fpn'], {timeout: 3000}),
    execute('/bin/ps', ['-ax', '-o', 'pid=,ppid=,comm='], {timeout: 3000, maxBuffer: 4 * 1024 * 1024}),
  ]);
  return ownedUiOrigins(port, candidates, listeners.stdout, processes.stdout);
}

export function guardInjection(target, expression) {
  const url = new URL(target.url);
  // Check again at execution time in case the renderer has already navigated.
  return '(location.origin === ' + JSON.stringify(url.origin) +
    ' && location.pathname === ' + JSON.stringify(url.pathname) +
    ') ? (' + expression.trim().replace(/;$/, '') + ') : null';
}
