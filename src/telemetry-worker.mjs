import { parentPort } from 'node:worker_threads';
import { readAgentTelemetry, readLatestAgentStatus, readTokenUsageSummary } from './daemon.mjs';

const readers = new Map([
  ['/agent-status', readLatestAgentStatus],
  ['/agent-telemetry', readAgentTelemetry],
  ['/token-usage', readTokenUsageSummary],
]);
parentPort.on('message', route => {
  try {
    parentPort.postMessage({ route, result: readers.get(route)() });
  } catch {
    parentPort.postMessage({ route, result: { ok: false } });
  }
});
