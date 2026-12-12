/* Private study data: durable local storage, reviewed backups and conditional cloud sync. */
export const PERSONAL_BACKUP_APP = 'topic-katha';
export const PERSONAL_BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 25 * 1024 * 1024;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_CLOUD_BYTES = 750000;
const MAX_RECORDS = 10000;
const MIGRATION_KEY = 'personal-data-migrated-v1';
const ALLOWED_PREFIXES = ['reading:', 'annotation:', 'plan:', 'draft:', 'bookmark:', 'preference:'];
const SECRET_KEYS = /^(?:password|idToken|refreshToken|accessToken|token|credential|credentials|private_key|privateKey|serviceAccount|apiKey|FIREBASE_API_KEY)$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const enc = new TextEncoder();
const copy = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();
const uuid = () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const plainObject = (value) => value && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const isOnline = () => typeof navigator === 'undefined' || navigator.onLine !== false;
const stableJson = (value) => JSON.stringify(value, function (key, current) {
  if (!plainObject(current)) return current;
  return Object.fromEntries(Object.keys(current).sort().map((name) => [name, current[name]]));
});

function cleanJson(value, depth = 0, rejectSecrets = false) {
  if (depth > 24) throw new Error('બેકઅપનું માળખું ખૂબ જટિલ છે.');
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    if (enc.encode(value).length > MAX_RECORD_BYTES) throw new Error('બેકઅપમાં એક નોંધ ખૂબ મોટી છે.');
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) {
    if (value.length > MAX_RECORDS) throw new Error('બેકઅપમાં ઘણી બધી નોંધો છે.');
    return value.map((v) => cleanJson(v, depth + 1, rejectSecrets));
  }
  if (!plainObject(value)) throw new Error('બેકઅપમાં અજાણ્યો ડેટા છે.');
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error('બેકઅપમાં માન્ય ન હોય એવી માહિતી છે.');
    if (SECRET_KEYS.test(key)) {
      if (rejectSecrets) throw new Error('બેકઅપમાં લૉગિનની માહિતી હોવી ન જોઈએ.');
      continue;
    }
    if (val !== undefined) out[key] = cleanJson(val, depth + 1, rejectSecrets);
  }
  return out;
}

export function isPersonalKey(key) {
  return typeof key === 'string' && ALLOWED_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length) && enc.encode(key).length <= 1000 && !/[\u0000-\u001f]/u.test(key);
}

