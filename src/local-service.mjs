import { Worker } from 'node:worker_threads';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const jsonType = /^application\/json(?:\s*;|$)/i;
const media = new Set(['/media','/bg-video']);
const dashboardReads = new Set(['/token-usage','/agent-telemetry']);

// Created per daemon start. Only verified Antigravity targets receive the session in memory.
export function createSession() {
  return { key: randomBytes(32).toString('hex'), origins: new Set() };
}

export function allowRequest(req, res, url, session) {
  const origin = req.headers.origin;
  const method = req.method;
  const route = url.pathname;
  const host = req.headers.host;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Vary','Origin');
  if (host !== url.host || !['localhost','127.0.0.1'].includes(url.hostname)) return false;
  if (origin && !session.origins.has(origin) && origin !== url.origin) return false;
  if (origin && session.origins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Access-Control-Allow-Methods','GET, POST, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers','Content-Type, X-Studio-Session, Range');
    if (method === 'OPTIONS') return true;
  }
  const site = req.headers['sec-fetch-site'];
  // Standalone dashboard has no account capability. Reads are restricted to its own page.
  if (method === 'GET' && route === '/ops') {
    res.setHeader('Referrer-Policy','same-origin');
    return !site || ['none','same-origin','same-site'].includes(site);
  }
  if (method === 'GET' && dashboardReads.has(route) && site === 'same-origin' &&
      req.headers.referer === url.origin + '/ops') return true;
  if (!origin || !session.origins.has(origin)) return false;
  if (media.has(route) && (method === 'GET' || method === 'HEAD')) {
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return true;
  }
  if (method === 'POST' && !jsonType.test(req.headers['content-type'] || '')) return false;
  const presented = Buffer.from(req.headers['x-studio-session'] || '');
  const expected = Buffer.from(session.key);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

export async function readJsonBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 16384) throw new Error('Body too large');
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  const data = JSON.parse(text || '{}');
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected JSON object');
  return data;
}

// One byte range per request. Ignore unsupported units and multipart requests.
export function parseByteRange(value, size) {
  if (!value || !/^bytes=/i.test(value) || value.includes(',')) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2]) || !size) return { invalid: true };
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start >= size || start > end) return { invalid: true };
  return { start, end };
}

// Keep the transcript cache in one worker, coalescing simultaneous refreshes
// from the panel, desktop widget and OPS dashboard.
export function createTelemetryReader() {
  let worker;
  const pending = new Map();
  function stop() {
    const current = worker;
    worker = null;
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.resolve({ ok: false });
    }
    pending.clear();
    current?.terminate();
  }
  function start() {
    const instance = new Worker(new URL('./telemetry-worker.mjs', import.meta.url), { execArgv: [] });
    instance.on('message', ({ route, result }) => {
      const job = pending.get(route);
      if (worker !== instance || !job) return;
      clearTimeout(job.timer);
      pending.delete(route);
      job.resolve(result);
    });
    const failed = () => { if (worker === instance) stop(); };
    instance.once('error', failed);
    instance.once('exit', failed);
    return instance;
  }
  function read(route) {
    if (pending.has(route)) return pending.get(route).promise;
    worker ??= start();
    const { promise, resolve } = Promise.withResolvers();
    pending.set(route, { promise, resolve, timer: setTimeout(stop, 30000) });
    worker.postMessage(route);
    return promise;
  }
  return { read, stop };
}
