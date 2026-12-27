import { inspectAccountAccess } from './account-access.mjs';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DEFAULT_ACCOUNTS_FILE = path.join(ROOT_DIR, 'dict', 'accounts.json');

export const ACTIVE_SERVICE = 'gemini';
export const ACTIVE_ACCOUNT_LEGACY = 'antigravity';
export const ACTIVE_ACCOUNT_UNIFIED = 'antigravity-unified';
export const VAULT_SERVICE = 'antigravity-zh-studio-account';

const GO_KEYRING_B64_PREFIX = 'go-keyring-base64:';
const BASE64_BODY_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const EMAIL_RE = /^[^\s@"\\]+@[^\s@"\\]+\.[^\s@"\\]+$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/g;
const MAX_UNWRAP_DEPTH = 2;
const MAX_ALIAS_LENGTH = 32;
const ACCOUNT_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const STANDALONE_OAUTH_FILES = [
  'jetski-standalone-oauth-token',
  'jetski-standalone-oauth-token-unified',
  'jetski-standalone-oauth-token-unified-session',
];

function zeroBuffer(buf) {
  if (Buffer.isBuffer(buf)) buf.fill(0);
}

function sha256Short(data) {
  if (!data || data.length === 0) return '';
  return createHash('sha256').update(data).digest('hex').slice(0, 12);
}

function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase();
  return EMAIL_RE.test(cleaned) ? cleaned : '';
}

export function sanitizeAlias(raw) {
  if (raw == null) return '';
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(CONTROL_CHAR_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return Array.from(cleaned).slice(0, MAX_ALIAS_LENGTH).join('').trim();
}

function decodeStrictBase64(encoded) {
  const compact = String(encoded || '').replace(/\s+/g, '');
  if (!compact || !BASE64_BODY_RE.test(compact)) return null;
  const decoded = Buffer.from(compact, 'base64');
  return decoded.length > 0 ? decoded : null;
}

function extractJwtEmail(token) {
  if (typeof token !== 'string') return '';
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return '';
  let payloadBuf = null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (b64.length % 4)) % 4;
    payloadBuf = Buffer.from(b64 + '='.repeat(padLen), 'base64');
    const payload = JSON.parse(payloadBuf.toString('utf8'));
    return normalizeEmail(payload?.email);
  } catch {
    return '';
  } finally {
    zeroBuffer(payloadBuf);
  }
}

function extractMetaInternal(bufferOrText, depth = 0) {
  if (!bufferOrText || depth > MAX_UNWRAP_DEPTH) {
    return { email: '', unified: false, refreshHash: '' };
  }
  try {
    const text = Buffer.isBuffer(bufferOrText)
      ? bufferOrText.toString('utf8')
      : String(bufferOrText);
    const trimmed = text.trim();
    if (!trimmed) return { email: '', unified: false, refreshHash: '' };

    if (trimmed.startsWith(GO_KEYRING_B64_PREFIX)) {
      if (depth >= MAX_UNWRAP_DEPTH) {
        return { email: '', unified: false, refreshHash: '' };
      }
      const decoded = decodeStrictBase64(trimmed.slice(GO_KEYRING_B64_PREFIX.length));
      if (!decoded) return { email: '', unified: false, refreshHash: '' };
      try {
        return extractMetaInternal(decoded, depth + 1);
      } finally {
        zeroBuffer(decoded);
      }
    }

    if (!trimmed.startsWith('{')) {
      return { email: '', unified: false, refreshHash: '' };
    }

    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') {
      return { email: '', unified: false, refreshHash: '' };
    }

    const unified = parsed.unified === true;
    let email = normalizeEmail(parsed.id_token_email);
    if (!email) {
      email = extractJwtEmail(parsed.id_token) || extractJwtEmail(parsed.token?.id_token);
    }

    const rawRefresh =
      (parsed.token && typeof parsed.token === 'object' ? parsed.token.refresh_token : '') ||
      (typeof parsed.refresh_token === 'string' ? parsed.refresh_token : '');
    let refreshHash = typeof rawRefresh === 'string' && rawRefresh.trim() ? sha256Short(Buffer.from(rawRefresh, 'utf8')) : '';

    if (typeof parsed.token === 'string' && parsed.token && depth < MAX_UNWRAP_DEPTH) {
      const inner = decodeStrictBase64(parsed.token);
      if (inner) {
        try {
          const nested = extractMetaInternal(inner, depth + 1);
          if (!email && nested.email) email = nested.email;
          if (!refreshHash && nested.refreshHash) refreshHash = nested.refreshHash;
        } finally {
          zeroBuffer(inner);
        }
      }
    }

    return { email, unified, refreshHash };
  } catch {
    return { email: '', unified: false, refreshHash: '' };
  }
}

export function extractCredentialMeta(bufferOrText) {
  const rawBuf = Buffer.isBuffer(bufferOrText)
    ? bufferOrText
    : typeof bufferOrText === 'string'
      ? Buffer.from(bufferOrText, 'utf8')
      : Buffer.alloc(0);
  const credHash = sha256Short(rawBuf);
  const meta = extractMetaInternal(rawBuf, 0);
  return {
    email: meta.email,
    unified: meta.unified,
    credHash,
    refreshHash: meta.refreshHash,
  };
}

function atomicWriteFile(filePath, data, mode = 0o600, beforeCommit) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { mode, flag: 'wx', flush: true });
    beforeCommit?.();
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function unifiedFlagPath(home = os.homedir()) {
  return path.join(home, '.gemini', 'antigravity-unified-session');
}

export function hasUnifiedFlag(home = os.homedir()) {
  try {
    const stat = fs.lstatSync(unifiedFlagPath(home));
    return stat.isFile() && !stat.isSymbolicLink() && stat.size === 0;
  } catch {
    return false;
  }
}