export function personalDocumentId(key) {
  if (!isPersonalKey(key)) throw new Error('નોંધની ઓળખ માન્ય નથી.');
  let bytes = '';
  for (const byte of enc.encode(key)) bytes += String.fromCharCode(byte);
  return btoa(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function cleanPersonalValue(key, value, rejectSecrets = false) {
  let result = cleanJson(value, 0, rejectSecrets);
  if (key === 'preference:searchScope') {
    if (!['section', 'all'].includes(result)) throw new Error('શોધની પસંદગી માન્ય નથી.');
  } else if (key.startsWith('preference:')) {
    throw new Error('અજાણી વ્યક્તિગત પસંદગી છે.');
  } else if (key.startsWith('bookmark:')) {
    if (typeof result === 'boolean') result = { topicId: key.slice(9), value: result };
    if (!plainObject(result)) throw new Error('બુકમાર્કની માહિતી માન્ય નથી.');
    result = { topicId: key.slice(9), value: result.value !== false };
  } else {
    if (!plainObject(result)) throw new Error('નોંધની માહિતી માન્ય નથી.');
    if (key.startsWith('draft:')) {
      if (typeof result.title !== 'string' || typeof result.content !== 'string') throw new Error('નોંધનું શીર્ષક અથવા લખાણ નથી.');
      result.id = typeof result.id === 'string' ? result.id : key.slice(6);
      result.isLocalDraft = true;
      delete result.pendingSync;
      delete result.syncConflict;
      delete result.serverUpdateTime;
    }
    if (key.startsWith('plan:')) {
      if (typeof result.id !== 'string' || typeof result.title !== 'string' || !Array.isArray(result.items) || result.items.length > 2000) throw new Error('કથા તૈયારીની માહિતી માન્ય નથી.');
      for (const name of ['introduction', 'notes', 'conclusion', 'updatedAt']) if (result[name] !== undefined && typeof result[name] !== 'string') throw new Error('કથા તૈયારીનું લખાણ માન્ય નથી.');
      for (const item of result.items) {
        if (!plainObject(item) || typeof item.id !== 'string' || !['quote', 'chapter', 'note'].includes(item.kind)) throw new Error('કથા તૈયારીનો મુદ્દો માન્ય નથી.');
        for (const name of ['topicId', 'sourceTitle', 'sourcePath', 'section', 'sourceVersion', 'format', 'heading', 'note', 'quote', 'markdown', 'addedAt']) if (item[name] !== undefined && typeof item[name] !== 'string') throw new Error('કથા તૈયારીનો સંદર્ભ માન્ય નથી.');
        if (item.anchor !== undefined && item.anchor !== null) validateAnchor(item.anchor);
      }
    }
    if (key.startsWith('annotation:')) {
      if (typeof result.id !== 'string' || typeof result.topicId !== 'string' || typeof result.quote !== 'string') throw new Error('હાઇલાઇટનો સંદર્ભ માન્ય નથી.');
      validateAnchor(result);
      if (result.color !== undefined && !['yellow', 'green', 'blue'].includes(result.color)) throw new Error('હાઇલાઇટનો રંગ માન્ય નથી.');
      for (const name of ['note', 'tag', 'updatedAt']) if (result[name] !== undefined && typeof result[name] !== 'string') throw new Error('હાઇલાઇટની નોંધ માન્ય નથી.');
    }
    if (key.startsWith('reading:') && typeof result.topicId !== 'string') throw new Error('વાંચનનો સંદર્ભ માન્ય નથી.');
  }
  if (enc.encode(JSON.stringify(result)).length > MAX_RECORD_BYTES) throw new Error('આ નોંધ ખૂબ મોટી છે; તેને નાની નોંધોમાં વહેંચો.');
  return result;
}

function validateAnchor(anchor) {
  if (!plainObject(anchor) || typeof anchor.quote !== 'string') throw new Error('લખાણનો સંદર્ભ માન્ય નથી.');
  for (const name of ['prefix', 'suffix', 'textFingerprint', 'topicId', 'sourceTitle', 'sourcePath', 'sourceVersion', 'section']) if (anchor[name] !== undefined && typeof anchor[name] !== 'string') throw new Error('લખાણનો સંદર્ભ માન્ય નથી.');
  for (const name of ['start', 'end']) if (anchor[name] !== undefined && (!Number.isInteger(anchor[name]) || anchor[name] < 0)) throw new Error('હાઇલાઇટનું સ્થાન માન્ય નથી.');
  if (anchor.start !== undefined && anchor.end !== undefined && anchor.end < anchor.start) throw new Error('હાઇલાઇટનું સ્થાન માન્ય નથી.');
}

function cleanBackupRecord(record, rejectSecrets = false) {
  if (!plainObject(record) || !isPersonalKey(record.key)) throw new Error('બેકઅપમાં અજાણી પ્રકારની નોંધ છે.');
  if (record.deleted !== undefined && typeof record.deleted !== 'boolean') throw new Error('નોંધની સ્થિતિ માન્ય નથી.');
  const deleted = record.deleted === true;
  if (record.modifiedAt !== undefined && (typeof record.modifiedAt !== 'string' || !Number.isFinite(Date.parse(record.modifiedAt)))) throw new Error('નોંધની તારીખ માન્ય નથી.');
  return { key: record.key, value: deleted ? null : cleanPersonalValue(record.key, record.value, rejectSecrets), deleted, modifiedAt: record.modifiedAt || now() };
}

function cleanTopic(topic) {
  if (!plainObject(topic) || typeof topic.title !== 'string' || typeof topic.content !== 'string') throw new Error('બેકઅપની નોંધ અધૂરી છે.');
  const out = {};
  for (const field of ['id', 'title', 'content', 'section', 'folderPath', 'path', 'format', 'updatedAt', 'isLocalDraft', 'pendingSync']) {
    if (topic[field] !== undefined) {
      if (['isLocalDraft', 'pendingSync'].includes(field) ? typeof topic[field] !== 'boolean' : typeof topic[field] !== 'string') throw new Error('નોંધની વિગત માન્ય નથી.');
      out[field] = cleanJson(topic[field]);
    }
  }
  return out;
}

export function makePersonalBackup({ records = [], topics = [], bookmarks = [], editorDrafts = {}, sourceHistory = {}, conflicts = [] } = {}) {
  const safeRecords = records.map((entry) => cleanBackupRecord(entry));
  const includedDraftIds = new Set(safeRecords.filter((r) => r.key.startsWith('draft:') && !r.deleted).map((r) => r.value.id));
  const notes = topics.filter((t) => (t.isLocalDraft || t.pendingSync) && !includedDraftIds.has(t.id)).map(cleanTopic);
  return {
    app: PERSONAL_BACKUP_APP, version: PERSONAL_BACKUP_VERSION, createdAt: now(),
    records: safeRecords, notes,
    bookmarks: [...new Set(Array.from(bookmarks).filter((v) => typeof v === 'string'))],
    editorDrafts: cleanJson(editorDrafts || {}), sourceHistory: cleanJson(sourceHistory || {}),
    conflicts: conflicts.map((r) => cleanBackupRecord(r)),
  };
}

export function validatePersonalBackup(input) {
  if (typeof input === 'string' && enc.encode(input).length > MAX_BACKUP_BYTES) throw new Error('બેકઅપ ૨૫ MBથી મોટો છે.');
  const data = typeof input === 'string' ? JSON.parse(input) : input;
  if (!plainObject(data) || data.app !== PERSONAL_BACKUP_APP || data.version !== PERSONAL_BACKUP_VERSION) throw new Error('આ કથા એપનો માન્ય બેકઅપ નથી.');
  if (data.createdAt !== undefined && (typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)))) throw new Error('બેકઅપની તારીખ માન્ય નથી.');
  if (enc.encode(JSON.stringify(data)).length > MAX_BACKUP_BYTES) throw new Error('બેકઅપ ૨૫ MBથી મોટો છે.');
  // Validate every supplied property before discarding unknown fields.
  cleanJson(data, 0, true);
  const arrays = ['records', 'notes', 'bookmarks', 'conflicts'];
  for (const name of arrays) {
    if (data[name] !== undefined && (!Array.isArray(data[name]) || data[name].length > MAX_RECORDS)) throw new Error('બેકઅપમાં નોંધોની યાદી માન્ય નથી.');
  }
  const records = (data.records || []).map((record) => cleanBackupRecord(record, true));
  if (new Set(records.map((r) => r.key)).size !== records.length) throw new Error('બેકઅપમાં એક જ ઓળખની નોંધ વારંવાર છે.');
  if ((data.bookmarks || []).some((id) => typeof id !== 'string' || id.length > 1000)) throw new Error('બુકમાર્કની યાદી માન્ય નથી.');
  return {
    app: PERSONAL_BACKUP_APP, version: PERSONAL_BACKUP_VERSION,
    createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
    records, notes: (data.notes || []).map(cleanTopic), bookmarks: [...new Set(data.bookmarks || [])],
    editorDrafts: cleanJson(data.editorDrafts || {}, 0, true),
    sourceHistory: cleanJson(data.sourceHistory || {}, 0, true),
    conflicts: (data.conflicts || []).map((record) => cleanBackupRecord(record, true)),
  };
}

