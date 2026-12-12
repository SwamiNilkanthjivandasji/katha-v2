import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPersonalData, makePersonalBackup, validatePersonalBackup,
  planPersonalRestore, choosePersonalMerge, personalDocumentId, userIdFromAuth,
} from '../personal-data.js';

const time = '2026-12-11T10:00:00.000Z';
const draft = (id, content = 'મારી કથા નોંધ') => ({ id, title: 'સત્સંગનો મહિમા', content, section: 'vishay', format: '.md', isLocalDraft: true, updatedAt: time });
const entry = (key, value, extra = {}) => ({ key, value, modifiedAt: time, deleted: false, ...extra });

function hostFor(userId = 'user-one') {
  const db = new Map();
  let auth = userId ? { uid: userId, email: `${userId}@example.test` } : null;
  const events = [];
  const host = {
    dbGetMeta: async (key, fallback) => structuredClone(db.has(key) ? db.get(key) : fallback),
    dbSetMeta: async (key, value) => { db.set(key, structuredClone(value)); },
    getAuth: () => auth, getIdToken: async () => 'test-id-token', projectId: 'personal-tests-only',
    getTopics: async () => [], getBookmarks: () => [],
    getEditorDrafts: async () => ({}), getSourceHistory: async () => ({}),
    onImported: async (result) => { events.push(result); },
  };
  return { host, db, events, setAuth: (value) => { auth = value; } };
}

function firebaseMock() {
  const documents = new Map();
  const calls = [];
  let sequence = 0;
  let patchGate = null;
  let listGate = null;
  let forbidden = false;
  const response = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  async function fetcher(input, options = {}) {
    const url = new URL(input);
    assert.equal(url.hostname, 'firestore.googleapis.com');
    assert.match(url.pathname, /projects\/personal-tests-only\//);
    calls.push({ url: url.href, method: options.method || 'GET', body: options.body });
    if (forbidden) return response({ error: { status: 'PERMISSION_DENIED' } }, 403);
    const isCollection = url.pathname.endsWith('/studyData');
    if (isCollection) {
      if (listGate) { const gate = listGate; listGate = null; await gate; }
      return response({ documents: [...documents.entries()].filter(([path]) => path.startsWith(`${url.pathname}/`)).map(([, doc]) => structuredClone(doc)) });
    }
    if (options.method === 'PATCH') {
      if (patchGate) { const gate = patchGate; patchGate = null; await gate; }
      const old = documents.get(url.pathname);
      if (url.searchParams.get('currentDocument.exists') === 'false' && old) return response({ error: { status: 'ALREADY_EXISTS' } }, 409);
      const expected = url.searchParams.get('currentDocument.updateTime');
      if (expected && old?.updateTime !== expected) return response({ error: { status: 'FAILED_PRECONDITION' } }, 412);
      const doc = { name: url.pathname.slice(4), fields: JSON.parse(options.body).fields, updateTime: new Date(Date.parse(time) + ++sequence * 1000).toISOString() };
      documents.set(url.pathname, doc);
      return response(doc);
    }
    return documents.has(url.pathname) ? response(documents.get(url.pathname)) : response({ error: { status: 'NOT_FOUND' } }, 404);
  }
  return {
    documents, calls, fetcher,
    gateNextPatch: (promise) => { patchGate = promise; },
    gateNextList: (promise) => { listGate = promise; },
    setForbidden: (value) => { forbidden = value; },
  };
}

test('backup only contains study data and strips credential fields', () => {
  const payload = makePersonalBackup({
    records: [entry('draft:one', { ...draft('one'), password: 'must-not-export', idToken: 'secret' })],
    topics: [{ ...draft('shared-edit'), isLocalDraft: false, pendingSync: true, refreshToken: 'secret' }],
    editorDrafts: { new: { title: 'અધૂરી', content: 'લખાતી નોંધ', credentials: { token: 'secret' } } },
    sourceHistory: { version: 1, topics: { source: [{ id: 'old', title: 'જૂની', content: 'જૂનું લખાણ', createdAt: time }] } },
    bookmarks: ['source', 'source'],
  });
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /must-not-export|secret|refreshToken|idToken|password|credentials/);
  assert.equal(payload.notes.length, 1);
  assert.deepEqual(payload.bookmarks, ['source']);
  assert.equal(validatePersonalBackup(serialized).records[0].value.content, 'મારી કથા નોંધ');
});

