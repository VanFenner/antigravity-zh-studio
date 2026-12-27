import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { guardInjection, isAntigravityUiTarget, ownedUiOrigins } from '../src/cdp.mjs';
import { injectOnce } from '../src/daemon.mjs';

const ui = { id:'main', type:'page', title:'Antigravity', url:'http://127.0.0.1:41000/c/demo',
  webSocketDebuggerUrl:'ws://127.0.0.1:9222/devtools/page/main' };
test('exclude local HTML, preview sites, OPS and unrelated browser targets', () => {
  assert.ok(isAntigravityUiTarget(ui));
  for (const url of ['file:///tmp/report.html','http://127.0.0.1:5173/demo','https://localhost:8080/test',
      'http://127.0.0.1:9223/ops','https://example.org/app','malformed']) {
    assert.equal(isAntigravityUiTarget({...ui,url}),false);
  }
});
test('listener ownership must match both the app and its own language server', () => {
  const listeners = 'p10\nn127.0.0.1:9222\np11\nn127.0.0.1:41000';
  const procs = '10 1 /Applications/Antigravity.app/Contents/MacOS/Antigravity\n11 10 /Applications/Antigravity.app/Contents/Resources/bin/language_server';
  assert.ok(ownedUiOrigins(9222,[ui],listeners,procs).has(new URL(ui.url).origin));
  for(const other of [procs.replace('11 10','11 55'),procs.replace('MacOS/Antigravity','MacOS/other'),'']) {
    assert.equal(ownedUiOrigins(9222,[ui],listeners,other).size,0);
  }
});
test('renderer navigation invalidates an earlier injection decision', () => {
  const expr = guardInjection(ui,'({updated: true});');
  assert.equal(vm.runInNewContext(expr,{location:new URL(ui.url)}).updated,true);
  for (const url of [ui.url+'/other','https://example.org/c/demo']) {
    assert.equal(vm.runInNewContext(expr,{location:new URL(url)}),null);
  }
});
test('injectOnce counts confirmed targets and reports partial failures',async () => {
  class Client {
    constructor(ws) {this.ws=ws;}
    async connect() {}
    async evaluate(expr) { new vm.Script(expr); return this.ws ? {updated:false} : null; }
    close() {}
  }
  const bad = {...ui,webSocketDebuggerUrl:null};
  for (const [targets,reason,n] of [[[], 'no-targets',0],[[ui,bad],'partial',1],[[bad],'injection-failed',0],[[ui],undefined,1]]) {
    const result = await injectOnce(9222,{config:{customCss:false},list:async()=>targets,Client});
    assert.equal(result.ok,!reason);
    assert.equal(result.reason,reason);
    assert.equal(result.injected,n);
    assert.equal(result.totalTargets,targets.length);
  }
});
