import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Exercise the CLI dispatcher with in-memory doubles for every external dependency.
const source = fs.readFileSync(new URL('../cli.mjs', import.meta.url), 'utf8');
const code = new vm.Script('(async () => {\n' + source.slice(source.indexOf('const PLIST_LABEL')) + '\n})()');

async function cli(args, opts = {}) {
  const { fail, port = 9222, result = { ok: true, totalTargets: 1, injected: 1 }, targets = [1] } = opts;
  let loaded = opts.loaded ?? true;
  let present = loaded;
  const calls = [], output = [], saves = [];
  const process = { argv: ['node', 'cli.mjs', ...args], execPath: 'fake-node', exitCode: 0,
    exit(code) { this.exitCode = code; throw new Error('exit'); } };
  const log = value => output.push(value);
  await code.runInNewContext({
    path, process, console: { log, error: log, warn: log }, os: { homedir: () => '/mock' },
    fs: {
      existsSync: file => !file.endsWith('.plist') || present, mkdirSync() {},
      statSync: () => ({ isFile: () => true }),
      writeFileSync() { present = true; }, unlinkSync() { present = false; },
      readdirSync: () => ['new.mjs', 'nested/example.js', 'ops.html'], readFileSync: () => '{}',
    },
    ROOT_DIR: '/mock/test', ANTIGRAVITY_BIN: '/mock/bin', BASE_DICT_FILE: 'a', CUSTOM_DICT_FILE: 'b',
    loadConfig: () => ({ cdpPort: 9222, mediaPort: 9444 }), loadMergedDict: () => ({}),
    saveConfig: patch => saves.push(patch), getMediaType: () => 'video',
    discoverCdpPort: async () => port, listTargets: async (_, mediaPort) => {
      assert.equal(mediaPort, 9444);
      if (fail === 'listTargets') throw new Error('offline');
      return targets;
    },
    setTimeout: callback => callback(), launchAntigravity: async () => ({ ok: fail !== 'launch', error: '模拟启动失败' }),
    injectOnce: async () => result,
    spawnSync(cmd, [action, file]) {
      calls.push([cmd, action, file]);
      if (fail === action) return { status: 1, stderr: '模拟失败' };
      if (action === 'load') loaded = !opts.noStart;
      if (action === 'unload') loaded = false;
      return { status: 0, stdout: 'PID\tStatus\tLabel\n' + (loaded ? '12\t0\tcom.antigravity.zh-studio\n' : '') };
    },
  });
  return { exit: process.exitCode, text: output.join('\n'), present, loaded, saves, calls };
}

test('install and uninstall verify LaunchAgent transitions and preserve plist if unload fails', async () => {
  for (const opts of [{ fail: 'load' }, { noStart: true }, { fail: 'list' }]) {
    const res = await cli(['install'], opts);
    assert.equal(res.exit, 1);
    assert.doesNotMatch(res.text, /安装完成/);
  }
  const failed = await cli(['uninstall'], { fail: 'unload' });
  assert.equal(failed.exit, 1);
  assert.equal(failed.present, true);
  assert.equal((await cli(['install'], { loaded: false })).exit, 0);
  const removed = await cli(['uninstall']);
  assert.equal(removed.exit, 0);
  assert.equal(removed.present, false);
});

test('inject and launch report absent targets, partial failures, launch failures and timeouts', async () => {
  for (const cmd of ['inject', 'launch']) {
    for (const reason of ['partial', 'no-targets', 'injection-failed', 'cdp-unavailable', 'no-cdp-port']) {
      const res = await cli([cmd], { result: { ok: false, reason, injected: 0, totalTargets: 1 } });
      assert.equal(res.exit, 1, cmd + ' ' + reason);
    }
    assert.equal((await cli([cmd])).exit, 0);
  }
  assert.equal((await cli(['launch'], { port: null, fail: 'launch' })).exit, 1);
  assert.equal((await cli(['launch'], { port: null })).exit, 1);
});

test('settings remain saved on failed injection, without a false success message', async () => {
  for (const args of [['lang', 'en'], ['fx', 'on'], ['video', 'off'], ['video', 'clip.mp4'], ['opacity', '0.3']]) {
    const result = { ok: false, reason: 'partial', injected: 1, totalTargets: 2 };
    const res = await cli(args, { result });
    assert.equal(res.exit, 1);
    assert.equal(res.saves.length, 1);
    assert.match(res.text, /已保存/);
    assert.match(res.text, /1\/2/);
    assert.equal((await cli(args)).exit, 0);
  }
});

test('status uses configured media port and distinguishes failed discovery from no matching page', async () => {
  assert.equal((await cli(['status'])).exit, 0);
  for (const opts of [{ fail: 'listTargets' }, { targets: [] }, { fail: 'list' }, { port: null }]) {
    assert.equal((await cli(['status'], opts)).exit, 1);
  }
});

test('check discovers all source scripts including nested directories', async () => {
  const result = await cli(['check']);
  assert.deepEqual(result.calls.map(c => c[2]), [
    '/mock/test/cli.mjs', '/mock/test/src/nested/example.js', '/mock/test/src/new.mjs',
  ]);
});
