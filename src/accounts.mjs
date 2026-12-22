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
    let refreshHash = rawRefresh ? sha256Short(Buffer.from(rawRefresh, 'utf8')) : '';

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

function atomicWriteFile(filePath, data, mode = 0o600) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { mode });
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
    "  if (typeof $.SecKeychainSetUserInteractionAllowed === 'function') $.SecKeychainSetUserInteractionAllowed(allowInteraction);",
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

const MAC_KEYCHAIN_UNAVAILABLE_RE = /-25308|-25293|interaction not allowed|keychain.*locked/i;

export function createMacKeychainBackend({ runSpawn = spawnSync, platform = process.platform } = {}) {
  const isMac = platform === 'darwin';
  const readScript = buildMacKeychainReadScript();
  const writeScript = buildMacKeychainWriteScript();

  return {
    supported: isMac,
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
              ? '钥匙串访问被拒绝或已锁定，请在系统弹窗中点「允许」或「始终允许」'
              : '首次读取需授权访问 macOS 钥匙串：请点「↻ 刷新」或「保存/更新当前」并在弹窗中点「始终允许」',
          };
        }
        return {
          exists: false,
          unavailable: true,
          error: msg ? `读取钥匙串失败：${msg.slice(0, 180)}` : '读取钥匙串失败',
        };
      }
      const b64 = String(res.stdout || '').trim();
      if (!b64) return { exists: false, buffer: null };
      try {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length === 0) return { exists: false, buffer: null };
        return { exists: true, buffer: buf };
      } catch {
        return { exists: false, unavailable: true, error: '钥匙串凭据解码失败' };
      }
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

