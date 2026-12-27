import { Worker } from 'node:worker_threads';

// Keychain prompts can block osascript for tens of seconds. Keep credential data
// inside a single short-lived worker. Only the public UI result crosses this boundary.
const allowed = new Set(['getStatus','saveCurrent','removeAccount','renameAccount','switchTo','addNewAccount']);
let active = null;
export const accountJobBusy = () => active !== null;
export function runAccountJob(action, args, onReady, entry = new URL('./account-worker.mjs', import.meta.url)) {
  if (!allowed.has(action)) throw new Error('未知账号操作');
  if (active) {
    if (action === 'getStatus' && !args.allowInteraction && active.passive) return active.promise;
    return Promise.resolve({ ok: false, error: '其他账号操作尚未完成，请稍候' });
  }
  const promise = new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      workerData: { action, args }, execArgv: [],
    });
    worker.on('message', msg => {
      if (msg.ready) {
        try { worker.postMessage(onReady() === true); }
        catch { worker.postMessage(false); }
      } else resolve(msg.result);
    });
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('账号任务意外退出，请核实登录状态')));
  }).finally(() => { active = null; });
  active = { promise, passive: action === 'getStatus' && !args.allowInteraction };
  return promise;
}
