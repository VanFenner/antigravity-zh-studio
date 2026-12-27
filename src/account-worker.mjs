import { parentPort, workerData } from 'node:worker_threads';
import { accountManager } from './daemon.mjs';

const { action, args } = workerData;
if (action === 'switchTo' || action === 'addNewAccount') {
  args.onReady = () => new Promise((resolve, reject) => {
    parentPort.once('message', proceed => {
      if (proceed) setTimeout(resolve, 150);
      else reject(new Error('操作已取消'));
    });
    parentPort.postMessage({ ready: true });
  });
}
try {
  const result = await accountManager[action](args);
  parentPort.postMessage({ result });
} catch (error) {
  parentPort.postMessage({ result: { ok: false, error: error.message } });
}