export function createAccountManager({
  accountsFile = DEFAULT_ACCOUNTS_FILE,
  home = os.homedir(),
  keychain = createMacKeychainBackend(),
  lifecycle = {},
  now = () => new Date().toISOString(),
} = {}) {
  let switching = false;

  const quitAntigravity =
    typeof lifecycle.quitAntigravity === 'function'
      ? lifecycle.quitAntigravity
      : async () => ({ ok: false, error: '未配置 Antigravity 退出器' });
  const launchAntigravity =
    typeof lifecycle.launchAntigravity === 'function'
      ? lifecycle.launchAntigravity
      : () => ({ ok: false, error: '未配置 Antigravity 启动器' });

  function loadState() {
    try {
      if (!fs.existsSync(accountsFile)) {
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
      const activeId = typeof parsed?.activeId === 'string' ? parsed.activeId : '';
      return { version: 1, activeId, accounts };
    } catch {
      return { version: 1, activeId: '', accounts: [] };
    }
  }

  function saveState(state) {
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
    atomicWriteFile(accountsFile, JSON.stringify(clean, null, 2) + '\n', 0o600);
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

  function saveActiveRecord(state, activeCred, { alias = '', createIfMissing = true } = {}) {
    if (activeCred.unavailable) {
      return { ok: false, error: activeCred.error || '无法读取当前钥匙串凭据' };
    }
    if (!activeCred.exists || !activeCred.buffer) {
      return { ok: false, error: '当前未检测到 Antigravity 登录凭据' };
    }

    const meta = activeCred.meta || extractCredentialMeta(activeCred.buffer);
    let record = findMatchingAccount(state, meta);
    const ts = now();
    const cleanedAlias = sanitizeAlias(alias);

    if (!record) {
      if (!createIfMissing) return { ok: true, skipped: true };
      const newId = `acc_${randomBytes(6).toString('hex')}`;
      const writeRes = keychain.write(VAULT_SERVICE, newId, activeCred.buffer);
      if (!writeRes.ok) {
        return { ok: false, error: writeRes.error || '保存凭据到钥匙串失败' };
      }
      record = {
        id: newId,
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
      const writeRes = keychain.write(VAULT_SERVICE, record.id, activeCred.buffer);
      if (!writeRes.ok) {
        return { ok: false, error: writeRes.error || '更新钥匙串凭据备份失败' };
      }
      if (meta.email) record.email = meta.email;
      if (cleanedAlias) record.alias = cleanedAlias;
      record.unified = Boolean(activeCred.unified || meta.unified);
      record.credHash = meta.credHash || record.credHash;
      record.refreshHash = meta.refreshHash || record.refreshHash;
      record.lastUsedAt = ts;
    }

    state.activeId = record.id;
    saveState(state);
    return { ok: true, record };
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
      const saved = saveActiveRecord(state, activeCred, { alias, createIfMissing: true });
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
    const cleanId = typeof id === 'string' ? id.trim() : '';
    const cleanAlias = sanitizeAlias(alias);
    if (!cleanId) return { ok: false, error: '缺少账号 ID' };
    if (!cleanAlias) return { ok: false, error: '别名不能为空' };

    const state = loadState();
    const target = state.accounts.find((a) => a.id === cleanId);
    if (!target) return { ok: false, error: '未找到指定账号' };

    target.alias = cleanAlias;
    saveState(state);
    return getStatus();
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
      const matched = activeCred.exists ? findMatchingAccount(state, activeCred.meta) : null;
      if (state.accounts[idx].id === state.activeId || (matched && matched.id === cleanId)) {
        return { ok: false, error: '请先切换到其他账号后再移除当前账号' };
      }
      const rmRes = keychain.remove(VAULT_SERVICE, cleanId);
      if (!rmRes.ok) {
        return { ok: false, error: rmRes.error || '删除钥匙串备份失败' };
      }
      state.accounts.splice(idx, 1);
      saveState(state);
      return snapshotStatus(state, activeCred);
    } finally {
      zeroBuffer(activeCred.buffer);
    }
  }

  function validateSwitchTarget(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return { ok: false, error: '缺少目标账号 ID' };
    const state = loadState();
    const target = state.accounts.find((a) => a.id === cleanId);
    if (!target) return { ok: false, error: '未找到目标账号' };
    const vaultRes = keychain.read(VAULT_SERVICE, cleanId, { allowInteraction: true });
    if (vaultRes.unavailable) {
      return { ok: false, error: vaultRes.error || '无法读取目标账号备份凭据' };
    }
    if (!vaultRes.exists || !vaultRes.buffer) {
      return { ok: false, error: '目标账号的钥匙串备份不存在，请重新登录并保存该账号' };
    }
    zeroBuffer(vaultRes.buffer);
    return { ok: true, target };
  }

  function backupCurrentBeforeAction() {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    const state = loadState();
    const activeCred = readActiveCredential({ allowInteraction: true });
    try {
      if (activeCred.unavailable) {
        return { ok: false, error: activeCred.error || '无法读取当前登录凭据' };
      }
      if (!activeCred.exists) {
        return { ok: true, skipped: true };
      }
      return saveActiveRecord(state, activeCred, { createIfMissing: true });
    } finally {
      zeroBuffer(activeCred.buffer);
    }
  }

  async function switchTo({ id, relaunch = true, skipBackup = false } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return { ok: false, error: '缺少目标账号 ID' };

    switching = true;
    let activeCred = null;
    let targetBuffer = null;
    let destBackup = null;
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

      // Step A: Protect current active login (refresh existing backup or auto-save unsaved account)
      if (!skipBackup) {
        activeCred = readActiveCredential({ allowInteraction: true });
        if (activeCred.unavailable) {
          return {
            ok: false,
            error: `无法读取当前凭据（${activeCred.error}），已中止切换以保护当前登录`,
          };
        }
        if (activeCred.exists && activeCred.buffer) {
          const backupRes = saveActiveRecord(state, activeCred, { createIfMissing: true });
          if (!backupRes.ok) {
            return {
              ok: false,
              error: `备份当前账号失败（${backupRes.error}），已中止切换以保护当前登录`,
            };
          }
        }
      }

      // Step B: Quit Antigravity BEFORE mutating active Keychain slots
      const quitRes = await quitAntigravity();
      if (!quitRes?.ok) {
        return {
          ok: false,
          error: quitRes?.error || 'Antigravity 未能退出，已中止切换以防凭据损坏',
        };
      }

      // Step C: Snapshot destination slot & write target slot atomically with rollback
      const targetUnified = Boolean(targetMeta.unified || target.unified);
      const targetSlot = targetUnified ? ACTIVE_ACCOUNT_UNIFIED : ACTIVE_ACCOUNT_LEGACY;
      const oldSlot = targetUnified ? ACTIVE_ACCOUNT_LEGACY : ACTIVE_ACCOUNT_UNIFIED;
      const oldFlag = hasUnifiedFlag(home);

      const priorDest = keychain.read(ACTIVE_SERVICE, targetSlot, { allowInteraction: true });
      if (priorDest.unavailable) {
        if (relaunch) launchAntigravity();
        return { ok: false, error: priorDest.error || '无法备份目标槽位，已中止切换' };
      }
      destBackup = priorDest.exists ? priorDest.buffer : null;

      const writeRes = keychain.write(ACTIVE_SERVICE, targetSlot, targetBuffer);
      if (!writeRes.ok) {
        if (relaunch) launchAntigravity();
        return { ok: false, error: writeRes.error || '写入目标账号凭据失败' };
      }

      try {
        setUnifiedFlag(home, targetUnified);
      } catch (err) {
        // Rollback destination slot and flag
        try {
          if (destBackup) keychain.write(ACTIVE_SERVICE, targetSlot, destBackup);
          else keychain.remove(ACTIVE_SERVICE, targetSlot);
        } catch {
          // ignore rollback secondary error
        }
        try {
          setUnifiedFlag(home, oldFlag);
        } catch {
          // ignore
        }
        if (relaunch) launchAntigravity();
        return { ok: false, error: `更新会话标记失败（${err.message}），已尝试回滚原凭据` };
      }

      keychain.remove(ACTIVE_SERVICE, oldSlot);
      clearStandaloneOAuthFiles(home);

      // Step D: Update metadata
      const ts = now();
      state.activeId = target.id;
      target.unified = targetUnified;
      if (targetMeta.email) target.email = targetMeta.email;
      target.credHash = targetMeta.credHash || target.credHash;
      target.refreshHash = targetMeta.refreshHash || target.refreshHash;
      target.lastUsedAt = ts;
      saveState(state);

      // Step E: Relaunch Antigravity
      if (relaunch) {
        launchAntigravity();
      }

      return {
        ok: true,
        switchedTo: toPublicAccount(target, target.id),
      };
    } finally {
      zeroBuffer(activeCred?.buffer);
      zeroBuffer(targetBuffer);
      zeroBuffer(destBackup);
      switching = false;
    }
  }

  async function addNewAccount({ relaunch = true, skipBackup = false } = {}) {
    if (switching) return { ok: false, error: '正在切换账号，请稍候' };
    switching = true;
    let activeCred = null;
    try {
      const state = loadState();

      // Step A: Mandatory backup before clearing active login
      if (!skipBackup) {
        activeCred = readActiveCredential({ allowInteraction: true });
        if (activeCred.unavailable) {
          return {
            ok: false,
            error: `无法读取当前凭据（${activeCred.error}），已取消添加新账号以保护当前登录`,
          };
        }
        if (activeCred.exists && activeCred.buffer) {
          const backupRes = saveActiveRecord(state, activeCred, { createIfMissing: true });
          if (!backupRes.ok) {
            return {
              ok: false,
              error: `备份当前账号失败（${backupRes.error}），已取消添加新账号以保护当前登录`,
            };
          }
        }
      }

      // Step B: Quit Antigravity BEFORE clearing Keychain slots
      const quitRes = await quitAntigravity();
      if (!quitRes?.ok) {
        return {
          ok: false,
          error: quitRes?.error || 'Antigravity 未能退出，已取消清理登录态',
        };
      }

      // Step C: Clear both active slots, unified flag, and standalone oauth cache
      const rmLegacy = keychain.remove(ACTIVE_SERVICE, ACTIVE_ACCOUNT_LEGACY);
      const rmUnified = keychain.remove(ACTIVE_SERVICE, ACTIVE_ACCOUNT_UNIFIED);
      if (!rmLegacy.ok || !rmUnified.ok) {
        if (relaunch) launchAntigravity();
        return {
          ok: false,
          error: rmLegacy.error || rmUnified.error || '清空活跃凭据槽位失败',
        };
      }
      setUnifiedFlag(home, false);
      clearStandaloneOAuthFiles(home);

      // Step D: Clear activeId pointer
      state.activeId = '';
      saveState(state);

      // Step E: Relaunch Antigravity to official sign-in page
      if (relaunch) {
        launchAntigravity();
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
    saveCurrent,
    renameAccount,
    removeAccount,
    validateSwitchTarget,
    backupCurrentBeforeAction,
    switchTo,
    addNewAccount,
  };
}
