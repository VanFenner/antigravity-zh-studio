import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { allowRequest, createSession, readJsonBody, parseByteRange } from '../src/local-service.mjs';
import { accountJobBusy, runAccountJob } from '../src/account-jobs.mjs';

const host = '127.0.0.1:9223';
const origin = 'http://127.0.0.1:45555';
const session = createSession();
session.origins.add(origin);
function check(route, method, headers) {
  const response = new Map();
  const ok = allowRequest({method, headers: {host, ...headers}}, {setHeader(k,v) {response.set(k,v)}},
    new URL(route, 'http://' + host), session);
  return {ok, response};
}
test('API requests require verified origin plus the current ephemeral session', () => {
  const valid = {origin, 'x-studio-session': session.key, 'content-type': 'application/json'};
  for (const [route, method] of [['/accounts', 'GET'], ['/accounts/rename','POST'], ['/config','POST']]) {
    assert.equal(check(route,method,valid).ok,true);
    for (const headers of [{}, {origin}, {...valid, origin:'null'}, {...valid, host:'other'},
        {...valid, origin:'https://example.org'}, {...valid,'x-studio-session':createSession().key}]) {
      assert.equal(check(route,method,headers).ok,false);
    }
  }
  assert.equal(check('/accounts/rename','POST',{...valid,'content-type':'text/plain'}).ok,false);
  assert.equal(check('/accounts','OPTIONS',{origin}).response.get('Access-Control-Allow-Origin'),origin);
  assert.equal(check('/accounts','OPTIONS',{origin:'https://example.org'}).ok,false);
  assert.equal(check('/media','GET',{origin}).ok,true);
  assert.equal(check('/media','GET',{}).ok,false);
});
test('standalone OPS can read its two data feeds only', () => {
  const fromOps = {'sec-fetch-site':'same-origin', referer:'http://'+host+'/ops'};
  for (const route of ['/ops','/token-usage','/agent-telemetry']) assert.equal(check(route,'GET',fromOps).ok,true);
  for (const route of ['/accounts','/media-list','/config']) assert.equal(check(route,'GET',fromOps).ok,false);
});
test('JSON handles every UTF-8 split, rejects malformed input and caps bytes', async () => {
  const obj = { alias: '中文账号 🐦', path: '/测试/背景图.png' };
  const raw = Buffer.from(JSON.stringify(obj));
  for (let i = 1; i < raw.length; i++) {
    assert.deepEqual(await readJsonBody(Readable.from([raw.subarray(0,i),raw.subarray(i)])),obj);
  }
  await assert.rejects(readJsonBody(Readable.from([Buffer.from([0xff])])));
  await assert.rejects(readJsonBody(Readable.from([Buffer.from(JSON.stringify({alias:'字'.repeat(6000)}))])),/too large/);
});
test('byte ranges handle suffixes, clipping, empty files and invalid ranges', () => {
  for (const [value,start,end] of [['bytes=-100',900,999],['bytes=990-',990,999],
    ['bytes=22-22',22,22],['bytes=-3000',0,999],['bytes=300-2000',300,999]]) {
    assert.deepEqual(parseByteRange(value,1000),{start,end});
  }
  for (const v of ['bytes=-0','bytes=1000-','bytes=9-4','bytes=-']) assert.ok(parseByteRange(v,1000).invalid);
  assert.ok(parseByteRange('bytes=0-',0).invalid);
  assert.equal(parseByteRange('bytes=1-2,5-6',1000),null);
});
test('worker bridge remains responsive and rejects competing changes',async () => {
  const daemon = new URL('../src/daemon.mjs', import.meta.url);
  const worker = new URL('../src/account-worker.mjs', import.meta.url);
  const module = new URL('data:text/javascript,' + encodeURIComponent(`
    import { accountManager } from ${JSON.stringify(daemon.href)};
    accountManager.switchTo = async ({onReady}) => {
      await onReady();
      return {ok:true};
    };
    await import(${JSON.stringify(worker.href)});`));
  const pending = runAccountJob('switchTo', {}, () => true, module);
  assert.equal(accountJobBusy(),true);
  assert.equal((await runAccountJob('addNewAccount', {}, null, module)).ok,false);
  assert.equal((await pending).ok,true);
  assert.equal(accountJobBusy(),false);
  const cancelled = await runAccountJob('switchTo', {}, () => false, module);
  assert.equal(cancelled.ok, false);
  assert.match(cancelled.error, /已取消/);
});
