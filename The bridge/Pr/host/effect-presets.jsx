/* Exact lookup in Premiere's active profile, without loading or changing effects. */
var PrBridgeEffectPresets = {
 profilePath: function () {
  var p = app.getPProPrefPath;
  if (typeof p === 'function') p = app.getPProPrefPath();
  if (!p && typeof app.getAppPrefPath === 'string') p = app.getAppPrefPath;
  if (!p || !Folder(String(p)).exists) throw new Error('PRESET_PROFILE_PATH_UNAVAILABLE');
  return Folder(String(p)).fsName;
 },

 lookup: function (request) {
  var name = request.name;
  if (typeof name !== 'string' || !name || name.length > 250 || /[\x00-\x1f]/.test(name)) throw new Error('INVALID_PRESET_NAME');
  var file = new File(this.profilePath() + '/Effect Presets and Custom Items.prfpset');
  var result = { status:'success', source:'active-profile', name:name, matchCount:null, applySupported:false };
  if (!file.exists) {
   result.profileState = 'file-missing';
   return result;
  }
  if (file.length > 16 * 1024 * 1024) throw new Error('PRESET_PROFILE_TOO_LARGE');
  file.encoding = 'UTF-8';
  if (!file.open('r')) throw new Error('PRESET_PROFILE_READ_FAILED');
  var data;
  try { data = file.read(); } finally { file.close(); }
  if (/<!DOCTYPE|<!ENTITY/i.test(data)) throw new Error('PRESET_PROFILE_UNSUPPORTED');
  var doc = new XML(data);
  if (String(doc.name()) !== 'PremiereData') throw new Error('PRESET_PROFILE_UNSUPPORTED');
  var ids = {}, items = doc.child('FilterPresetItem'), trees = doc.child('TreeItem'), i;
  for (i = 0; i < items.length(); i++) ids['$' + String(items[i].attribute('ObjectID'))] = true;
  var matches = 0;
  for (i = 0; i < trees.length(); i++) {
   var entry = trees[i].child('TreeItemBase');
   if (String(entry.child('Name')) === name &&
       ids['$' + String(entry.child('Data').attribute('ObjectRef'))]) matches++;
  }
  result.profileState = 'read';
  result.matchCount = matches;
  return result;
 }
};