export function setUnifiedFlag(home = os.homedir(), enabled = false) {
  const flagPath = unifiedFlagPath(home);
  let stat = null;
  try {
    stat = fs.lstatSync(flagPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 0)) {
    throw new Error('antigravity-unified-session 标记文件异常，已中止操作');
  }
  if (enabled) {
    atomicWriteFile(flagPath, Buffer.alloc(0), 0o600);
  } else if (stat) {
    fs.unlinkSync(flagPath);
  }
}

export function clearStandaloneOAuthFiles(home = os.homedir()) {
  let geminiDir;
  try {
    const verifiedHome = fs.realpathSync(path.resolve(home));
    const logicalGemini = path.join(home, '.gemini');
    const stat = fs.lstatSync(logicalGemini);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    geminiDir = fs.realpathSync(logicalGemini);
    if (path.relative(verifiedHome, geminiDir) !== '.gemini') return;
  } catch {
    return;
  }

  for (const name of STANDALONE_OAUTH_FILES) {
    const filePath = path.join(geminiDir, name);
    try {
      const st = fs.lstatSync(filePath);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (name.endsWith('-unified-session') && st.size !== 0) continue;
      fs.unlinkSync(filePath);
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        // ignore transient removal error
      }
    }
  }
}

export function buildMacKeychainReadScript() {
  return [
    "ObjC.import('Foundation');",
    "ObjC.import('Security');",
    "ObjC.import('stdlib');",
    "let step = 'init';",
    'try {',
    "  if (typeof ObjC.bindFunction === 'function') {",
    "    ObjC.bindFunction('SecKeychainSetUserInteractionAllowed', ['int', ['bool']]);",
    "    ObjC.bindFunction('SecItemCopyMatching', ['int', ['id', 'id*']]);",
    '  }',
    "  const isRef = v => Boolean(v) && (Object.prototype.toString.call(v) === '[object Ref]' || String(v) === '[object Ref]');",
    "  const toObj = v => (isRef(v) && typeof ObjC.castRefToObject === 'function' ? ObjC.castRefToObject(v) : v);",
    "  const inData = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;",
    "  const inStr = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(inData, $.NSUTF8StringEncoding)) || '';",
    '  const req = JSON.parse(inStr);',
    '  const allowInteraction = Boolean(req.allowInteraction);',
    "  if (!allowInteraction && (typeof $.SecKeychainSetUserInteractionAllowed !== 'function' || $.SecKeychainSetUserInteractionAllowed(false) !== 0)) { console.log('OSStatus -25308'); $.exit(1); }",
    '  const service = $(String(req.service || ""));',
    '  const account = $(String(req.account || ""));',
    "  const kClass = toObj($.kSecClass) || $('class');",
    "  const kGenp = toObj($.kSecClassGenericPassword) || $('genp');",
    "  const kSvc = toObj($.kSecAttrService) || $('svce');",
    "  const kAcct = toObj($.kSecAttrAccount) || $('acct');",
    "  const kRetData = toObj($.kSecReturnData) || $('r_Data');",
    "  const kMatchLimit = toObj($.kSecMatchLimit) || $('m_Limit');",
    "  const kMatchOne = toObj($.kSecMatchLimitOne) || $('m_LimitOne');",
    '  const query = $.NSMutableDictionary.alloc.init;',
    '  query.setObjectForKey(kGenp, kClass);',
    '  query.setObjectForKey(service, kSvc);',
    '  query.setObjectForKey(account, kAcct);',
    '  query.setObjectForKey($.NSNumber.numberWithBool(true), kRetData);',
    '  query.setObjectForKey(kMatchOne, kMatchLimit);',
    "  step = 'copy-matching';",
    '  const outRef = Ref();',
    '  const status = $.SecItemCopyMatching(query, outRef);',
    '  if (status !== 0) { console.log(step + " OSStatus " + status); $.exit(1); }',
    '  const dataObj = toObj(outRef[0]);',
    "  if (!dataObj || (typeof dataObj.isNil === 'function' && dataObj.isNil())) { console.log('empty data'); $.exit(1); }",
    '  const b64 = ObjC.unwrap(dataObj.base64EncodedStringWithOptions(0));',
    '  const outData = $(b64 + "\\n").dataUsingEncoding($.NSUTF8StringEncoding);',
    '  $.NSFileHandle.fileHandleWithStandardOutput.writeData(outData);',
    '} catch (e) {',
    '  console.log(step + " exception: " + e);',
    '  $.exit(1);',
    '}',
  ].join('\n');
}

