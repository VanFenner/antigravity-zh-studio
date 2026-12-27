// Query only the item reference and its partition ACL. Never request password data.
const inspect = String.raw`
ObjC.import('Foundation');
ObjC.import('Security');
function run(argv) {
  const bind = ObjC.bindFunction;
  bind('SecKeychainSetUserInteractionAllowed', ['int', ['bool']]);
  bind('SecItemCopyMatching', ['int', ['id','id*']]);
  bind('SecKeychainItemCopyAccess', ['int', ['id','id*']]);
  bind('SecAccessCopyMatchingACLList', ['id', ['id','id']]);
  bind('SecACLCopyContents', ['int', ['id','id*','id*','unsigned int*']]);
  const obj = v => String(v) === '[object Ref]' ? ObjC.castRefToObject(v) : v;
  if ($.SecKeychainSetUserInteractionAllowed(false) !== 0) return 'unknown';
  const query = $.NSMutableDictionary.alloc.init;
  query.setObjectForKey($('genp'), $('class'));
  query.setObjectForKey($(argv[0]), $('svce'));
  query.setObjectForKey($(argv[1]), $('acct'));
  query.setObjectForKey($.NSNumber.numberWithBool(true), $('r_Ref'));
  const item = Ref(), access = Ref();
  const code = $.SecItemCopyMatching(query, item);
  if (code === -25300) return 'missing';
  if (code !== 0) return 'lookup';
  if ($.SecKeychainItemCopyAccess(obj(item[0]), access) !== 0) return 'access';
  const acls = $.SecAccessCopyMatchingACLList(obj(access[0]), obj($.kSecACLAuthorizationPartitionID));
  if (!acls || acls.isNil()) return 'no-list';
  if (Number(acls.count) !== 1) return 'count-' + acls.count;
  const apps = Ref(), desc = Ref(), prompt = Ref();
  if ($.SecACLCopyContents(acls.objectAtIndex(0), apps, desc, prompt) !== 0) return 'contents';
  let xml = ObjC.unwrap(obj(desc[0]));
  if (/^(?:[0-9a-f]{2})+$/i.test(xml)) {
    xml = xml.replace(/../g, pair => String.fromCharCode(parseInt(pair,16)));
  }
  const plist = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(
    $(xml).dataUsingEncoding($.NSUTF8StringEncoding), 0, null, null);
  const parts = ObjC.deepUnwrap(plist).Partitions;
  return Array.isArray(parts) && parts.includes('apple-tool:') ? 'ok' : 'mismatch';
}
`;

export function inspectAccountAccess(runSpawn, service, slot) {
  const result = runSpawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', inspect, service, slot],
    { encoding: 'utf8', timeout: 5000 });
  const status = result.status === 0 ? result.stdout.trim() : 'unknown';
  return { ok: status === 'ok', missing: status === 'missing', status };
}