function sameValue(left, right) {
  return !!left && !!right && !!left.deleted === !!right.deleted && (left.deleted || stableJson(left.value) === stableJson(right.value));
}

export function choosePersonalMerge(local, remote) {
  if (!local) return 'remote';
  if (sameValue(local, remote)) return 'same';
  if (!local.dirty) return 'remote';
  if (local.serverUpdateTime && local.serverUpdateTime === remote.serverUpdateTime) return 'local';
  if (local.key.startsWith('reading:') || local.key.startsWith('bookmark:') || local.key.startsWith('preference:')) {
    return Date.parse(local.modifiedAt || 0) > Date.parse(remote.modifiedAt || 0) ? 'local' : 'remote';
  }
  return 'conflict';
}

function copyEntry(record, createId = uuid, suffix = ' (બેકઅપની નકલ)') {
  const prefix = record.key.slice(0, record.key.indexOf(':') + 1);
  const id = `${prefix === 'draft:' ? 'draft-' : ''}${createId()}`;
  const value = copy(record.value);
  value.id = id;
  if (typeof value.title === 'string') value.title += suffix;
  if (prefix === 'annotation:') value.note = `${value.note || ''}${value.note ? '\n' : ''}${suffix.trim()}`;
  return { key: `${prefix}${id}`, value, modifiedAt: now(), deleted: false };
}

export function planPersonalRestore(currentRecords, incomingRecords, createId = uuid) {
  const existing = new Map(currentRecords.map((r) => [r.key, r]));
  const changes = [];
  let copied = 0;
  let skipped = 0;
  for (const raw of incomingRecords) {
    const record = cleanBackupRecord(raw, true);
    if (record.deleted) { skipped++; continue; } // A backup never deletes current work.
    const previous = existing.get(record.key);
    if (sameValue(previous, record)) { skipped++; continue; }
    if (record.key.startsWith('bookmark:')) {
      if (record.value.value === false || (previous && !previous.deleted && previous.value.value !== false)) { skipped++; continue; }
    } else if (record.key.startsWith('reading:') || record.key.startsWith('preference:')) {
      if (previous && !previous.deleted && Date.parse(previous.modifiedAt) >= Date.parse(record.modifiedAt)) { skipped++; continue; }
    } else if (previous && !previous.deleted) {
      const duplicate = copyEntry(record, createId);
      changes.push(duplicate);
      existing.set(duplicate.key, duplicate);
      copied++;
      continue;
    }
    changes.push(record);
    existing.set(record.key, record);
  }
  return { changes, copied, skipped };
}

export function userIdFromAuth(auth) {
  if (typeof auth?.uid === 'string' && auth.uid) return auth.uid;
  if (typeof auth?.localId === 'string' && auth.localId) return auth.localId;
  try {
    const segment = auth?.idToken?.split('.')[1];
    if (!segment) return null;
    const padded = segment.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(segment.length / 4) * 4, '=');
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const data = JSON.parse(new TextDecoder().decode(bytes));
    return typeof data.sub === 'string' ? data.sub : (typeof data.user_id === 'string' ? data.user_id : null);
  } catch { return null; }
}

function recordFromCloud(doc) {
  const fields = doc.fields || {};
  const key = fields.key?.stringValue;
  if (!isPersonalKey(key)) throw new Error('સિંકમાં નોંધનો સંદર્ભ ઓળખાયો નથી.');
  if (typeof doc.updateTime !== 'string' || !doc.updateTime) throw new Error('સિંકમાં નોંધની આવૃત્તિ ઉપલબ્ધ નથી.');
  const deleted = fields.deleted?.booleanValue === true;
  const record = cleanBackupRecord({ key, deleted, value: deleted ? null : JSON.parse(fields.payload?.stringValue || 'null'), modifiedAt: fields.modifiedAt?.stringValue });
  return { ...record, serverUpdateTime: doc.updateTime || '', revision: uuid(), dirty: false };
}

function logicalRecord(key, record) {
  return { key, value: copy(record.value), deleted: !!record.deleted, modifiedAt: record.modifiedAt };
}

function displayValue(record) {
  if (!record || record.deleted) return 'આ નોંધ દૂર કરેલી છે.';
  const v = record.value;
  if (!v || typeof v !== 'object') return String(v || '');
  if (typeof v.content === 'string') return `${v.title || ''}\n\n${v.content}`;
  if (typeof v.quote === 'string') return `${v.sourceTitle || ''}\n\n${v.quote}\n\n${v.note || ''}`;
  if (Array.isArray(v.items)) return `${v.title || ''}\n\n${v.notes || ''}\n\n${v.items.map((item, i) => `${i + 1}. ${item.sourceTitle || item.title || ''}\n${item.quote || item.content || ''}\n${item.note || ''}`).join('\n\n')}`;
  return v.title || v.topicId || 'સાચવેલી વ્યક્તિગત માહિતી';
}