export function buildMacKeychainWriteScript() {
  return [
    "ObjC.import('Foundation');",
    "ObjC.import('Security');",
    "ObjC.import('stdlib');",
    "let step = 'init';",
    'try {',
    "  if (typeof ObjC.bindFunction === 'function') {",
    "    ObjC.bindFunction('SecItemUpdate', ['int', ['id', 'id']]);",
    "    ObjC.bindFunction('SecItemAdd', ['int', ['id', 'void*']]);",
    "    ObjC.bindFunction('SecTrustedApplicationCreateFromPath', ['int', ['string', 'id*']]);",
    "    ObjC.bindFunction('SecAccessCreate', ['int', ['id', 'id', 'id*']]);",
    "    ObjC.bindFunction('SecAccessCopyMatchingACLList', ['id', ['id', 'id']]);",
    "    ObjC.bindFunction('SecACLSetContents', ['int', ['id', 'void*', 'id', 'int']]);",
    "    ObjC.bindFunction('SecACLCreateWithSimpleContents', ['int', ['id', 'void*', 'id', 'int', 'id*']]);",
    "    ObjC.bindFunction('SecACLUpdateAuthorizations', ['int', ['id', 'id']]);",
    "    ObjC.bindFunction('SecCopyErrorMessageString', ['id', ['int', 'void*']]);",
    '  }',
    "  const isRef = v => Boolean(v) && (Object.prototype.toString.call(v) === '[object Ref]' || String(v) === '[object Ref]');",
    "  const toObj = v => (isRef(v) && typeof ObjC.castRefToObject === 'function' ? ObjC.castRefToObject(v) : v);",
    "  const inData = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;",
    "  const inStr = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(inData, $.NSUTF8StringEncoding)) || '';",
    '  const req = JSON.parse(inStr);',
    '  const service = $(String(req.service || ""));',
    '  const account = $(String(req.account || ""));',
    '  const useGooglePartition = Boolean(req.useGooglePartition);',
    '  const data = $.NSData.alloc.initWithBase64EncodedStringOptions($(String(req.dataBase64 || "")), 0);',
    '  if (!data || data.isNil()) { console.log("invalid base64 payload"); $.exit(1); }',
    "  step = 'constants';",
    "  const kClass = toObj($.kSecClass) || $('class');",
    "  const kGenp = toObj($.kSecClassGenericPassword) || $('genp');",
    "  const kSvc = toObj($.kSecAttrService) || $('svce');",
    "  const kAcct = toObj($.kSecAttrAccount) || $('acct');",
    "  const kVal = toObj($.kSecValueData) || $('v_Data');",
    '  const kAccess = toObj($.kSecAttrAccess);',
    '  const query = $.NSMutableDictionary.alloc.init;',
    '  query.setObjectForKey(kGenp, kClass);',
    '  query.setObjectForKey(service, kSvc);',
    '  query.setObjectForKey(account, kAcct);',
    '  const attrs = $.NSMutableDictionary.alloc.init;',
    '  attrs.setObjectForKey(data, kVal);',
    "  step = 'update';",
    '  let status = $.SecItemUpdate(query, attrs);',
    '  if (status === -25300) {',
    '    const addQuery = query.mutableCopy;',
    '    addQuery.setObjectForKey(data, kVal);',
    '    if (useGooglePartition && kAccess) {',
    '      const list = $.NSMutableArray.alloc.init;',
    "      for (const p of ['/usr/bin/osascript', '/usr/bin/security']) {",
    "        step = p === '/usr/bin/security' ? 'trusted-security' : 'trusted-self';",
    '        const app = Ref();',
    '        status = $.SecTrustedApplicationCreateFromPath(p, app);',
    '        if (status !== 0) break;',
    '        list.addObject(toObj(app[0]));',
    '      }',
    '      if (status === 0) {',
    "        step = 'access';",
    '        const access = Ref();',
    '        status = $.SecAccessCreate(service, list, access);',
    '        if (status === 0) {',
    '          const accessObj = toObj(access[0]);',
    "          const kPart = toObj($.kSecACLAuthorizationPartitionID) || $('ACLAuthorizationPartitionID');",
    '          const partitionXml = $(\'<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Partitions</key><array><string>apple-tool:</string><string>apple:</string><string>teamid:EQHXZ8M8AV</string></array></dict></plist>\');',
    '          const existingAcls = $.SecAccessCopyMatchingACLList(accessObj, kPart);',
    '          if (existingAcls && (!existingAcls.isNil || !existingAcls.isNil()) && existingAcls.count > 0) {',
    "            step = 'partition-update';",
    '            status = $.SecACLSetContents(existingAcls.objectAtIndex(0), null, partitionXml, 0);',
    '          } else {',
    "            step = 'partition-create';",
    '            const aclRef = Ref();',
    '            status = $.SecACLCreateWithSimpleContents(accessObj, null, partitionXml, 0, aclRef);',
    '            if (status === 0) {',
    "              step = 'partition-auth';",
    '              const auths = $.NSMutableArray.alloc.init;',
    '              auths.addObject(kPart);',
    '              status = $.SecACLUpdateAuthorizations(toObj(aclRef[0]), auths);',
    '            }',
    '          }',
    '          if (status === 0) {',
    '            addQuery.setObjectForKey(accessObj, kAccess);',
    '          }',
    '        }',
    '      }',
    '    }',
    '    if (status === 0 || !useGooglePartition) {',
    "      step = 'add';",
    '      status = $.SecItemAdd(addQuery, null);',
    "      if (status === -25299) { step = 'update-after-dup'; status = $.SecItemUpdate(query, attrs); }",
    '    }',
    '  }',
    '  if (status !== 0) {',
    "    const errRef = typeof $.SecCopyErrorMessageString === 'function' ? $.SecCopyErrorMessageString(status, null) : null;",
    "    const errMsg = errRef && !errRef.isNil() ? ObjC.unwrap(errRef) : '';",
    '    console.log(step + " OSStatus " + status + (errMsg ? " (" + errMsg + ")" : ""));',
    '    $.exit(1);',
    '  }',
    '  $.NSFileHandle.fileHandleWithStandardOutput.writeData($("OK\\n").dataUsingEncoding($.NSUTF8StringEncoding));',
    '} catch (e) {',
    '  console.log(step + " exception: " + e);',
    '  $.exit(1);',
    '}',
  ].join('\n');
}

const MAC_KEYCHAIN_UNAVAILABLE_RE = /OSStatus\s+-128\b|-25308|-25293|interaction not allowed|keychain.*locked/i;