test('backup validation rejects prototype keys, credentials, malformed values, unknown schema and duplicates', () => {
  const base = makePersonalBackup({ records: [entry('draft:one', draft('one'))] });
  assert.throws(() => validatePersonalBackup({ ...base, version: 999 }));
  assert.throws(() => validatePersonalBackup({ ...base, records: [...base.records, base.records[0]] }));
  assert.throws(() => validatePersonalBackup({ ...base, idToken: 'secret' }));
  assert.throws(() => validatePersonalBackup(JSON.stringify(base).replace('"content":"મારી કથા નોંધ"', '"__proto__":{"polluted":true},"content":"મારી કથા નોંધ"')));
  assert.throws(() => validatePersonalBackup({ ...base, notes: [{ title: 'x', content: 'y', id: {} }] }));
  assert.throws(() => validatePersonalBackup({ ...base, records: [entry('unknown:one', {})] }));
  assert.equal({}.polluted, undefined);
});

test('plan snapshots and annotation anchors round-trip and malformed shapes are rejected', () => {
  const anchor = { quote: 'ભક્તિ', start: 4, end: 9, prefix: 'એક ', suffix: 'ની વાત', textFingerprint: 'text-one' };
  const plan = { id: 'p1', title: 'આજની કથા', notes: 'મારો સાર', items: [{ id: 'i1', kind: 'chapter', topicId: 'source', sourceTitle: 'પ્રકરણ ૧૩૭', sourcePath: 'ભક્તચિંતામણિ', heading: '', note: '', quote: '', markdown: '## મૂળ શીર્ષક\n\nમૂળ લખાણ', anchor, addedAt: time }], updatedAt: time };
  const annotation = { id: 'a1', topicId: 'source', ...anchor, note: 'આ વાત કથામાં લેવી', tag: 'પ્રસંગ', color: 'yellow', sourceTitle: 'પ્રકરણ ૧૩૭', sourcePath: 'ભક્તચિંતામણિ', updatedAt: time };
  const backup = makePersonalBackup({ records: [entry('plan:p1', plan), entry('annotation:a1', annotation)] });
  const restored = validatePersonalBackup(JSON.stringify(backup));
  assert.deepEqual(restored.records[0].value.items[0], plan.items[0]);
  assert.deepEqual(restored.records[1].value, annotation);
  assert.throws(() => validatePersonalBackup({ ...backup, records: [entry('plan:p1', { ...plan, items: ['bad item'] })] }));
  assert.throws(() => validatePersonalBackup({ ...backup, records: [entry('annotation:a1', { ...annotation, start: -1 })] }));
  assert.throws(() => validatePersonalBackup({ ...backup, records: [entry('annotation:a1', { ...annotation, color: 'red' })] }));
  assert.throws(() => validatePersonalBackup({ ...backup, createdAt: 'invalid date' }));
});

test('restore merges new work, retains local text, copies differing text and does not replay deletions', () => {
  const existing = [entry('draft:one', draft('one', 'હાલનું લખાણ')), entry('bookmark:keep', { topicId: 'keep', value: true })];
  const imported = [entry('draft:one', draft('one', 'જૂના બેકઅપનું લખાણ')), entry('draft:new', draft('new')), entry('bookmark:keep', { topicId: 'keep', value: false }), entry('draft:remove', null, { deleted: true })];
  const result = planPersonalRestore(existing, imported, () => 'copy-id');
  assert.equal(result.copied, 1);
  assert.equal(result.changes.length, 2);
  assert.equal(result.changes[0].key, 'draft:draft-copy-id');
  assert.equal(result.changes[0].value.content, 'જૂના બેકઅપનું લખાણ');
  assert.equal(existing[0].value.content, 'હાલનું લખાણ');
  assert.equal(result.skipped, 2);
});

