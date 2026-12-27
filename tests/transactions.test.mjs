import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ACTIVE_ACCOUNT_LEGACY, ACTIVE_SERVICE, VAULT_SERVICE, createAccountManager,
} from '../src/accounts.mjs';

const credential = (name, version = 1) => Buffer.from(JSON.stringify({
  id_token_email: name + '@example.com', refresh_token: name + '-' + version,
}));

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-txn-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const accountsFile = path.join(home, 'accounts.json');
  const active = ACTIVE_SERVICE + ':' + ACTIVE_ACCOUNT_LEGACY;
  const store = new Map([[active, credential('alice')]]);
  const keychain = {
    supported: true,
    checkAccess: () => ({ ok: true }),
    read(s, id) {
      const value = store.get(s + ':' + id);
      return value ? { exists: true, buffer: Buffer.from(value) } : { exists: false };
    },
    write(s, id, value) {
      store.set(s + ':' + id, Buffer.from(value));
      return { ok: true };
    },
    remove(s, id) {
      store.delete(s + ':' + id);
      return { ok: true };
    },
  };
  const lifecycle = {
    quitAntigravity: async () => ({ ok: true }),
    launchAntigravity: async () => ({ ok: true }),
  };
  const manager = () => createAccountManager({ home, accountsFile, keychain, lifecycle });
  const mgr = manager();
  const alice = mgr.saveCurrent().savedAccount.id;
  function failCommit() {
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === accountsFile) throw new Error('simulated index commit failure');
      rename(from, to);
    });
  }
  return { mgr, manager, accountsFile, alice, keychain, store, active, lifecycle, failCommit };
}

for (const change of ['update', 'create', 'remove']) {
  test('index commit failure preserves all saved accounts on ' + change, t => {
    const { mgr, accountsFile, store, active, alice, failCommit } = fixture(t);
    store.set(active, change === 'update' ? credential('alice', 2) : credential('bob'));
    if (change === 'remove') assert.equal(mgr.saveCurrent().ok, true);
    const before = fs.readFileSync(accountsFile);
    const old = new Map([...store].map(([k, v]) => [k, Buffer.from(v)]));
    failCommit();
    const result = change === 'remove' ? mgr.removeAccount({ id: alice }) : mgr.saveCurrent();
    assert.equal(result.ok, false);
    assert.deepEqual(store, old);
    assert.deepEqual(fs.readFileSync(accountsFile), before);
    assert.deepEqual(fs.readdirSync(path.dirname(accountsFile)), ['accounts.json']);
  });
}

test('locked backup cannot be overwritten and does not prompt for access', t => {
  const { mgr, keychain, store, active, alice } = fixture(t);
  store.set(active, credential('alice', 2));
  const read = keychain.read;
  keychain.read = (s, id, opts) => {
    if (s !== VAULT_SERVICE) return read(s, id);
    assert.equal(opts.allowInteraction, false);
    return { exists: false, unavailable: true };
  };
  assert.equal(mgr.saveCurrent().ok, false);
  assert.deepEqual(store.get(VAULT_SERVICE + ':' + alice), credential('alice'));
});

test('a failed rollback reports that original backup could not be restored', t => {
  const { mgr, keychain, store, active, failCommit } = fixture(t);
  store.set(active, credential('alice', 2));
  const write = keychain.write;
  keychain.write = (s, id, b) => b.equals(credential('alice')) ? { ok: false } : write(s, id, b);
  failCommit();
  const result = mgr.saveCurrent();
  assert.equal(result.ok, false);
  assert.match(result.error, /回滚未完成/);
});

test('second process cannot mutate the index between preflight and relaunch', async t => {
  const { mgr, manager, accountsFile, store, active, alice } = fixture(t);
  store.set(active, credential('bob'));
  assert.equal(mgr.saveCurrent().ok, true);
  const result = await mgr.switchTo({ id: alice, onReady: () => {
    assert.equal(manager().isBusy(), true);
    const script = `import { createAccountManager } from ${JSON.stringify(new URL('../src/accounts.mjs', import.meta.url).href)};
      const mgr = createAccountManager({ accountsFile: process.argv[1], home: process.argv[2],
        keychain: { read() { throw new Error('unexpected lookup'); } } });
      process.exitCode = mgr.renameAccount({ id: process.argv[3], alias: 'changed' }).ok ? 1 : 0;`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script,
      accountsFile, path.dirname(accountsFile), alice], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
  } });
  assert.equal(result.ok, true);
  assert.equal(manager().isBusy(), false);
  assert.equal(manager().renameAccount({ id: alice, alias: 'done' }).ok, true);
});