export function createMacKeychainBackend({ runSpawn = spawnSync, platform = process.platform } = {}) {
  const isMac = platform === 'darwin';
  const readScript = buildMacKeychainReadScript();
  const writeScript = buildMacKeychainWriteScript();

  return {
    supported: isMac,
    checkAccess(service, slot) {
      return inspectAccountAccess(runSpawn, service, slot);
    },
    read(service, account, { allowInteraction = false } = {}) {
      if (!isMac) {
        return { exists: false, unavailable: true, error: '当前仅支持 macOS 系统钥匙串' };
      }
      const interactive = Boolean(allowInteraction);
      const res = runSpawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', readScript], {
        input: JSON.stringify({ service, account, allowInteraction: interactive }),
        encoding: 'utf8',
        timeout: interactive ? 45000 : 12000,
        maxBuffer: 4 * 1024 * 1024,
      });
      if (res.error || res.signal) {
        return {
          exists: false,
          unavailable: true,
          error: `读取钥匙串失败：${res.error?.message || res.signal}`,
        };
      }
      if (res.status !== 0) {
        const msg = `${res.stdout || ''} ${res.stderr || ''}`.trim();
        if (/OSStatus\s+-25300\b/.test(msg)) {
          return { exists: false, buffer: null };
        }
        if (/OSStatus\s+-25308\b/.test(msg) || MAC_KEYCHAIN_UNAVAILABLE_RE.test(msg)) {
          return {
            exists: false,
            unavailable: true,
            needsAuth: true,
            error: interactive
              ? '钥匙串访问被拒绝或已锁定，已停止本次操作，请先检查钥匙串状态'
              : '暂时无法读取钥匙串，请确认登录后手动刷新',
          };
        }
        return {
          exists: false,
          unavailable: true,
          error: msg ? `读取钥匙串失败：${msg.slice(0, 180)}` : '读取钥匙串失败',
        };
      }
      const buffer = decodeStrictBase64(res.stdout || '');
      if (!buffer) {
        return { exists: false, unavailable: true, error: '钥匙串凭据解码失败' };
      }
      return { exists: true, buffer };
    },

    write(service, account, buffer) {
      if (!isMac) {
        return { ok: false, error: '当前仅支持 macOS 系统钥匙串' };
      }
      if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        return { ok: false, error: '待写入的凭据为空' };
      }
      const res = runSpawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', writeScript], {
        input: JSON.stringify({
          service,
          account,
          useGooglePartition: service === ACTIVE_SERVICE,
          dataBase64: buffer.toString('base64'),
        }),
        encoding: 'utf8',
        timeout: 15000,
        maxBuffer: 1024 * 1024,
      });
      if (res.error || res.signal) {
        return { ok: false, error: `写入钥匙串失败：${res.error?.message || res.signal}` };
      }
      if (res.status !== 0) {
        const msg = `${res.stdout || ''} ${res.stderr || ''}`.trim();
        if (MAC_KEYCHAIN_UNAVAILABLE_RE.test(msg)) {
          return { ok: false, error: 'macOS 钥匙串已锁定或拒绝访问，请先解锁后重试' };
        }
        return { ok: false, error: msg ? `写入钥匙串失败：${msg.slice(0, 180)}` : '写入钥匙串失败' };
      }
      return { ok: true };
    },

    remove(service, account) {
      if (!isMac) {
        return { ok: false, error: '当前仅支持 macOS 系统钥匙串' };
      }
      const res = runSpawn(
        '/usr/bin/security',
        ['delete-generic-password', '-s', String(service), '-a', String(account)],
        { stdio: 'ignore', timeout: 8000 }
      );
      if (res.error || res.signal) {
        return { ok: false, error: `删除钥匙串项失败：${res.error?.message || res.signal}` };
      }
      // 0 = deleted, 44 = item not found
      if (res.status === 0 || res.status === 44) return { ok: true };
      return { ok: false, error: `删除钥匙串项失败 (exit ${res.status})` };
    },
  };
}

function defaultAliasFromMeta(meta, existingCount) {
  if (meta?.email) {
    const prefix = meta.email.split('@')[0] || '';
    const safe = sanitizeAlias(prefix);
    if (safe) return safe;
  }
  return `账号 ${existingCount + 1}`;
}

// The CLI and the background worker can run in separate processes. A lock
// directory is acquired atomically and contains no account information.
function accountLockBusy(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isDirectory()) return true;
  const owners = fs.readdirSync(dir);
  if (owners.length !== 1) return true;
  const pid = /^([1-9]\d*)-[0-9a-f]{16}$/.exec(owners[0])?.[1];
  if (!pid) return true;
  try {
    process.kill(Number(pid), 0);
  } catch (error) {
    if (error.code === 'ESRCH') {
      // Unique owner name prevents two contenders from clearing a newer lock.
      fs.unlinkSync(path.join(dir, owners[0]));
      fs.rmdirSync(dir);
      return false;
    }
  }
  return true;
}

function acquireAccountLock(dir) {
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  if (accountLockBusy(dir)) return null;
  const owner = path.join(dir, process.pid + '-' + randomBytes(8).toString('hex'));
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    fs.writeFileSync(owner, '', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    fs.rmdirSync(dir);
    throw error;
  }
  return () => {
    fs.unlinkSync(owner);
    fs.rmdirSync(dir);
  };
}