test('merge decisions protect rich concurrent edits and handle bookmark tombstones', () => {
  const local = entry('draft:one', draft('one', 'સ્થાનિક ફેરફાર'), { dirty: true, serverUpdateTime: 'revision-old' });
  const remote = entry('draft:one', draft('one', 'બીજા ઉપકરણનો ફેરફાર'), { serverUpdateTime: 'revision-new' });
  assert.equal(choosePersonalMerge(local, remote), 'conflict');
  assert.equal(choosePersonalMerge(local, { ...remote, serverUpdateTime: 'revision-old' }), 'local');
  assert.equal(choosePersonalMerge({ ...local, dirty: false }, remote), 'remote');
  const bookmark = entry('bookmark:a', { topicId: 'a', value: true }, { dirty: true, modifiedAt: '2026-12-11T10:00:00Z' });
  assert.equal(choosePersonalMerge(bookmark, entry('bookmark:a', null, { deleted: true, modifiedAt: '2026-12-11T11:00:00Z' })), 'remote');
});

test('document IDs safely encode Gujarati and slashes; legacy UID comes from token subject', () => {
  const id = personalDocumentId('reading:શાસ્ત્ર/પ્રકરણ ૧૩૭');
  assert.match(id, /^[A-Za-z0-9_-]+$/);
  assert.equal(id, personalDocumentId('reading:શાસ્ત્ર/પ્રકરણ ૧૩૭'));
  const payload = Buffer.from(JSON.stringify({ sub: 'legacy-user' })).toString('base64url');
  assert.equal(userIdFromAuth({ idToken: `head.${payload}.signature` }), 'legacy-user');
  assert.equal(userIdFromAuth({ idToken: 'malformed' }), null);
});

test('local persistence and one-time migration do not copy another account’s data', async () => {
  const setup = hostFor('first-user');
  setup.host.getTopics = async () => [draft('legacy')];
  setup.host.getBookmarks = () => ['chapter-one'];
  const store = await createPersonalData(setup.host);
  assert.equal(store.get('draft:legacy').ownerUid, 'first-user');
  assert.equal(store.get('bookmark:chapter-one').value, true);
  await store.set('preference:searchScope', 'all');
  setup.setAuth({ uid: 'second-user' });
  await store.setAccount();
  assert.equal(store.get('draft:legacy'), null);
  assert.equal(store.get('bookmark:chapter-one'), null);
  assert.equal(store.get('preference:searchScope'), null);
  setup.setAuth({ uid: 'first-user' });
  await store.setAccount();
  assert.equal(store.get('preference:searchScope'), 'all');
});

test('backup restore keeps source edits private and invokes scoped recovery callbacks', async () => {
  const setup = hostFor();
  const recovered = {};
  setup.host.restoreEditorDrafts = async (value) => { recovered.editor = value; };
  setup.host.restoreSourceHistory = async (value) => { recovered.history = value; };
  const store = await createPersonalData(setup.host);
  const payload = makePersonalBackup({
    topics: [{ ...draft('remote-original', 'પુનઃપ્રાપ્ત સુધારો'), isLocalDraft: false, pendingSync: true }],
    editorDrafts: { new: { title: 'અધૂરી નોંધ', content: 'અધૂરું લખાણ' } },
    sourceHistory: { version: 1, topics: {} },
  });
  const result = await store.restoreBackup(payload);
  assert.equal(result.added, 1);
  const [key, restored] = store.entries('draft:')[0];
  assert.notEqual(key, 'draft:remote-original');
  assert.equal(restored.isLocalDraft, true);
  assert.equal(restored.pendingSync, undefined);
  assert.equal(restored.ownerUid, 'user-one');
  assert.equal(recovered.editor.new.content, 'અધૂરું લખાણ');
  assert.equal(recovered.history.version, 1);
  assert.equal(setup.events.length, 1);
});

