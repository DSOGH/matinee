// Matinee link: lets your Matinee app see your Google Drive.
// It can only READ your files. It also keeps your watch spots so every device matches.

function doGet(e) {
  var a = e && e.parameter && e.parameter.a;
  if (a === 'token') return out_({ token: ScriptApp.getOAuthToken() });
  if (a === 'load') return out_({ m: read_('m'), p: read_('p') });
  return ContentService.createTextOutput('Your Matinee link works. Copy this page\'s address and paste it into the app.');
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var body = JSON.parse(e.postData.contents);
    ['m', 'p'].forEach(function (k) {
      if (!body[k]) return;
      var all = read_(k), t = k === 'm' ? 4 : 2;
      Object.keys(body[k]).forEach(function (id) {
        if (!all[id] || all[id][t] <= body[k][id][t]) all[id] = body[k][id];
      });
      write_(k, all);
    });
    return out_({ ok: true });
  } finally { lock.releaseLock(); }
}

function read_(k) {
  var all = PropertiesService.getScriptProperties().getProperties(), s = '';
  for (var i = 0; all[k + i] !== undefined; i++) s += all[k + i];
  try { return s ? JSON.parse(s) : {}; } catch (err) { return {}; }
}

function write_(k, obj) {
  var props = PropertiesService.getScriptProperties(), s = JSON.stringify(obj), set = {}, n = 0;
  for (; n * 2800 < s.length; n++) set[k + n] = s.substr(n * 2800, 2800);
  props.setProperties(set);
  while (props.getProperty(k + n) !== null) props.deleteProperty(k + n++);
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// This line is what makes Google ask for read-only access to Drive.
function access_() { DriveApp.getFiles().hasNext(); }