for (const action of ['switchTo', 'addNewAccount']) {
  test(action + ' awaits and reports asynchronous launch failure', async t => {
    const { mgr, manager, store, active, alice, lifecycle } = fixture(t);
    store.set(active, credential('bob'));
    assert.equal(mgr.saveCurrent().ok, true);
    let started = false;
    lifecycle.launchAntigravity = async () => {
      await Promise.resolve();
      started = true;
      if (action === 'switchTo') return { ok: false };
      throw new Error('start failed');
    };
    const instance = manager();
    const result = await instance[action]({ id: alice });
    assert.equal(started, true);
    assert.equal(result.ok, false);
    assert.match(result.error, /启动失败/);
    assert.equal(instance.isBusy(), false);
    assert.equal(instance.getStatus().accounts.length, 2);
  });
}

test('a timed-out vault write that actually landed is rolled back', t => {
  const { mgr, keychain, store, active, alice } = fixture(t);
  store.set(active, credential('alice', 2));
  const write = keychain.write;
  keychain.write = (s, id, b) => {
    write(s, id, b);
    return { ok: b.equals(credential('alice')) };
  };
  assert.equal(mgr.saveCurrent().ok, false);
  assert.deepEqual(store.get(VAULT_SERVICE + ':' + alice), credential('alice'));
});

test('a failed index staging write never touches the vault', t => {
  const { mgr, keychain, store, active, accountsFile } = fixture(t);
  store.set(active, credential('alice', 2));
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (file.startsWith(accountsFile + '.') && file.endsWith('.tmp')) throw new Error('disk full');
    write(file, ...args);
  });
  const calls = t.mock.method(keychain, 'write');
  assert.equal(mgr.saveCurrent().ok, false);
  assert.equal(calls.mock.callCount(), 0);
  assert.equal(mgr.isBusy(), false);
});

test('stale lock owner is cleared, permission uncertainty stays locked', t => {
  const { mgr, accountsFile } = fixture(t);
  const dir = accountsFile + '.lock';
  fs.mkdirSync(dir);
  const owner = path.join(dir, '1234-0123456789abcdef');
  fs.writeFileSync(owner, '');
  let code = 'EPERM';
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(pid, 1234);
    assert.equal(signal, 0);
    throw Object.assign(new Error('mock'), { code });
  });
  assert.equal(mgr.saveCurrent().ok, false);
  assert.equal(fs.existsSync(owner), true);
  code = 'ESRCH';
  assert.equal(mgr.saveCurrent().ok, true);
  assert.equal(fs.existsSync(dir), false);
});

test('switch and logout reconcile late Keychain successes after a timeout', async t => {
  const { mgr, store, active, keychain, alice } = fixture(t);
  store.set(active, credential('bob'));
  assert.ok(mgr.saveCurrent().ok);
  const write = keychain.write;
  keychain.write = (service,id,value) => {
    const res = write(service,id,value);
    return service === ACTIVE_SERVICE && value.equals(credential('alice')) ? {ok:false} : res;
  };
  assert.equal((await mgr.switchTo({id:alice})).ok,false);
  assert.deepEqual(store.get(active),credential('bob'));
  const remove = keychain.remove;
  keychain.remove = (service,id) => { remove(service,id); return {ok:false}; };
  assert.equal((await mgr.addNewAccount()).ok,false);
  assert.deepEqual(store.get(active),credential('bob'));
});

test('saved list survives reopening without querying Keychain or asserting live login', t => {
  const {manager,keychain,alice} = fixture(t);
  let reads = 0;
  keychain.read = () => { reads++; return { unavailable:true, needsAuth:true }; };
  for (let i=0; i<2; i++) {
    const panel = manager().getSavedStatus();
    assert.equal(panel.active.savedOnly,true);
    assert.equal(panel.active.needsAuth,false);
    assert.equal(panel.active.needsLogin,false);
    assert.equal(panel.lastUsed.id,alice);
    assert.equal(panel.accounts[0].isActive,false);
    assert.ok(!JSON.stringify(panel).includes('refreshHash'));
  }
  assert.equal(reads,0);
  assert.equal(manager().getStatus({allowInteraction:true}).active.needsAuth,true);
  assert.equal(reads,1);
});