export async function createPersonalData(host) {
  let uid = null;
  let storageKey = '';
  let records = Object.create(null);
  let lastSync = '';
  let epoch = 0;
  let writeQueue = Promise.resolve();
  let syncPromise = null;
  let abortController = null;
  let syncTimer = null;
  let status = { state: 'local', message: '', storageError: '', oversized: 0 };
  const listeners = new Set();
  const unsavedAccounts = new Map();
  let ui = null;

  function getStatus() {
    const all = Object.values(records);
    return { ...status, userId: uid, pending: all.filter((r) => r.dirty).length, conflicts: all.filter((r) => r.conflict).length, lastSync, total: all.filter((r) => !r.deleted).length };
  }

  function emit(keys = [], source = 'local') {
    for (const fn of listeners) {
      try { fn({ keys: [...new Set(keys)], source, status: getStatus() }); } catch (error) { console.warn('Personal view update failed', error); }
    }
    renderStatus();
  }

  function snapshot() {
    return { version: 1, records: copy(records), lastSync };
  }

  function persist() {
    const key = storageKey;
    const data = snapshot();
    unsavedAccounts.set(key, data);
    const operation = writeQueue.catch(() => {}).then(() => host.dbSetMeta(key, data));
    writeQueue = operation;
    operation.then(() => {
      if (unsavedAccounts.get(key) === data) unsavedAccounts.delete(key);
      if (key === storageKey && status.storageError) { status.storageError = ''; emit([], 'status'); }
    }, () => {
      if (key === storageKey) { status.storageError = 'આ ઉપકરણમાં સાચવવામાં મુશ્કેલી છે. હવે બેકઅપ લો.'; emit([], 'status'); }
    });
    return operation;
  }

  function active(context) { return context.epoch === epoch && context.uid === uid; }
  function assertActive(context) {
    if (!active(context)) { const e = new Error('ખાતું બદલાયું; ફરી પ્રયાસ કરો.'); e.name = 'AbortError'; throw e; }
  }

  function dirtyRecord(key, value, deleted, previous, modifiedAt = now()) {
    return { key, value, deleted, modifiedAt, revision: uuid(), dirty: true, serverUpdateTime: previous?.serverUpdateTime || '', ...(previous?.conflict ? { conflict: previous.conflict } : {}) };
  }

  function scheduleSync(key = '') {
    clearTimeout(syncTimer);
    if (typeof window === 'undefined' || !uid || !isOnline()) return;
    syncTimer = setTimeout(() => { sync().catch(() => {}); }, key.startsWith('reading:') ? 20000 : 6000);
  }

  async function set(key, value, options = {}) {
    if (!isPersonalKey(key)) throw new Error('નોંધની ઓળખ માન્ય નથી.');
    let modifiedAt = now();
    if (Object.prototype.hasOwnProperty.call(options || {}, 'modifiedAt')) {
      if (!key.startsWith('reading:')) throw new Error('પાછલી તારીખ ફક્ત વાંચનસ્થાન માટે વાપરી શકાય.');
      if (typeof options.modifiedAt !== 'string' || !Number.isFinite(Date.parse(options.modifiedAt))) throw new Error('વાંચનસ્થાનની તારીખ માન્ય નથી.');
      modifiedAt = new Date(options.modifiedAt).toISOString();
      if (records[key] && Date.parse(records[key].modifiedAt) >= Date.parse(modifiedAt)) return;
    }
    const safe = cleanPersonalValue(key, value);
    if (records[key] && !records[key].deleted && stableJson(records[key].value) === stableJson(safe)) return;
    records[key] = dirtyRecord(key, safe, false, records[key], modifiedAt);
    emit([key]);
    await persist();
    scheduleSync(key);
  }

  async function remove(key) {
    if (!isPersonalKey(key)) throw new Error('નોંધની ઓળખ માન્ય નથી.');
    if (records[key]?.deleted) return;
    records[key] = dirtyRecord(key, null, true, records[key]);
    emit([key]);
    await persist();
    scheduleSync(key);
  }

  function get(key, fallback = null) {
    const record = records[key];
    return record && !record.deleted ? copy(record.value) : fallback;
  }

  function entries(prefix = '') {
    return Object.entries(records).filter(([key, record]) => key.startsWith(prefix) && !record.deleted).map(([key, record]) => [key, copy(record.value)]);
  }

  async function migrateLegacy() {
    if (!uid) return;
    const context = { uid, epoch };
    const migrated = await host.dbGetMeta(MIGRATION_KEY, null);
    assertActive(context);
    if (migrated) return;
    const legacyLocal = await host.dbGetMeta('personal-data-v1:local', null);
    assertActive(context);
    if (legacyLocal?.records && plainObject(legacyLocal.records)) {
      for (const [key, record] of Object.entries(legacyLocal.records)) {
        if (!records[key] && isPersonalKey(key)) {
          try {
            const clean = cleanBackupRecord({ ...record, key });
            records[key] = dirtyRecord(key, clean.value, clean.deleted, null, clean.modifiedAt);
          } catch { /* Invalid old entries stay in their original backup. */ }
        }
      }
    }
    const topics = await host.getTopics?.() || [];
    assertActive(context);
    for (const topic of topics) {
      if (!topic.isLocalDraft || (topic.ownerUid && topic.ownerUid !== uid)) continue;
      const key = `draft:${topic.id}`;
      if (!records[key]) records[key] = dirtyRecord(key, cleanPersonalValue(key, { ...topic, ownerUid: uid }), false, null);
    }
    const bookmarks = await host.getBookmarks?.() || [];
    assertActive(context);
    for (const topicId of bookmarks) {
      const key = `bookmark:${topicId}`;
      if (!records[key] && isPersonalKey(key)) records[key] = dirtyRecord(key, { topicId, value: true }, false, null);
    }
    await persist();
    assertActive(context);
    await host.dbSetMeta(MIGRATION_KEY, { uid, migratedAt: now() });
  }

  async function setAccount() {
    const nextUid = userIdFromAuth(host.getAuth?.());
    if (storageKey && uid === nextUid) return;
    clearTimeout(syncTimer);
    abortController?.abort();
    epoch++;
    syncPromise = null;
    await writeQueue.catch(() => {});
    const accountEpoch = epoch;
    uid = nextUid;
    storageKey = `personal-data-v1:${uid ? encodeURIComponent(uid) : 'local'}`;
    const unsaved = unsavedAccounts.get(storageKey);
    const saved = unsaved || await host.dbGetMeta(storageKey, null);
    if (accountEpoch !== epoch) return;
    records = Object.create(null);
    for (const [key, raw] of Object.entries(saved?.records || {})) {
      try {
        const clean = cleanBackupRecord({ ...raw, key });
        records[key] = { ...clean, revision: raw.revision || uuid(), dirty: raw.dirty !== false, serverUpdateTime: raw.serverUpdateTime || '' };
        if (raw.conflict) records[key].conflict = { ...cleanBackupRecord(raw.conflict), serverUpdateTime: raw.conflict.serverUpdateTime || '', missing: !!raw.conflict.missing };
      } catch { /* Preserve the original storage record; do not execute malformed data. */ }
    }
    lastSync = saved?.lastSync || '';
    status = { state: isOnline() ? 'local' : 'offline', message: '', storageError: unsaved ? 'આ ઉપકરણમાં સાચવવામાં મુશ્કેલી છે. હવે બેકઅપ લો.' : '', oversized: 0 };
    try { await migrateLegacy(); } catch (error) { if (error.name === 'AbortError') return; throw error; }
    if (accountEpoch !== epoch) return;
    emit(Object.keys(records), 'account');
  }

  function collectionUrl(context) {
    return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(host.projectId)}/databases/(default)/documents/users/${encodeURIComponent(context.uid)}/studyData`;
  }

  async function request(context, url, options = {}) {
    assertActive(context);
    const controller = new AbortController();
    const stop = () => controller.abort();
    context.signal.addEventListener('abort', stop, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 25000);
    try {
      const response = await fetch(url, { ...options, headers: { Authorization: `Bearer ${context.token}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }, signal: controller.signal, cache: 'no-store' });
      assertActive(context);
      if (!response.ok) {
        const error = new Error(`Personal sync HTTP ${response.status}`);
        error.status = response.status;
        try { error.code = (await response.json()).error?.status; } catch { /* status is sufficient */ }
        throw error;
      }
      const data = await response.json();
      assertActive(context);
      return data;
    } catch (error) {
      if (timedOut) throw new Error('Personal sync timed out');
      throw error;
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', stop);
    }
  }

  async function listRemote(context) {
    const map = new Map();
    let pageToken = '';
    let pages = 0;
    do {
      const params = new URLSearchParams({ pageSize: '100' });
      if (pageToken) params.set('pageToken', pageToken);
      const data = await request(context, `${collectionUrl(context)}?${params}`);
      for (const doc of data.documents || []) {
        const record = recordFromCloud(doc);
        if (map.has(record.key)) throw new Error('સિંકમાં એક જ નોંધની બે ઓળખ મળી.');
        map.set(record.key, record);
      }
      pageToken = data.nextPageToken || '';
      if (++pages > 200 || map.size > MAX_RECORDS) throw new Error('સિંકમાં નોંધોની સંખ્યા મર્યાદાથી વધુ છે.');
    } while (pageToken);
    return map;
  }

  async function runSync() {
    if (!uid) { status.state = 'local'; status.message = 'મોબાઇલ અને કમ્પ્યુટર વચ્ચે સિંક માટે લૉગિન કરો.'; emit([], 'status'); return getStatus(); }
    if (!isOnline()) { status.state = 'offline'; status.message = ''; emit([], 'status'); return getStatus(); }
    abortController = new AbortController();
    const context = { uid, epoch, signal: abortController.signal, token: null };
    const changed = new Set();
    status.state = 'syncing'; status.message = ''; status.oversized = 0;
    emit([], 'status');
    try {
      context.token = await host.getIdToken();
      assertActive(context);
      if (!context.token) throw Object.assign(new Error('Sign-in required'), { status: 401 });
      const remote = await listRemote(context);
      assertActive(context);
      for (const [key, server] of remote) {
        const local = records[key];
        const choice = choosePersonalMerge(local, server);
        if (choice === 'remote' || choice === 'same') {
          records[key] = { ...server, revision: local?.revision || server.revision, dirty: false };
          if (choice === 'remote') changed.add(key);
        } else if (choice === 'local') {
          local.serverUpdateTime = server.serverUpdateTime;
          delete local.conflict;
        } else {
          local.conflict = { ...server };
        }
      }
      for (const [key, local] of Object.entries(records)) {
        if (!remote.has(key) && local.serverUpdateTime) {
          local.conflict = { key, value: null, deleted: true, modifiedAt: now(), serverUpdateTime: '', missing: true };
        }
      }
      for (const [key, item] of Object.entries(records)) {
        assertActive(context);
        if (!item.dirty || item.conflict) continue;
        const payload = item.deleted ? 'null' : JSON.stringify(item.value);
        if (enc.encode(payload).length > MAX_CLOUD_BYTES) { status.oversized++; continue; }
        const revision = item.revision;
        const params = new URLSearchParams();
        if (item.serverUpdateTime) params.set('currentDocument.updateTime', item.serverUpdateTime);
        else params.set('currentDocument.exists', 'false');
        try {
          const doc = await request(context, `${collectionUrl(context)}/${personalDocumentId(key)}?${params}`, {
            method: 'PATCH', body: JSON.stringify({ fields: { key: { stringValue: key }, payload: { stringValue: payload }, deleted: { booleanValue: !!item.deleted }, modifiedAt: { stringValue: item.modifiedAt } } }),
          });
          assertActive(context);
          const latest = records[key];
          if (latest) {
            latest.serverUpdateTime = doc.updateTime || '';
            if (latest.revision === revision) latest.dirty = false;
          }
        } catch (error) {
          if ([409, 412].includes(error.status) || error.code === 'FAILED_PRECONDITION' || error.code === 'ALREADY_EXISTS') {
            try {
              const doc = await request(context, `${collectionUrl(context)}/${personalDocumentId(key)}`);
              records[key].conflict = recordFromCloud(doc);
            } catch (readError) {
              if (readError.status !== 404) throw readError;
              records[key].conflict = { key, value: null, deleted: true, modifiedAt: now(), serverUpdateTime: '', missing: true };
            }
          } else throw error;
        }
      }
      lastSync = now();
      status.state = 'local';
      if (status.oversized) status.message = 'કેટલીક મોટી નોંધો આ ઉપકરણમાં સાચવાઈ છે. તેનો બેકઅપ લો અથવા નાની નોંધોમાં વહેંચો.';
      await persist();
      emit([...changed], 'cloud');
    } catch (error) {
      if (!active(context) || error.name === 'AbortError') return getStatus();
      if (error.status === 403) {
        status.state = 'setup-required';
        status.message = 'વ્યક્તિગત સિંકની પરવાનગી ઉપલબ્ધ નથી. સુધારેલા Firebase નિયમો લાગુ થયા પછી ફરી સિંક કરો. તમારી માહિતી આ ઉપકરણમાં છે.';
      } else if (error.status === 401) {
        status.state = 'sign-in-required'; status.message = 'લૉગિન ફરી કરો પછી વ્યક્તિગત માહિતી સિંક થશે.';
      } else {
        status.state = isOnline() ? 'error' : 'offline';
        status.message = 'હમણાં વ્યક્તિગત સિંક પૂરું થયું નથી. સ્થાનિક માહિતી જળવાઈ છે; ફરી પ્રયાસ કરો.';
      }
      await persist().catch(() => {});
      emit([...changed], 'cloud');
    } finally {
      if (active(context)) { if (status.state === 'syncing') status.state = 'local'; emit([], 'status'); }
    }
    return getStatus();
  }

  async function sync() {
    clearTimeout(syncTimer);
    if (syncPromise) return syncPromise;
    const currentEpoch = epoch;
    const promise = runSync();
    syncPromise = promise;
    try { return await promise; }
    finally { if (syncPromise === promise) syncPromise = null; if (currentEpoch !== epoch && uid) scheduleSync(); }
  }

  async function resolveConflict(key, choice) {
    const local = records[key];
    const remote = local?.conflict;
    if (!remote) return;
    const changed = [key];
    if (choice === 'both' && !local.deleted) {
      const duplicate = copyEntry(logicalRecord(key, local), uuid, ' (સાચવેલી બીજી નકલ)');
      records[duplicate.key] = dirtyRecord(duplicate.key, duplicate.value, false, null);
      changed.push(duplicate.key);
    }
    if (choice === 'remote' || choice === 'both') {
      records[key] = { ...copy(remote), key, dirty: false, revision: uuid() };
      delete records[key].conflict;
    } else {
      records[key] = dirtyRecord(key, local.value, local.deleted, { serverUpdateTime: remote.serverUpdateTime || '' });
    }
    await persist();
    emit(changed, 'resolved');
    renderConflicts();
    scheduleSync();
  }

  async function buildBackup() {
    const context = { uid, epoch };
    // Export the in-memory copy even when disk quota/storage has failed.
    await writeQueue.catch(() => {});
    assertActive(context);
    const topics = await host.getTopics?.() || [];
    assertActive(context);
    const editorDrafts = host.getEditorDrafts ? await host.getEditorDrafts() : await host.dbGetMeta('editor-drafts-v1', {});
    const sourceHistory = host.getSourceHistory ? await host.getSourceHistory() : {};
    assertActive(context);
    const bookmarks = await host.getBookmarks?.() || [];
    assertActive(context);
    const data = makePersonalBackup({
      records: Object.entries(records).map(([key, record]) => logicalRecord(key, record)),
      topics: topics.filter((t) => !t.ownerUid || t.ownerUid === uid),
      bookmarks, editorDrafts, sourceHistory,
      conflicts: Object.values(records).filter((r) => r.conflict && !r.conflict.deleted).map((r) => logicalRecord(r.key, r.conflict)),
    });
    if (enc.encode(JSON.stringify(data)).length > MAX_BACKUP_BYTES) throw new Error('આ બેકઅપ ૨૫ MBથી મોટો છે. મોટી નોંધો અલગ સાચવો.');
    return data;
  }

  async function restoreBackup(raw) {
    const context = { uid, epoch };
    const data = validatePersonalBackup(raw);
    const incoming = [...data.records];
    for (const topicId of data.bookmarks) incoming.push({ key: `bookmark:${topicId}`, value: { topicId, value: true }, modifiedAt: data.createdAt || now() });
    for (const topic of data.notes) {
      const id = topic.isLocalDraft && topic.id ? topic.id : `draft-restored-${uuid()}`;
      incoming.push({ key: `draft:${id}`, value: { ...topic, id, ownerUid: uid, isLocalDraft: true, pendingSync: false, title: topic.pendingSync ? `${topic.title} (પુનઃપ્રાપ્ત સુધારો)` : topic.title }, modifiedAt: now() });
    }
    for (const record of data.conflicts) if (!record.deleted) incoming.push(copyEntry(record, uuid, ' (બીજી આવૃત્તિનો બેકઅપ)'));
    const plan = planPersonalRestore(Object.entries(records).map(([key, record]) => logicalRecord(key, record)), incoming);
    for (const record of plan.changes) {
      if (record.key.startsWith('draft:')) record.value.ownerUid = uid;
      records[record.key] = dirtyRecord(record.key, record.value, false, records[record.key], record.modifiedAt);
    }
    await persist();
    assertActive(context);
    if (host.restoreEditorDrafts) await host.restoreEditorDrafts(data.editorDrafts);
    else {
      // Older hosts cannot merge editor state: recover text as new private notes instead.
      const editorValues = Array.isArray(data.editorDrafts) ? data.editorDrafts : Object.values(data.editorDrafts || {});
      for (const editor of editorValues) {
        if (!plainObject(editor) || typeof editor.content !== 'string' || !editor.content.trim()) continue;
        const id = `draft-recovered-${uuid()}`;
        await set(`draft:${id}`, { id, title: editor.title || 'પુનઃપ્રાપ્ત અધૂરી નોંધ', content: editor.content, format: '.md', section: editor.section || 'vishay', isLocalDraft: true, ownerUid: uid, updatedAt: now() });
      }
    }
    assertActive(context);
    if (host.restoreSourceHistory) await host.restoreSourceHistory(data.sourceHistory);
    assertActive(context);
    emit(plan.changes.map((r) => r.key), 'restore');
    await host.onImported?.({ source: 'restore', added: plan.changes.length, copied: plan.copied });
    scheduleSync();
    return { added: plan.changes.length, copied: plan.copied, skipped: plan.skipped };
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function button(label, fn, className = 'pd-button') {
    const node = element('button', className, label);
    node.type = 'button'; node.addEventListener('click', fn); return node;
  }

  function setupUI() {
    if (typeof document === 'undefined') return;
    const toolbar = document.getElementById('personalToolsBar') || document.querySelector('.home-controls');
    if (!toolbar) return;
    const launch = button('બેકઅપ અને સિંક', openBackup, 'pd-launch');
    launch.id = 'personalDataBtn';
    launch.setAttribute('aria-haspopup', 'dialog');
    toolbar.append(launch);
    const dialog = element('dialog', 'pd-dialog');
    dialog.id = 'personalDataDialog';
    dialog.setAttribute('aria-labelledby', 'personalDataTitle');
    const panel = element('div', 'pd-panel');
    const header = element('header', 'pd-header');
    const title = element('h2', '', 'બેકઅપ અને સિંક'); title.id = 'personalDataTitle';
    const close = button('✕', closePanel, 'pd-close'); close.setAttribute('aria-label', 'બેકઅપ અને સિંક બંધ કરો');
    header.append(title, close);
    const body = element('div', 'pd-body');
    const account = element('p', 'pd-account');
    const statusText = element('p', 'pd-status'); statusText.setAttribute('role', 'status'); statusText.setAttribute('aria-live', 'polite');
    const detail = element('p', 'pd-detail');
    const syncButton = button('હવે સિંક કરો', async () => { await sync(); renderConflicts(); });
    const backupSection = element('section', 'pd-section');
    backupSection.append(element('h3', '', 'મારી માહિતીનો બેકઅપ'));
    backupSection.append(element('p', '', 'નોંધો, બુકમાર્ક, વાંચનસ્થાન, હાઇલાઇટ અને કથા તૈયારી એક ફાઇલમાં સાચવો.'));
    const exportButton = button('બેકઅપ ડાઉનલોડ કરો', async () => {
      exportButton.disabled = true;
      try {
        const data = await buildBackup();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = element('a'); a.href = url; a.download = `Katha_Backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
        host.toast?.('બેકઅપની ફાઇલ તૈયાર થઈ.');
      } catch (error) { detail.textContent = error.message || 'બેકઅપ બન્યો નથી. ફરી પ્રયાસ કરો.'; }
      finally { exportButton.disabled = false; }
    });
    backupSection.append(exportButton);
    const restoreSection = element('section', 'pd-section');
    restoreSection.append(element('h3', '', 'બેકઅપમાંથી માહિતી પાછી લાવો'));
    restoreSection.append(element('p', '', 'હાલની નોંધો જળવાશે. અલગ લખાણ મળે તો તેની બીજી નકલ રાખવામાં આવશે.'));
    const fileLabel = element('label', 'pd-file-label', 'કથા બેકઅપ પસંદ કરો');
    const file = element('input', 'pd-file'); file.type = 'file'; file.accept = '.json,application/json'; file.id = 'personalBackupFile'; fileLabel.htmlFor = file.id;
    const preview = element('div', 'pd-preview'); preview.hidden = true;
    let selectedBackup = null;
    const restoreButton = button('આ માહિતી પાછી ઉમેરો', async () => {
      if (!selectedBackup) return;
      restoreButton.disabled = true;
      try {
        const result = await restoreBackup(selectedBackup);
        selectedBackup = null; file.value = ''; preview.replaceChildren(); preview.hidden = true;
        host.toast?.(`${result.added} નોંધો/સંદર્ભો ઉમેરાયા; હાલની માહિતી જળવાઈ છે.`);
        detail.textContent = result.copied ? `${result.copied} અલગ આવૃત્તિઓ બીજી નકલ તરીકે સાચવી.` : 'બેકઅપની માહિતી ઉમેરાઈ.';
        renderStatus(); renderConflicts();
      } catch (error) { detail.textContent = error.message || 'બેકઅપ પાછો લાવી શકાયો નથી.'; }
      finally { restoreButton.disabled = false; }
    });
    file.addEventListener('change', async () => {
      selectedBackup = null; preview.replaceChildren(); preview.hidden = true;
      const chosen = file.files?.[0]; if (!chosen) return;
      try {
        if (chosen.size > MAX_BACKUP_BYTES) throw new Error('૨૫ MBથી નાનો બેકઅપ પસંદ કરો.');
        selectedBackup = validatePersonalBackup(await chosen.text());
        const counts = { 'વ્યક્તિગત નોંધો': selectedBackup.records.filter((r) => r.key.startsWith('draft:') && !r.deleted).length + selectedBackup.notes.length, 'કથા તૈયારીઓ': selectedBackup.records.filter((r) => r.key.startsWith('plan:') && !r.deleted).length, 'હાઇલાઇટ': selectedBackup.records.filter((r) => r.key.startsWith('annotation:') && !r.deleted).length, 'બુકમાર્ક': new Set([...selectedBackup.bookmarks, ...selectedBackup.records.filter((r) => r.key.startsWith('bookmark:') && !r.deleted && r.value.value).map((r) => r.value.topicId)]).size };
        preview.append(element('h4', '', 'ઉમેરતાં પહેલાં તપાસો'));
        const list = element('ul');
        for (const [label, count] of Object.entries(counts)) list.append(element('li', '', `${label}: ${count.toLocaleString('gu-IN')}`));
        preview.append(list);
        const titles = [...selectedBackup.records.filter((r) => !r.deleted).map((r) => r.value?.title), ...selectedBackup.notes.map((t) => t.title)].filter(Boolean).slice(0, 5);
        if (titles.length) preview.append(element('p', 'pd-detail', titles.join(' · ')));
        preview.append(restoreButton); preview.hidden = false;
      } catch (error) { detail.textContent = error.message || 'બેકઅપ વાંચી શકાયો નથી.'; file.value = ''; }
    });
    restoreSection.append(fileLabel, file, preview);
    const conflicts = element('section', 'pd-section pd-conflicts'); conflicts.hidden = true;
    body.append(account, statusText, detail, syncButton, conflicts, backupSection, restoreSection);
    panel.append(header, body); dialog.append(panel); document.body.append(dialog);
    ui = { launch, dialog, account, statusText, detail, syncButton, conflicts };
    renderStatus();
  }

  function renderStatus() {
    if (!ui) return;
    const current = getStatus();
    ui.launch.textContent = `બેકઅપ અને સિંક${current.pending || current.conflicts ? ' •' : ''}`;
    ui.account.textContent = host.getAuth?.()?.email || (uid ? 'તમારું વ્યક્તિગત ખાતું' : 'આ ઉપકરણની વ્યક્તિગત માહિતી');
    let label;
    if (current.storageError) label = current.storageError;
    else if (current.state === 'syncing') label = 'વ્યક્તિગત માહિતી સિંક થઈ રહી છે…';
    else if (current.conflicts) label = `${current.conflicts.toLocaleString('gu-IN')} નોંધોમાં બે અલગ આવૃત્તિઓ છે. નીચે પસંદ કરો.`;
    else if (!uid) label = 'આ ઉપકરણમાં સાચવેલું';
    else if (current.pending) label = `આ ઉપકરણમાં સાચવેલું · ${current.pending.toLocaleString('gu-IN')} ફેરફાર સિંક કરવાના બાકી`;
    else if (lastSync && current.state === 'local') label = 'વ્યક્તિગત માહિતી સિંક થઈ ગઈ છે';
    else label = 'આ ઉપકરણમાં સાચવેલું';
    if (current.state === 'offline') label += ' · ઑફલાઇન';
    ui.statusText.textContent = label;
    ui.detail.textContent = current.message || (lastSync ? `છેલ્લે તપાસ્યું: ${new Date(lastSync).toLocaleString('gu-IN')}` : '');
    ui.syncButton.disabled = current.state === 'syncing' || !uid;
    if (ui.dialog.open) renderConflicts();
  }

  function renderConflicts() {
    if (!ui) return;
    const conflicts = Object.entries(records).filter(([, r]) => r.conflict);
    ui.conflicts.replaceChildren(); ui.conflicts.hidden = conflicts.length === 0;
    if (!conflicts.length) return;
    ui.conflicts.append(element('h3', '', 'બંને જગ્યાના ફેરફાર તપાસો'));
    for (const [key, local] of conflicts) {
      const item = element('details', 'pd-conflict');
      item.append(element('summary', '', local.value?.title || local.value?.sourceTitle || local.conflict.value?.title || 'બદલાયેલી નોંધ'));
      const columns = element('div', 'pd-versions');
      for (const [label, record] of [['આ ઉપકરણમાં', local], ['બીજા ઉપકરણમાં', local.conflict]]) {
        const col = element('div'); col.append(element('h4', '', label), element('pre', 'pd-version-text', displayValue(record))); columns.append(col);
      }
      const actions = element('div', 'pd-actions');
      for (const [label, choice] of [['આ ઉપકરણની રાખો', 'local'], ['બીજી આવૃત્તિ રાખો', 'remote'], ['બંને રાખો', 'both']]) {
        const action = button(label, async () => { action.disabled = true; try { await resolveConflict(key, choice); } catch { host.toast?.('પસંદગી સાચવી શકાઈ નથી. ફરી પ્રયાસ કરો.'); action.disabled = false; } });
        if (choice === 'both' && local.deleted) action.disabled = true;
        actions.append(action);
      }
      item.append(columns, actions); ui.conflicts.append(item);
    }
  }

  function openBackup() {
    if (!ui) return;
    renderStatus(); renderConflicts();
    if (!ui.dialog.open) ui.dialog.showModal();
  }

  function closePanel() {
    if (!ui?.dialog.open) return false;
    ui.dialog.close(); ui.launch.focus(); return true;
  }

  await setAccount();
  setupUI();
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => sync().catch(() => {}));
    window.addEventListener('pagehide', () => { clearTimeout(syncTimer); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && uid && (!lastSync || Date.now() - Date.parse(lastSync) > 60000)) sync().catch(() => {});
    });
  }
  return { get, entries, set, remove, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }, flush: () => writeQueue, sync, setAccount, getUserId: () => uid, openBackup, hasOpenPanel: () => !!ui?.dialog.open, closePanel, getStatus, buildBackup, restoreBackup, resolveConflict };
}
