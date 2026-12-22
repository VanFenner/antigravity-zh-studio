import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  ACTIVE_ACCOUNT_LEGACY,
  ACTIVE_ACCOUNT_UNIFIED,
  ACTIVE_SERVICE,
  VAULT_SERVICE,
  createAccountManager,
  extractCredentialMeta,
  hasUnifiedFlag,
  unifiedFlagPath,
} from '../src/accounts.mjs';
import { isAntigravityUiTarget } from '../src/cdp.mjs';

function makeMockKeychain(initial = {}) {
  const store = new Map();
  const ops = [];
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, Buffer.isBuffer(v) ? Buffer.from(v) : Buffer.from(v, 'utf8'));
  }
  const key = (s, a) => `${s}:${a}`;
  let failNextWriteService = null;
  let unavailableReadService = null;

  return {
    supported: true,
    store,
    ops,
    failNextWrite(service) {
      failNextWriteService = service;
    },
    setUnavailableRead(service) {
      unavailableReadService = service;
    },
    read(service, account, opts) {
      ops.push({ op: 'read', service, account, allowInteraction: Boolean(opts?.allowInteraction) });
      if (unavailableReadService === service) {
        return { exists: false, unavailable: true, needsAuth: true, error: 'keychain locked (mock)' };
      }
      const val = store.get(key(service, account));
      if (!val) return { exists: false, buffer: null };
      return { exists: true, buffer: Buffer.from(val) };
    },
    write(service, account, buffer) {
      ops.push({ op: 'write', service, account });
      if (failNextWriteService === service) {
        failNextWriteService = null;
        return { ok: false, error: 'mock write error' };
      }
      store.set(key(service, account), Buffer.from(buffer));
      return { ok: true };
    },
    remove(service, account) {
      ops.push({ op: 'remove', service, account });
      store.delete(key(service, account));
      return { ok: true };
    },
  };
}

