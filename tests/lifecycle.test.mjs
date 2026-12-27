import test from 'node:test';
import assert from 'node:assert/strict';
import { findMainAntigravityProcess, launchAntigravity, quitAntigravity, ANTIGRAVITY_BIN } from '../src/lifecycle.mjs';

const stopped = () => ({ state: 'stopped' });
const running = () => ({ state: 'running', pid: 1234 });
const unknown = () => ({ state: 'unknown' });
const noop = async () => {};
test('failed or invalid process listings are not proof of exit', async () => {
  for (const execute of [() => { throw Error('ps failed'); }, () => ({ stdout: '' }), () => ({ stdout: 'unknown' })]) {
    assert.equal((await findMainAntigravityProcess(execute)).state, 'unknown');
  }
  assert.equal((await findMainAntigravityProcess(() => ({stdout:'23 02:05 /usr/bin/other'}))).state, 'stopped');
  const p = await findMainAntigravityProcess(() => ({stdout:'23 02:05 '+ANTIGRAVITY_BIN+' --remote-debugging-port=9222'}));
  assert.deepEqual(p, {state:'running',pid:23,etimeSec:125,hasCdp:true});
});
test('quit fails closed before and during polling, protects a replacement process', async () => {
  for (const results of [[unknown()], [running(), unknown()], [running(), {state:'running',pid:77}]]) {
    const result = await quitAntigravity({ inspect: () => results.shift(), canQuit: () => true, execute: noop });
    assert.equal(result.ok, false);
  }
  assert.equal((await quitAntigravity({inspect:stopped})).alreadyStopped,true);
  assert.equal((await quitAntigravity({inspect:running,canQuit:()=>false})).ok,false);
});
test('launch requires both a successful open and a verified application process', async () => {
  assert.equal((await launchAntigravity(9222,{ execute: () => {throw Error('open exit 1')}, inspect:running })).ok,false);
  for (const inspect of [unknown, stopped, running]) {
    const result=await launchAntigravity(9222,{execute:noop,inspect,timeoutMs:0});
    assert.equal(result.ok,inspect===running);
  }
});
