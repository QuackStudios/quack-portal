const PORTAL = 'https://portal.quackstudios.com.au';
const ALERT_EMAIL = 'andrew@quackstudios.com.au';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const BACKUP_NAME = /^quack-production-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.dump\.age$/;

function portalBackupInventory() {
  const folderId = PropertiesService.getScriptProperties().getProperty('BACKUP_FOLDER_ID');
  if (!folderId) throw new Error('Set BACKUP_FOLDER_ID in Script Properties.');
  const folder = DriveApp.getFolderById(folderId);
  const owner = folder.getOwner()?.getEmail();
  if (folder.getSharingAccess() !== DriveApp.Access.PRIVATE ||
      !owner || [...folder.getEditors(), ...folder.getViewers()].some(user => user.getEmail() !== owner)) {
    throw new Error('The production backup folder must be private to its owner.');
  }
  const files = folder.getFiles();
  const backups = [];
  while (files.hasNext()) {
    const file = files.next();
    const name = file.getName();
    const match = BACKUP_NAME.exec(name);
    if (!match || file.getSize() < 100) continue;
    const timestamp = Date.parse(match[1] + 'T' + match.slice(2).join(':') + 'Z');
    if (Number.isFinite(timestamp)) backups.push({name, timestamp, bytes:file.getSize(), id:file.getId()});
  }
  return backups.sort((left, right) => right.timestamp - left.timestamp);
}

function verifyPortalBackup() {
  const latest = portalBackupInventory()[0];
  if (!latest) throw new Error('Google Drive has no encrypted Portal backup yet.');
  const folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('BACKUP_FOLDER_ID'));
  const items = folder.getFiles();
  const recoveryBundles = new Map();
  while (items.hasNext()) {
    const file = items.next();
    const label = /^(production-machine-keys|production-db|production-worker)-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.jsonc?\.age$/.exec(file.getName())?.[1];
    if (label && (!recoveryBundles.has(label) || file.getName() > recoveryBundles.get(label).getName())) {
      recoveryBundles.set(label, file);
    }
  }
  if (recoveryBundles.size !== 3) throw new Error('The encrypted production recovery bundles are incomplete.');
  for (const file of [DriveApp.getFileById(latest.id), ...recoveryBundles.values()]) {
    const size = file.getSize();
    if (size > 16 * 1024 * 1024) {
      console.log(JSON.stringify({name:file.getName(), bytes:size, sha256:null}));
      continue;
    }
    const encrypted = file.getBlob().getBytes();
    const header = 'age-encryption.org/v1';
    if (encrypted.length !== size || ![...header].every((char, index) => encrypted[index] === char.charCodeAt(0))) {
      throw new Error('Remote file failed the encrypted archive check.');
    }
    const sha256 = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, encrypted)
      .map(byte => (byte & 255).toString(16).padStart(2, '0')).join('');
    console.log(JSON.stringify({name:file.getName(), bytes:size, sha256}));
  }
}

function sendPortalMonitorTest() {
  MailApp.sendEmail(ALERT_EMAIL, 'Quack Portal monitoring test', 'Your production monitoring email destination is working.');
}

function portalBackupRetention() {
  const backups = portalBackupInventory().map(backup => {
    const date = new Date(backup.timestamp);
    const day = Utilities.formatDate(date, 'Australia/Brisbane', 'yyyy-MM-dd');
    const dayIndex = Date.parse(day + 'T00:00:00Z') / DAY;
    return {...backup, day, week:Math.floor((dayIndex + 3) / 7), month:day.slice(0, 7)};
  });
  const retained = new Set();
  function retain(group, limit) {
    const covered = new Set(backups.filter(backup => retained.has(backup.name)).map(backup => backup[group]));
    for (const backup of backups) {
      if (limit === 0) break;
      if (covered.has(backup[group])) continue;
      retained.add(backup.name);
      covered.add(backup[group]);
      limit--;
    }
  }
  retain('day', 7);
  retain('week', 4);
  retain('month', 3);
  console.log(JSON.stringify({
    reviewForRemoval: backups.filter(backup => !retained.has(backup.name)).map(backup => backup.name),
    totalBytes: backups.reduce((sum, file) => sum + file.bytes, 0)
  }));
}

function portalEndpointOk(response, expected) {
  try {
    return response.getResponseCode() === 200 && JSON.parse(response.getContentText()).status === expected;
  } catch {
    return false;
  }
}

function monitorQuackPortal() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const now = Date.now();
    const checks = [['Worker health', false, 3], ['Database readiness', false, 3]];
    try {
      const results = UrlFetchApp.fetchAll(['/healthz', '/readyz'].map(path => ({
        url: PORTAL + path, followRedirects: false, muteHttpExceptions: true
      })));
      checks[0][1] = portalEndpointOk(results[0], 'ok');
      checks[1][1] = portalEndpointOk(results[1], 'ready');
    } catch {
      // Keep both checks failed if the production hostname cannot be reached.
    }

    if (now - Number(props.getProperty('lastBackupCheck') || 0) >= HOUR) {
      let healthy = false;
      try {
        const latest = portalBackupInventory()[0];
        healthy = Boolean(latest && latest.timestamp <= now + HOUR && now - latest.timestamp <= 30 * HOUR);
      } catch {
        // Treat an unavailable or non-private Drive folder as a failed verification.
      }
      checks.push(['Private Drive backup missing, stale, or unverified', healthy, 2]);
      props.setProperty('lastBackupCheck', String(now));
    }

    const notify = [];
    for (const [label, passed, threshold] of checks) {
      const key = 'monitor:' + label;
      const state = JSON.parse(props.getProperty(key) || '{"failures":0,"notifiedAt":0}');
      state.failures = passed ? 0 : state.failures + 1;
      if (passed) state.notifiedAt = 0;
      if (state.failures >= threshold && (!state.notifiedAt || now - state.notifiedAt >= DAY)) {
        notify.push([key, label, state]);
      }
      props.setProperty(key, JSON.stringify(state));
    }
    if (!notify.length) return;
    MailApp.sendEmail(ALERT_EMAIL, 'Quack Portal production alert',
      notify.map(([, label]) => '- ' + label).join('\n') + '\n\nCheck Cloudflare and the production backup task.');
    for (const [key, , state] of notify) {
      state.notifiedAt = now;
      props.setProperty(key, JSON.stringify(state));
    }
  } finally {
    lock.releaseLock();
  }
}