function makeFakeJwt(payload) {
  const hdr = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${hdr}.${body}.sig`;
}

function createTempFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acc-test-'));
  const home = path.join(dir, 'home');
  const gemini = path.join(home, '.gemini');
  fs.mkdirSync(gemini, { recursive: true });
  const accountsFile = path.join(dir, 'accounts.json');
  return {
    dir,
    home,
    gemini,
    accountsFile,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('extractCredentialMeta parses plain JSON, go-keyring-base64 unified JWT, nested token, and opaque data', () => {
  const plain = JSON.stringify({
    id_token_email: 'Alice@Example.com',
    refresh_token: 'rt-secret-alice',
  });
  const m1 = extractCredentialMeta(plain);
  assert.equal(m1.email, 'alice@example.com');
  assert.equal(m1.unified, false);
  assert.equal(m1.credHash.length, 12);
  assert.equal(m1.refreshHash.length, 12);

  const innerJwt = makeFakeJwt({ email: 'Bob@Example.org' });
  const unifiedJson = JSON.stringify({
    unified: true,
    id_token: innerJwt,
    token: { refresh_token: 'rt-secret-bob' },
  });
  const wrapped = `go-keyring-base64:${Buffer.from(unifiedJson, 'utf8').toString('base64')}`;
  const m2 = extractCredentialMeta(wrapped);
  assert.equal(m2.email, 'bob@example.org');
  assert.equal(m2.unified, true);
  assert.notEqual(m2.refreshHash, m1.refreshHash);

  const nestedInner = JSON.stringify({
    id_token_email: 'nested@example.net',
    refresh_token: 'rt-nested',
  });
  const nestedOuter = JSON.stringify({
    token: Buffer.from(nestedInner, 'utf8').toString('base64'),
  });
  const m3 = extractCredentialMeta(nestedOuter);
  assert.equal(m3.email, 'nested@example.net');
  assert.equal(m3.refreshHash.length, 12);

  const opaque = extractCredentialMeta(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
  assert.equal(opaque.email, '');
  assert.equal(opaque.unified, false);
  assert.equal(opaque.credHash.length, 12);
  assert.equal(opaque.refreshHash, '');
});

test('saveCurrent deduplicates, keeps tokens out of accounts.json, renameAccount and removeAccount protect active', () => {
  const fx = createTempFixture();
  try {
    const aliceToken = JSON.stringify({
      id_token_email: 'alice@example.com',
      refresh_token: 'SUPER_SECRET_ALICE_RT',
    });
    const bobToken = JSON.stringify({
      id_token_email: 'bob@example.com',
      refresh_token: 'SUPER_SECRET_BOB_RT',
    });
    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`]: aliceToken,
    });
    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
    });

    const s1 = mgr.saveCurrent({ alias: '主号' });
    assert.equal(s1.ok, true);
    assert.equal(s1.accounts.length, 1);
    assert.equal(s1.savedAccount.alias, '主号');
    assert.equal(s1.savedAccount.email, 'alice@example.com');
    assert.equal(keychain.store.has(`${VAULT_SERVICE}:${s1.savedAccount.id}`), true);

    // Ensure raw token is NOT written to accounts.json
    const diskJson = fs.readFileSync(fx.accountsFile, 'utf8');
    assert.equal(diskJson.includes('SUPER_SECRET_ALICE_RT'), false);
    assert.equal(diskJson.includes('refresh_token'), false);

    // Re-saving same email updates in place without duplicating
    const aliceUpdated = JSON.stringify({
      id_token_email: 'alice@example.com',
      refresh_token: 'SUPER_SECRET_ALICE_RT_V2',
    });
    keychain.store.set(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`, Buffer.from(aliceUpdated));
    const s2 = mgr.saveCurrent({});
    assert.equal(s2.ok, true);
    assert.equal(s2.accounts.length, 1);
    assert.equal(s2.savedAccount.id, s1.savedAccount.id);
    assert.equal(s2.savedAccount.alias, '主号');

    // Rename
    const r = mgr.renameAccount({ id: s1.savedAccount.id, alias: '主力账号' });
    assert.equal(r.ok, true);
    assert.equal(r.accounts[0].alias, '主力账号');

    // Cannot remove currently active account
    const rmActive = mgr.removeAccount({ id: s1.savedAccount.id });
    assert.equal(rmActive.ok, false);

    // Add second account directly by simulating login switch, then remove the first (now inactive)
    keychain.store.set(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`, Buffer.from(bobToken));
    const sBob = mgr.saveCurrent({ alias: '备用号' });
    assert.equal(sBob.ok, true);
    assert.equal(sBob.accounts.length, 2);

    const rmAlice = mgr.removeAccount({ id: s1.savedAccount.id });
    assert.equal(rmAlice.ok, true);
    assert.equal(rmAlice.accounts.length, 1);
    assert.equal(keychain.store.has(`${VAULT_SERVICE}:${s1.savedAccount.id}`), false);
    assert.equal(rmAlice.accounts[0].id, sBob.savedAccount.id);
  } finally {
    fx.cleanup();
  }
});

