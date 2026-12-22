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
      signal: AbortSignal.timeout(800),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function isAntigravityUiTarget(target, mediaPort = 9223) {
  if (!target || !target.webSocketDebuggerUrl) return false;
  if (target.type !== 'page' && target.type !== 'app') return false;
  const url = String(target.url || '');
  const port = Number(mediaPort) || 9223;
  // 仅匹配 Antigravity 本地主界面，跳过内置浏览器打开的外部网页、data: 启动页及插件自身 /ops 页
  if (
    url.startsWith(`http://127.0.0.1:${port}/`) ||
    url.startsWith(`http://localhost:${port}/`)
  ) {
    return false;
  }
  return (
    url.startsWith('https://127.0.0.1:') ||
    url.startsWith('http://127.0.0.1:') ||
    url.startsWith('https://localhost:') ||
    url.startsWith('file://')
  );
}

export async function listTargets(port, mediaPort = 9223) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/list failed with status ${res.status}`);
  }
  const targets = await res.json();
  if (!Array.isArray(targets)) return [];
  return targets.filter((t) => isAntigravityUiTarget(t, mediaPort));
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