test('exporting and restoring an unchanged same-user backup does not duplicate materialized private work', async () => {
  const setup = hostFor();
  const cachedDraft = {
    ...draft('private-one'), ownerUid: 'user-one', folderPath: '', pendingSync: false,
    baseTitle: 'મારી જૂની નોંધ', baseContent: 'પહેલું લખાણ', baseUpdatedAt: 'old-version', conflict: null,
  };
  setup.host.getTopics = async () => [structuredClone(cachedDraft)];
  setup.host.getBookmarks = () => ['source-one'];
  setup.host.restoreEditorDrafts = async () => {};
  setup.host.restoreSourceHistory = async () => {};
  const store = await createPersonalData(setup.host);
  await store.set('plan:plan-one', {
    id: 'plan-one', title: 'આજની કથા', introduction: 'પ્રારંભ', notes: 'મારી સમજણ', conclusion: 'સાર',
    items: [{ id: 'item-one', kind: 'note', sourceTitle: '', sourcePath: '', heading: '', note: 'મુખ્ય મુદ્દો', quote: '', markdown: '', addedAt: time }],
    updatedAt: time,
  });
  const before = store.entries();
  const backup = await store.buildBackup();
  assert.equal(backup.records.filter((r) => r.key.startsWith('draft:')).length, 1);
  assert.equal(backup.notes.length, 0, 'materialized private drafts are not exported a second time');
  assert.equal(backup.records.find((r) => r.key.startsWith('draft:')).value.pendingSync, undefined);
  const first = await store.restoreBackup(JSON.stringify(backup));
  assert.equal(first.added, 0);
  assert.equal(first.copied, 0);
  assert.deepEqual(store.entries(), before);
  const second = await store.restoreBackup(backup);
  assert.equal(second.added, 0);
  assert.equal(second.copied, 0);
  assert.deepEqual(store.entries(), before);
  assert.equal(store.entries('draft:').length, 1);
  assert.equal(store.entries('plan:').length, 1);
  assert.equal(store.entries('bookmark:').length, 1);
});

test('two devices detect concurrent note edits and keep both when requested', async (t) => {
  const network = firebaseMock();
  const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const first = await createPersonalData(hostFor().host);
  const second = await createPersonalData(hostFor().host);
  await first.set('draft:one', draft('one', 'પહેલી આવૃત્તિ'));
  await first.sync(); await second.sync();
  assert.equal(second.get('draft:one').content, 'પહેલી આવૃત્તિ');
  await first.set('draft:one', draft('one', 'મોબાઇલનો ફેરફાર'));
  await second.set('draft:one', draft('one', 'કમ્પ્યુટરનો ફેરફાર'));
  await first.sync(); await second.sync();
  assert.equal(second.getStatus().conflicts, 1);
  assert.equal(second.get('draft:one').content, 'કમ્પ્યુટરનો ફેરફાર');
  await second.resolveConflict('draft:one', 'both');
  await second.sync();
  assert.equal(second.getStatus().conflicts, 0);
  assert.equal(second.getStatus().pending, 0);
  assert.deepEqual(new Set(second.entries('draft:').map(([, value]) => value.content)), new Set(['મોબાઇલનો ફેરફાર', 'કમ્પ્યુટરનો ફેરફાર']));
  assert.ok(network.calls.filter((c) => c.method === 'PATCH').every((c) => c.url.includes('currentDocument.')));
});

test('a local change made while its previous version uploads stays pending until uploaded', async (t) => {
  const network = firebaseMock(); const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const store = await createPersonalData(hostFor().host);
  await store.set('draft:one', draft('one', 'પહેલું લખાણ')); await store.sync();
  await store.set('draft:one', draft('one', 'અપલોડ થતું લખાણ'));
  let release;
  network.gateNextPatch(new Promise((resolve) => { release = resolve; }));
  const syncing = store.sync();
  while (!network.calls.some((c) => c.method === 'PATCH' && c.body?.includes('અપલોડ થતું લખાણ'))) await new Promise((resolve) => setTimeout(resolve, 0));
  await store.set('draft:one', draft('one', 'આ દરમિયાન નવું લખાણ'));
  release(); await syncing;
  assert.equal(store.getStatus().pending, 1);
  assert.equal(store.get('draft:one').content, 'આ દરમિયાન નવું લખાણ');
  await store.sync();
  assert.equal(store.getStatus().pending, 0);
  assert.equal(store.getStatus().conflicts, 0);
});