test('switchTo enforces backup -> quit -> write -> flag -> cleanup -> launch ordering and switches unified slot', async () => {
  const fx = createTempFixture();
  try {
    const events = [];
    const aliceToken = JSON.stringify({
      id_token_email: 'alice@example.com',
      refresh_token: 'alice-rt',
    });
    const bobUnifiedToken = `go-keyring-base64:${Buffer.from(
      JSON.stringify({
        unified: true,
        id_token_email: 'bob@example.com',
        refresh_token: 'bob-rt',
      })
    ).toString('base64')}`;

    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`]: bobUnifiedToken,
    });
    const origWrite = keychain.write.bind(keychain);
    keychain.write = (s, a, b) => {
      events.push(`write:${s}:${a}`);
      return origWrite(s, a, b);
    };

    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
      lifecycle: {
        async quitAntigravity() {
          events.push('quit');
          return { ok: true };
        },
        launchAntigravity() {
          events.push('launch');
          return { ok: true };
        },
      },
    });

    // Save Bob (unified) first
    const bobSaved = mgr.saveCurrent({ alias: 'Bob-Unified' });
    assert.equal(bobSaved.ok, true);

    // Simulate user switching to an UNSAVED Alice (legacy slot) login
    keychain.store.delete(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`);
    keychain.store.set(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`, Buffer.from(aliceToken));
    const oauthFile = path.join(fx.gemini, 'jetski-standalone-oauth-token');
    fs.writeFileSync(oauthFile, 'stale-token');

    events.length = 0;
    const sw = await mgr.switchTo({ id: bobSaved.savedAccount.id, relaunch: true });
    assert.equal(sw.ok, true);
    assert.equal(sw.switchedTo.id, bobSaved.savedAccount.id);

    // Order must be: backup unsaved active to VAULT -> quit -> write ACTIVE unified slot -> launch
    const backupIdx = events.findIndex((e) => e.startsWith(`write:${VAULT_SERVICE}:`));
    const quitIdx = events.indexOf('quit');
    const activeWriteIdx = events.indexOf(`write:${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`);
    const launchIdx = events.indexOf('launch');
    assert.ok(backupIdx >= 0 && backupIdx < quitIdx, `Expected backup before quit: ${events}`);
    assert.ok(quitIdx < activeWriteIdx, `Expected quit before active write: ${events}`);
    assert.ok(activeWriteIdx < launchIdx, `Expected active write before launch: ${events}`);

    // Unsaved Alice was auto-backed up so we now have 2 saved accounts
    const st = mgr.getStatus();
    assert.equal(st.accounts.length, 2);
    assert.ok(st.accounts.some((a) => a.email === 'alice@example.com'));

    // Unified flag enabled, legacy slot cleared, standalone oauth file cleared
    assert.equal(hasUnifiedFlag(fx.home), true);
    assert.equal(keychain.store.has(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`), false);
    assert.equal(keychain.store.has(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`), true);
    assert.equal(fs.existsSync(oauthFile), false);
  } finally {
    fx.cleanup();
  }
});

test('switchTo aborts without mutating active Keychain slot when quitAntigravity fails', async () => {
  const fx = createTempFixture();
  try {
    const aliceToken = JSON.stringify({ id_token_email: 'alice@example.com', refresh_token: 'a' });
    const bobToken = JSON.stringify({ id_token_email: 'bob@example.com', refresh_token: 'b' });
    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`]: bobToken,
    });
    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
      lifecycle: {
        async quitAntigravity() {
          return { ok: false, error: 'timeout' };
        },
        launchAntigravity() {
          throw new Error('must not launch');
        },
      },
    });
    const bob = mgr.saveCurrent({ alias: 'Bob' });
    keychain.store.set(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`, Buffer.from(aliceToken));

    const res = await mgr.switchTo({ id: bob.savedAccount.id, relaunch: true });
    assert.equal(res.ok, false);
    assert.equal(
      keychain.store.get(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`).toString('utf8'),
      aliceToken
    );
  } finally {
    fx.cleanup();
  }
});