export function createAccountManager({
  accountsFile = DEFAULT_ACCOUNTS_FILE,
  home = os.homedir(),
  keychain = createMacKeychainBackend(),
  lifecycle = {},
  now = () => new Date().toISOString(),
} = {}) {
  let switching = false;
  const lockDir = accountsFile + '.lock';

  function isBusy() {
    try {
      return switching || accountLockBusy(lockDir);
    } catch {
      return true;
    }
  }

  function mutate(action, args) {
    let release;
    try {
      release = acquireAccountLock(lockDir);
    } catch (error) {
      if (error.code !== 'EEXIST') return { ok: false, error: '无法锁定账号清单，已停止操作' };
    }
    if (!release) return { ok: false, error: '正在进行其他账号操作，请稍候' };
    let result;
    try {
      result = action(args);
    } finally {
      if (!(result instanceof Promise)) release();
    }
    return result instanceof Promise ? result.finally(release) : result;
  }

  const quitAntigravity =
    typeof lifecycle.quitAntigravity === 'function'
      ? lifecycle.quitAntigravity
      : async () => ({ ok: false, error: '未配置 Antigravity 退出器' });
  const launchAntigravity =
    typeof lifecycle.launchAntigravity === 'function'
      ? lifecycle.launchAntigravity
      : () => ({ ok: false, error: '未配置 Antigravity 启动器' });

  async function relaunchAfterCommit() {
    try {
      if ((await launchAntigravity())?.ok) return { ok: true };
    } catch {
      // The session is already committed. Do not repeat the switch on launch failure.
    }
    return { ok: false, error: '登录状态已更新，但启动失败，请手动打开 Antigravity' };
  }

  function loadState() {
    try {
      if (!fs.statSync(accountsFile, { throwIfNoEntry: false })) {
        return { version: 1, activeId: '', accounts: [] };
      }
      const parsed = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
      const accounts = Array.isArray(parsed?.accounts)
        ? parsed.accounts
            .filter((a) => a && typeof a.id === 'string' && ACCOUNT_ID_RE.test(a.id))
            .map((a) => ({
              id: a.id,
              email: typeof a.email === 'string' ? normalizeEmail(a.email) : '',
              alias: sanitizeAlias(a.alias || ''),
              unified: Boolean(a.unified),
              credHash: typeof a.credHash === 'string' ? a.credHash : '',
              refreshHash: typeof a.refreshHash === 'string' ? a.refreshHash : '',
              savedAt: typeof a.savedAt === 'string' ? a.savedAt : '',
              lastUsedAt: typeof a.lastUsedAt === 'string' ? a.lastUsedAt : '',
            }))
        : [];
      if (!Array.isArray(parsed?.accounts) || accounts.length !== parsed.accounts.length ||
          new Set(accounts.map(a => a.id)).size !== accounts.length || parsed.version !== 1) {
        throw new Error('invalid index');
      }
      const activeId = typeof parsed?.activeId === 'string' ? parsed.activeId : '';
      return { version: 1, activeId, accounts };
    } catch {
      throw new Error('账号清单无法安全读取，已停止操作并保留原文件');
    }
  }

  function saveState(state, beforeCommit) {
    const clean = {
      version: 1,
      activeId: typeof state.activeId === 'string' ? state.activeId : '',
      accounts: (state.accounts || []).map((a) => ({
        id: a.id,
        email: a.email || '',
        alias: sanitizeAlias(a.alias || ''),
        unified: Boolean(a.unified),
        credHash: a.credHash || '',
        refreshHash: a.refreshHash || '',
        savedAt: a.savedAt || '',
        lastUsedAt: a.lastUsedAt || '',
      })),
    };
    atomicWriteFile(accountsFile, JSON.stringify(clean, null, 2) + '\n', 0o600, beforeCommit);
    return clean;
  }

  function readActiveCredential({ allowInteraction = false } = {}) {
    const preferUnified = hasUnifiedFlag(home);
    const primarySlot = preferUnified ? ACTIVE_ACCOUNT_UNIFIED : ACTIVE_ACCOUNT_LEGACY;
    const secondarySlot = preferUnified ? ACTIVE_ACCOUNT_LEGACY : ACTIVE_ACCOUNT_UNIFIED;

    const first = keychain.read(ACTIVE_SERVICE, primarySlot, { allowInteraction });
    if (first.unavailable) {
      return {
        exists: false,
        unavailable: true,
        needsAuth: Boolean(first.needsAuth),
        error: first.error || '无法读取钥匙串',
        slot: primarySlot,
        unified: preferUnified,
        buffer: null,
        meta: null,
      };
    }
    if (first.exists && first.buffer) {
      const meta = extractCredentialMeta(first.buffer);
      return {
        exists: true,
        unavailable: false,
        needsAuth: false,
        error: '',
        slot: primarySlot,
        unified: primarySlot === ACTIVE_ACCOUNT_UNIFIED || meta.unified,
        buffer: first.buffer,
        meta,
      };
    }

    const second = keychain.read(ACTIVE_SERVICE, secondarySlot, { allowInteraction });
    if (second.unavailable) {
      return {
        exists: false,
        unavailable: true,
        needsAuth: Boolean(second.needsAuth),
        error: second.error || '无法读取钥匙串',
        slot: secondarySlot,
        unified: secondarySlot === ACTIVE_ACCOUNT_UNIFIED,
        buffer: null,
        meta: null,
      };
    }
    if (second.exists && second.buffer) {
      const meta = extractCredentialMeta(second.buffer);
      return {
        exists: true,
        unavailable: false,
        needsAuth: false,
        error: '',
        slot: secondarySlot,
        unified: secondarySlot === ACTIVE_ACCOUNT_UNIFIED || meta.unified,
        buffer: second.buffer,
        meta,
      };
    }

    return {
      exists: false,
      unavailable: false,
      needsAuth: false,
      error: '',
      slot: '',
      unified: false,
      buffer: null,
      meta: null,
    };
  }

  function findMatchingAccount(state, meta) {
    if (!meta) return null;
    if (meta.email) {
      const byEmail = state.accounts.find((a) => a.email && a.email === meta.email);
      if (byEmail) return byEmail;
    }
    if (meta.refreshHash) {
      const byRefresh = state.accounts.find(
        (a) => a.refreshHash && a.refreshHash === meta.refreshHash
      );
      if (byRefresh) return byRefresh;
    }
    if (meta.credHash) {
      const byHash = state.accounts.find((a) => a.credHash && a.credHash === meta.credHash);
      if (byHash) return byHash;
    }
    return null;
  }

  function toPublicAccount(a, matchedId) {
    return {
      id: a.id,
      email: a.email,
      alias: a.alias,
      unified: a.unified,
      savedAt: a.savedAt,
      lastUsedAt: a.lastUsedAt,
      isActive: a.id === matchedId,
    };
  }

  function sameBackup(snapshot, value) {
    if (snapshot.unavailable) return false;
    return value ? snapshot.buffer?.equals(value) === true : snapshot.exists === false;
  }

  function restoreItem(service, id, prior, attempted) {
    // A timeout can occur after macOS has applied a write. Reconcile without a
    // prompt and never replace an unrelated change made by another application.
    let current;
    try {
      current = keychain.read(service, id, { allowInteraction: false });
      if (sameBackup(current, prior.buffer)) return true;
      if (!sameBackup(current, attempted)) return false;
      return (prior.exists ? keychain.write(service, id, prior.buffer)
        : keychain.remove(service, id)).ok;
    } catch {
      return false;
    } finally {
      zeroBuffer(current?.buffer);
    }
  }

  // Stage the index first. Credentials and rollback snapshots stay in memory.
  // Only publish the new index after the corresponding vault change succeeds.
  function commitVaultChange(state, id, value, creating = false) {
    const prior = keychain.read(VAULT_SERVICE, id, { allowInteraction: false });
    let attempted = false;
    try {
      if (prior.unavailable || (prior.exists && !prior.buffer?.length)) {
        return { ok: false, error: '无法读取原账号备份，已保留原记录并停止操作' };
      }
      if (creating && prior.exists) {
        return { ok: false, error: '账号编号已被使用，已取消保存' };
      }
      saveState(state, () => {
        if (sameBackup(prior, value)) return;
        attempted = true;
        const result = value ? keychain.write(VAULT_SERVICE, id, value)
          : keychain.remove(VAULT_SERVICE, id);
        if (!result.ok) throw new Error('vault mutation failed');
      });
      return { ok: true };
    } catch {
      if (attempted && !restoreItem(VAULT_SERVICE, id, prior, value)) {
        return { ok: false, error: '账号操作失败，钥匙串回滚未完成，请先检查备份' };
      }
      return { ok: false, error: '账号操作失败，未更新清单，已保留原备份' };
    } finally {
      zeroBuffer(prior.buffer);
    }
  }

  function saveActiveRecord(state, activeCred, { alias = '', automatic = false } = {}) {
    if (activeCred.unavailable) {
      return { ok: false, error: activeCred.error || '无法读取当前钥匙串凭据' };
    }
    if (!activeCred.exists || !activeCred.buffer) {
      return { ok: false, error: '当前未检测到 Antigravity 登录凭据' };
    }

    const meta = activeCred.meta || extractCredentialMeta(activeCred.buffer);
    if (!meta.refreshHash) return { ok: false, error: '当前凭据不完整，请先完成 Google 登录' };
    let record = findMatchingAccount(state, meta);
    if (record && automatic) {
      // A rotated or revoked login must never silently replace the user's saved copy.
      if (record.refreshHash !== meta.refreshHash) {
        return { ok: false, error: '登录凭据已变化，已保留原备份。请确认 Google 登录成功后手动保存当前账号' };
      }
      const saved = keychain.read(VAULT_SERVICE, record.id, { allowInteraction: false });
      try {
        if (saved.unavailable || !saved.buffer || extractCredentialMeta(saved.buffer).refreshHash !== meta.refreshHash) {
          return { ok: false, error: '当前账号备份无法核实，已停止操作。请确认登录后手动保存' };
        }
        return { ok: true, record: record, skipped: true };
      } finally {
        zeroBuffer(saved.buffer);
      }
    }
    const ts = now();
    const cleanedAlias = sanitizeAlias(alias);

    const creating = !record;
    if (creating) {
      record = {
        id: `acc_${randomBytes(6).toString('hex')}`,
        email: meta.email || '',
        alias: cleanedAlias || defaultAliasFromMeta(meta, state.accounts.length),
        unified: Boolean(activeCred.unified || meta.unified),
        credHash: meta.credHash || '',
        refreshHash: meta.refreshHash || '',
        savedAt: ts,
        lastUsedAt: ts,
      };
      state.accounts.push(record);
    } else {
      if (meta.email) record.email = meta.email;
      if (cleanedAlias) record.alias = cleanedAlias;
      record.unified = Boolean(activeCred.unified || meta.unified);
      record.credHash = meta.credHash || record.credHash;
      record.refreshHash = meta.refreshHash || record.refreshHash;
      record.lastUsedAt = ts;
    }

    state.activeId = record.id;
    const result = commitVaultChange(state, record.id, activeCred.buffer, creating);
    return result.ok ? { ok: true, record } : result;
  }

  function snapshotStatus(state, activeCred) {
    const matched = activeCred?.exists ? findMatchingAccount(state, activeCred.meta) : null;
    const matchedId = matched ? matched.id : '';
    return {
      ok: true,
      supported: Boolean(keychain.supported),
      switching,
      active: {
        exists: Boolean(activeCred?.exists),
        needsLogin: !activeCred?.unavailable && !activeCred?.meta?.refreshHash,
        unavailable: Boolean(activeCred?.unavailable),
        needsAuth: Boolean(activeCred?.needsAuth),
        error: activeCred?.error || '',
        email: activeCred?.meta?.email || '',
        slot: activeCred?.slot || '',
        matchedId,
        matchedAlias: matched ? matched.alias : '',
      },
      accounts: state.accounts.map((a) => toPublicAccount(a, matchedId)),
    };
  }

  // A saved account is a historical selection, not proof of a current Google session.
  function getSavedStatus() {
    const state = loadState();
    const status = snapshotStatus(state, null);
    status.active.savedOnly = true;
    status.active.needsLogin = false;
    status.lastUsed = status.accounts.find(a => a.id === state.activeId) || null;
    return status;
  }

  function getStatus({ allowInteraction = false } = {}) {
    const state = loadState();
    const activeCred = readActiveCredential({ allowInteraction });
    try {
      return snapshotStatus(state, activeCred);
    } finally {
      zeroBuffer(activeCred.buffer);
    }
  }

  function saveCurrent({ alias = '' } = {}) {
    if (switching) {
      return { ok: false, error: '正在切换账号，请稍候' };
    }
    const state = loadState();
    const activeCred = readActiveCredential({ allowInteraction: true });
    try {
      const saved = saveActiveRecord(state, activeCred, { alias });
      if (!saved.ok) return saved;
      const status = snapshotStatus(state, activeCred);
      return {
        ...status,
        savedAccount: toPublicAccount(saved.record, saved.record.id),
      };
    } finally {
      zeroBuffer(activeCred.buffer);
    }
  }

  function renameAccount({ id, alias } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    const cleanId = typeof id === 'string' ? id.trim() : '';
    const cleanAlias = sanitizeAlias(alias);
    if (!cleanId) return { ok: false, error: '缺少账号 ID' };
    if (!cleanAlias) return { ok: false, error: '别名不能为空' };

    const state = loadState();
    const target = state.accounts.find((a) => a.id === cleanId);
    if (!target) return { ok: false, error: '未找到指定账号' };

    target.alias = cleanAlias;
    saveState(state);
    return getSavedStatus();
  }

  function removeAccount({ id } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return { ok: false, error: '缺少账号 ID' };

    const state = loadState();
    const idx = state.accounts.findIndex((a) => a.id === cleanId);
    if (idx < 0) return { ok: false, error: '未找到指定账号' };

    const activeCred = readActiveCredential();
    try {
      if (activeCred.unavailable) return { ok: false, error: '无法确认当前账号，已取消移除' };
      const matched = activeCred.exists ? findMatchingAccount(state, activeCred.meta) : null;
      if (state.accounts[idx].id === state.activeId || (matched && matched.id === cleanId)) {
        return { ok: false, error: '请先切换到其他账号后再移除当前账号' };
      }
      state.accounts.splice(idx, 1);
      const result = commitVaultChange(state, cleanId, null);
      return result.ok ? snapshotStatus(state, activeCred) : result;
    } finally {
      zeroBuffer(activeCred.buffer);
    }
  }

  function checkSlot(slot, mustExist = false) {
    if (!keychain.checkAccess) return { ok: false, error: '无法检查钥匙串权限，已停止切换' };
    const access = keychain.checkAccess(ACTIVE_SERVICE, slot);
    if (access.ok || (!mustExist && access.missing)) return { ok: true };
    return { ok: false, error: '无法确认 Antigravity 钥匙串权限，已停止切换。请通过 Google 重新登录' };
  }

  // Only touch a second slot if it belongs to the same session. Keep rollback data
  // in memory and clear it even when the index or session flag cannot be updated.
  function commitSession(state, activeCred, target = null, targetBuffer = null) {
    const unified = Boolean(target?.unified);
    const dest = target && (unified ? ACTIVE_ACCOUNT_UNIFIED : ACTIVE_ACCOUNT_LEGACY);
    const oldFlag = hasUnifiedFlag(home);
    const snapshots = new Map();
    const changed = [];
    let flagChanged = false;
    try {
      for (const slot of [ACTIVE_ACCOUNT_LEGACY, ACTIVE_ACCOUNT_UNIFIED]) {
        const current = keychain.read(ACTIVE_SERVICE, slot, { allowInteraction: false });
        if (current.unavailable || (current.exists && !current.buffer)) {
          return { ok: false, error: '退出后无法核实登录项，已停止操作' };
        }
        if (current.buffer) snapshots.set(slot, current.buffer);
        if ((current.buffer && !current.buffer.equals(activeCred.buffer || Buffer.alloc(0))) ||
            (activeCred.slot === slot && !current.buffer)) {
          return { ok: false, error: '登录状态发生变化或两个登录项不一致，已保留原登录项' };
        }
      }
      if (dest) {
        changed.push(dest);
        const write = keychain.write(ACTIVE_SERVICE, dest, targetBuffer);
        if (!write.ok) throw new Error(write.error || '写入失败，应用保持退出');
        const access = checkSlot(dest, true);
        if (!access.ok) throw new Error(access.error);
        const readback = keychain.read(ACTIVE_SERVICE, dest, { allowInteraction: false });
        try {
          if (!readback.buffer?.equals(targetBuffer)) throw new Error('切换后凭据核对失败');
        } finally {
          zeroBuffer(readback.buffer);
        }
      }
      setUnifiedFlag(home, unified);
      flagChanged = true;
      for (const slot of snapshots.keys()) {
        if (slot === dest) continue;
        changed.push(slot);
        const removed = keychain.remove(ACTIVE_SERVICE, slot);
        if (!removed.ok) throw new Error('旧登录项清理失败');
      }
      state.activeId = target?.id || '';
      if (target) target.lastUsedAt = now();
      saveState(state);
      return { ok: true };
    } catch (err) {
      let restored = true;
      for (const slot of changed.reverse()) {
        const prior = { exists: snapshots.has(slot), buffer: snapshots.get(slot) };
        if (!restoreItem(ACTIVE_SERVICE, slot, prior, slot === dest ? targetBuffer : null)) restored = false;
      }
      try {
        if (flagChanged) setUnifiedFlag(home, oldFlag);
      } catch {
        restored = false;
      }
      return { ok: false, error: err.message + (restored ? '。已保留或恢复原登录项' : '。回滚未完成，请手动检查登录状态') };
    } finally {
      for (const buffer of snapshots.values()) zeroBuffer(buffer);
    }
  }

  async function switchTo({ id, relaunch = true, onReady } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return { ok: false, error: '缺少目标账号 ID' };

    switching = true;
    let activeCred = null;
    let targetBuffer = null;
    try {
      const state = loadState();
      const target = state.accounts.find((a) => a.id === cleanId);
      if (!target) return { ok: false, error: '未找到目标账号' };

      const vaultRead = keychain.read(VAULT_SERVICE, cleanId, { allowInteraction: true });
      if (vaultRead.unavailable) {
        return { ok: false, error: vaultRead.error || '无法读取目标账号凭据' };
      }
      if (!vaultRead.exists || !vaultRead.buffer) {
        return { ok: false, error: '目标账号备份不存在，请重新登录并保存该账号' };
      }
      targetBuffer = vaultRead.buffer;
      const targetMeta = extractCredentialMeta(targetBuffer);

      if (!targetMeta.refreshHash || (target.refreshHash && targetMeta.refreshHash !== target.refreshHash) ||
          (target.email && targetMeta.email && target.email !== targetMeta.email)) {
        return { ok: false, error: '目标账号凭据不完整或与存档不符，请通过 Google 重新登录' };
      }
      const targetUnified = Boolean(targetMeta.unified || target.unified);
      const targetSlot = targetUnified ? ACTIVE_ACCOUNT_UNIFIED : ACTIVE_ACCOUNT_LEGACY;
      const access = checkSlot(targetSlot);
      if (!access.ok) return access;

      // Protect an unsaved current login, never overwrite an existing backup.
      activeCred = readActiveCredential({ allowInteraction: true });
      if (activeCred.unavailable) {
        return {
          ok: false,
          error: `无法读取当前凭据（${activeCred.error}），已中止切换以保护当前登录`,
        };
      }
      if (!activeCred.exists || !activeCred.meta?.refreshHash) {
        return { ok: false, error: '未检测到可用的登录凭据，请先完成 Google 登录' };
      }
      if (findMatchingAccount(state, activeCred.meta)?.id === target.id) {
        return { ok: false, error: '当前已是此账号。如需恢复登录，请完成 Google 登录' };
      }
      const backupRes = saveActiveRecord(state, activeCred, { automatic: true });
      if (!backupRes.ok) {
        return {
          ok: false,
          error: `备份当前账号失败（${backupRes.error}），已中止切换以保护当前登录`,
        };
      }

      // Step B: Quit Antigravity BEFORE mutating active Keychain slots
      if (onReady) await onReady();
      const quitRes = await quitAntigravity();
      if (!quitRes?.ok) {
        return {
          ok: false,
          error: quitRes?.error || 'Antigravity 未能退出，已中止切换以防凭据损坏',
        };
      }

      target.unified = targetUnified;
      const commit = commitSession(state, activeCred, target, targetBuffer);
      if (!commit.ok) return commit;
      clearStandaloneOAuthFiles(home);

      // Relaunch only after the session has been committed.
      if (relaunch) {
        const result = await relaunchAfterCommit();
        if (!result.ok) return result;
      }

      return {
        ok: true,
        switchedTo: toPublicAccount(target, target.id),
      };
    } finally {
      zeroBuffer(activeCred?.buffer);
      zeroBuffer(targetBuffer);
      switching = false;
    }
  }

  async function addNewAccount({ relaunch = true, onReady } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    switching = true;
    let activeCred = null;
    try {
      const state = loadState();

      // Step A: Mandatory backup before clearing active login
      activeCred = readActiveCredential({ allowInteraction: true });
      if (activeCred.unavailable) {
        return {
          ok: false,
          error: `无法读取当前凭据（${activeCred.error}），已取消添加新账号以保护当前登录`,
        };
      }
      if (activeCred.exists && activeCred.buffer) {
        const backupRes = saveActiveRecord(state, activeCred, { automatic: true });
        if (!backupRes.ok) {
          return {
            ok: false,
            error: `备份当前账号失败（${backupRes.error}），已取消添加新账号以保护当前登录`,
          };
        }
      }

      // Step B: Quit Antigravity BEFORE clearing Keychain slots
      if (onReady) await onReady();
      const quitRes = await quitAntigravity();
      if (!quitRes?.ok) {
        return {
          ok: false,
          error: quitRes?.error || 'Antigravity 未能退出，已取消清理登录态',
        };
      }

      const commit = commitSession(state, activeCred);
      if (!commit.ok) return commit;
      clearStandaloneOAuthFiles(home);

      // Launch the official sign-in page.
      if (relaunch) {
        const result = await relaunchAfterCommit();
        if (!result.ok) return result;
      }

      return { ok: true };
    } finally {
      zeroBuffer(activeCred?.buffer);
      switching = false;
    }
  }

  return {
    accountsFile,
    isSwitching: () => switching,
    readActiveCredential,
    getStatus,
    getSavedStatus,
    isBusy,
    saveCurrent: args => mutate(saveCurrent, args),
    renameAccount: args => mutate(renameAccount, args),
    removeAccount: args => mutate(removeAccount, args),
    switchTo: async args => mutate(switchTo, args),
    addNewAccount: async args => mutate(addNewAccount, args),
  };
}