test('cloud tombstones propagate without resurrecting bookmarks', async (t) => {
  const network = firebaseMock(); const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const first = await createPersonalData(hostFor().host);
  const second = await createPersonalData(hostFor().host);
  await first.set('bookmark:chapter-one', { topicId: 'chapter-one', value: true });
  await first.sync(); await second.sync();
  await first.remove('bookmark:chapter-one'); await first.sync(); await second.sync();
  assert.equal(second.get('bookmark:chapter-one'), null);
  assert.equal(second.getStatus().pending, 0);
  await second.sync();
  assert.equal(second.get('bookmark:chapter-one'), null);
});

test('recovered reading checkpoints keep their original time and never replace newer cloud progress', async (t) => {
  const network = firebaseMock(); const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const newerTime = '2026-12-11T12:00:00.000Z';
  const olderTime = '2026-12-11T09:00:00.000Z';
  const newer = { topicId: 'chapter-one', title: 'પ્રકરણ ૧૩૭', progress: 0.8, updatedAt: newerTime };
  const older = { topicId: 'chapter-one', title: 'પ્રકરણ ૧૩૭', progress: 0.2, updatedAt: olderTime };
  const first = await createPersonalData(hostFor().host);
  await first.set('reading:chapter-one', newer, { modifiedAt: newerTime });
  await first.sync();
  const recovered = await createPersonalData(hostFor().host);
  await recovered.set('reading:chapter-one', older, { modifiedAt: olderTime });
  const checkpointBackup = await recovered.buildBackup();
  assert.equal(checkpointBackup.records.find((r) => r.key === 'reading:chapter-one').modifiedAt, olderTime);
  await recovered.sync();
  assert.deepEqual(recovered.get('reading:chapter-one'), newer);
  assert.equal(recovered.getStatus().pending, 0);
  await recovered.set('reading:chapter-one', older, { modifiedAt: olderTime });
  await recovered.set('reading:chapter-one', { ...older, updatedAt: newerTime }, { modifiedAt: newerTime });
  assert.deepEqual(recovered.get('reading:chapter-one'), newer, 'older or equal checkpoint cannot overwrite the known newer reading record');
  assert.equal(recovered.getStatus().pending, 0);
  await assert.rejects(recovered.set('reading:chapter-one', older, { modifiedAt: 'not-a-date' }));
  await assert.rejects(recovered.set('draft:one', draft('one'), { modifiedAt: olderTime }));
});

test('permission failures leave pending notes intact and never report cloud success', async (t) => {
  const network = firebaseMock(); network.setForbidden(true);
  const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const store = await createPersonalData(hostFor().host);
  await store.set('draft:one', draft('one'));
  await store.sync();
  assert.equal(store.getStatus().state, 'setup-required');
  assert.equal(store.getStatus().pending, 1);
  assert.equal(store.getStatus().lastSync, '');
  assert.equal(store.get('draft:one').content, 'મારી કથા નોંધ');
});

test('a storage write failure still permits exporting the unsaved in-memory note', async () => {
  const setup = hostFor();
  const store = await createPersonalData(setup.host);
  setup.host.dbSetMeta = async () => { throw new Error('QuotaExceededError'); };
  await assert.rejects(store.set('draft:one', draft('one', 'બેકઅપથી બચાવવાનું લખાણ')));
  assert.ok(store.getStatus().storageError);
  const backup = await store.buildBackup();
  assert.equal(backup.records.find((r) => r.key === 'draft:one').value.content, 'બેકઅપથી બચાવવાનું લખાણ');
});

test('a stale network response cannot populate the newly selected account', async (t) => {
  const network = firebaseMock(); const originalFetch = globalThis.fetch; globalThis.fetch = network.fetcher; t.after(() => { globalThis.fetch = originalFetch; });
  const setup = hostFor('first-user');
  const store = await createPersonalData(setup.host);
  await store.set('draft:one', draft('one'));
  let release; network.gateNextList(new Promise((resolve) => { release = resolve; }));
  const syncing = store.sync();
  while (network.calls.length === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  setup.setAuth({ uid: 'second-user' }); await store.setAccount();
  release(); await syncing;
  assert.equal(store.getUserId(), 'second-user');
  assert.deepEqual(store.entries(), []);
  assert.equal(network.calls.filter((c) => c.method === 'PATCH').length, 0);
});