test('addNewAccount aborts on backup failure and otherwise backs up, quits, clears both slots & flags, and launches', async () => {
  const fx = createTempFixture();
  try {
    const aliceToken = JSON.stringify({ id_token_email: 'alice@example.com', refresh_token: 'a' });
    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`]: aliceToken,
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`]: aliceToken,
    });
    fs.writeFileSync(unifiedFlagPath(fx.home), Buffer.alloc(0));
    const oauthFile = path.join(fx.gemini, 'jetski-standalone-oauth-token-unified');
    fs.writeFileSync(oauthFile, 'stale');

    let quitCalled = 0;
    let launchCalled = 0;
    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
      lifecycle: {
        async quitAntigravity() {
          quitCalled++;
          return { ok: true };
        },
        launchAntigravity() {
          launchCalled++;
          return { ok: true };
        },
      },
    });

    // Backup failure MUST abort before quitting or clearing
    keychain.failNextWrite(VAULT_SERVICE);
    const failed = await mgr.addNewAccount({ relaunch: true });
    assert.equal(failed.ok, false);
    assert.equal(quitCalled, 0);
    assert.equal(launchCalled, 0);
    assert.equal(keychain.store.has(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`), true);

    // Success path
    const ok = await mgr.addNewAccount({ relaunch: true });
    assert.equal(ok.ok, true);
    assert.equal(quitCalled, 1);
    assert.equal(launchCalled, 1);
    assert.equal(keychain.store.has(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`), false);
    assert.equal(keychain.store.has(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_UNIFIED}`), false);
    assert.equal(hasUnifiedFlag(fx.home), false);
    assert.equal(fs.existsSync(oauthFile), false);

    // Backup was actually preserved in vault
    const st = mgr.getStatus();
    assert.equal(st.accounts.length, 1);
    assert.equal(st.accounts[0].email, 'alice@example.com');
  } finally {
    fx.cleanup();
  }
});

test('getStatus defaults allowInteraction=false and explicit actions pass true with needsAuth propagation', () => {
  const fx = createTempFixture();
  try {
    const token = JSON.stringify({ id_token_email: 'alice@example.com', refresh_token: 'a' });
    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`]: token,
    });
    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
    });

    keychain.setUnavailableRead(ACTIVE_SERVICE);
    const nonInteractive = mgr.getStatus();
    assert.equal(nonInteractive.active.unavailable, true);
    assert.equal(nonInteractive.active.needsAuth, true);
    assert.equal(keychain.ops[0].allowInteraction, false);

    keychain.ops.length = 0;
    mgr.getStatus({ allowInteraction: true });
    assert.equal(keychain.ops[0].allowInteraction, true);

    keychain.setUnavailableRead(null);
    keychain.ops.length = 0;
    const saved = mgr.saveCurrent({ alias: '主号' });
    assert.equal(saved.ok, true);
    assert.equal(keychain.ops.filter((o) => o.op === 'read')[0].allowInteraction, true);
  } finally {
    fx.cleanup();
  }
});

test('isSwitching reflects active switch state and post-quit write failure still relaunches app', async () => {
  const fx = createTempFixture();
  try {
    const aliceToken = JSON.stringify({ id_token_email: 'alice@example.com', refresh_token: 'a' });
    const bobToken = JSON.stringify({ id_token_email: 'bob@example.com', refresh_token: 'b' });
    const keychain = makeMockKeychain({
      [`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`]: bobToken,
    });
    let duringQuit = false;
    let launched = 0;
    const mgr = createAccountManager({
      accountsFile: fx.accountsFile,
      home: fx.home,
      keychain,
      lifecycle: {
        async quitAntigravity() {
          duringQuit = mgr.isSwitching();
          return { ok: true };
        },
        launchAntigravity() {
          launched++;
          return { ok: true };
        },
      },
    });
    assert.equal(mgr.isSwitching(), false);
    const bob = mgr.saveCurrent({ alias: 'Bob' });
    keychain.store.set(`${ACTIVE_SERVICE}:${ACTIVE_ACCOUNT_LEGACY}`, Buffer.from(aliceToken));

    // Fail the write to ACTIVE_SERVICE after quit succeeds; app must still relaunch
    keychain.failNextWrite(ACTIVE_SERVICE);
    const res = await mgr.switchTo({ id: bob.savedAccount.id, relaunch: true, skipBackup: true });
    assert.equal(res.ok, false);
    assert.equal(duringQuit, true);
    assert.equal(mgr.isSwitching(), false);
    assert.equal(launched, 1);
  } finally {
    fx.cleanup();
  }
});

test('isAntigravityUiTarget respects custom mediaPort and excludes ops dashboard', () => {
  assert.equal(
    isAntigravityUiTarget(
      { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/x', url: 'http://127.0.0.1:9555/ops' },
      9555
    ),
    false
  );
  assert.equal(
    isAntigravityUiTarget(
      { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/x', url: 'http://localhost:9555/ops' },
      9555
    ),
    false
  );
  assert.equal(
    isAntigravityUiTarget(
      { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/x', url: 'http://127.0.0.1:49152/app' },
      9555
    ),
    true
  );
  assert.equal(
    isAntigravityUiTarget(
      { type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/x', url: 'https://example.com/' },
      9555
    ),
    false
  );
});
