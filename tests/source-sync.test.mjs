import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEditedTopic, compareSourceRevision, createSourceSync, SourceConflictError, topicFromFirestore } from '../source-sync.js';

const baseline = { id: 'chapter-137', title: 'પ્રકરણ ૧૩૭', content: 'મૂળ કથા', section: 'shastra', folderPath: 'ભક્તચિંતામણિ', format: '.md', updatedAt: 'source-hash', remoteUpdateTime: '2026-12-11T10:00:00.000Z', isLocalDraft: false };
const clone = (value) => structuredClone(value);

// Source-sync only needs elements for its status/dialog shell in these transport tests.
function installDOM(t) {
  const old = globalThis.document;
  const node = () => ({ children: [], open: false, classList: { toggle() {} }, setAttribute() {}, addEventListener() {}, append(...children) { this.children.push(...children); }, replaceChildren(...children) { this.children = children; }, showModal() { this.open = true; }, close() { this.open = false; } });
  const toolbar = node(); const reader = node();
  globalThis.document = { createElement: node, body: node(), getElementById: () => toolbar, querySelector: () => reader };
  t.after(() => { if (old === undefined) delete globalThis.document; else globalThis.document = old; });
}

function hostFor(initial = []) {
  const topics = new Map(initial.map((topic) => [topic.id, clone(topic)]));
  const meta = new Map();
  const host = {
    state: { activeTopicId: null }, projectId: 'source-tests-only',
    getUserId: () => 'test-user', getIdToken: async () => 'test-token',
    getTopics: async () => [...topics.values()].map(clone),
    putTopics: async (values) => { values.forEach((value) => topics.set(value.id, clone(value))); },
    deleteTopic: async (id) => { topics.delete(id); },
    dbGetMeta: async (key, fallback) => clone(meta.has(key) ? meta.get(key) : fallback),
    dbSetMeta: async (key, value) => { meta.set(key, clone(value)); },
    getPersonal: () => ({ set: async () => {} }), onChanged: async () => {}, openTopic() {}, toast() {},
  };
  return { host, topics, meta };
}

function firestoreDocument(topic) {
  if (!topic) return null;
  const fields = {};
  for (const key of ['title', 'content', 'section', 'folderPath', 'format', 'updatedAt', 'sourceHash', 'editOrigin']) {
    if (topic[key] !== undefined) fields[key] = { stringValue: topic[key] };
  }
  return { name: `projects/source-tests-only/databases/(default)/documents/kathas/${topic.id}`, fields, updateTime: topic.remoteUpdateTime };
}

function mockSourceNetwork(t, initial = baseline) {
  let remote = initial ? clone(initial) : null;
  let patchFailure = null;
  let beforePatch = null;
  let sequence = 0;
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    assert.match(parsed.pathname, /projects\/source-tests-only\//);
    const method = options.method || 'GET'; calls.push({ url: parsed, method, body: options.body });
    if (method === 'GET') return remote ? new Response(JSON.stringify(firestoreDocument(remote))) : new Response('{}', { status: 404 });
    assert.equal(method, 'PATCH');
    if (beforePatch) await beforePatch();
    if (patchFailure) return new Response(JSON.stringify({ error: { status: patchFailure.code } }), { status: patchFailure.status });
    if (!remote || parsed.searchParams.get('currentDocument.updateTime') !== remote.remoteUpdateTime) return new Response(JSON.stringify({ error: { status: 'FAILED_PRECONDITION' } }), { status: 412 });
    const payload = JSON.parse(options.body).fields;
    for (const [key, field] of Object.entries(payload)) remote[key] = field.stringValue;
    remote.remoteUpdateTime = new Date(Date.parse(baseline.remoteUpdateTime) + ++sequence * 1000).toISOString();
    return new Response(JSON.stringify(firestoreDocument(remote)));
  };
  t.after(() => { globalThis.fetch = original; });
  return { calls, getRemote: () => clone(remote), setRemote: (value) => { remote = value ? clone(value) : null; }, failPatch: (status, code) => { patchFailure = { status, code }; }, beforePatch: (fn) => { beforePatch = fn; } };
}

test('source conversion retains the real server revision and preserves Gujarati source text', () => {
  const topic = topicFromFirestore(firestoreDocument({ ...baseline, sourceHash: 'hash1', editOrigin: 'file' }));
  assert.equal(topic.remoteUpdateTime, baseline.remoteUpdateTime);
  assert.equal(topic.content, 'મૂળ કથા');
  assert.equal(topic.folderPath, 'ભક્તચિંતામણિ');
  assert.equal(topic.sourceHash, 'hash1');
});

test('queued edits preserve the original base until its write is acknowledged', () => {
  const first = buildEditedTopic(baseline, 'પ્રકરણ ૧૩૭', 'પહેલો સુધારો', 100);
  const second = buildEditedTopic(first, 'નવું શીર્ષક', 'બીજો સુધારો', 200);
  assert.equal(first.baseContent, baseline.content);
  assert.equal(second.baseContent, baseline.content);
  assert.equal(second.baseTitle, baseline.title);
  assert.equal(second.baseUpdatedAt, baseline.updatedAt);
  assert.equal(second.remoteUpdateTime, baseline.remoteUpdateTime);
  assert.equal(second.pendingSync, true);
  assert.equal(buildEditedTopic({ ...baseline, isLocalDraft: true }, 'નોંધ', 'લખાણ').pendingSync, false);
});

test('source comparison is idempotent, revision-aware and explicit about deletions', () => {
  const edit = buildEditedTopic(baseline, baseline.title, 'સુધારો', 100);
  assert.equal(compareSourceRevision(edit, baseline), 'safe');
  assert.equal(compareSourceRevision(edit, { ...baseline, remoteUpdateTime: '2026-12-11T11:00:00Z' }), 'conflict');
  assert.equal(compareSourceRevision(edit, { ...edit, remoteUpdateTime: '2026-12-11T11:00:00Z' }), 'same');
  assert.equal(compareSourceRevision(edit, null), 'deleted');
});

test('legacy cached edits compare the actual baseline as well as the custom updatedAt stamp', () => {
  const legacy = buildEditedTopic({ ...baseline, remoteUpdateTime: '' }, baseline.title, 'સ્થાનિક સુધારો', 100);
  assert.equal(compareSourceRevision(legacy, baseline), 'safe');
  assert.equal(compareSourceRevision(legacy, { ...baseline, content: 'સર્વરમાં અન્ય ફેરફાર', remoteUpdateTime: '2026-12-11T11:00:00Z' }), 'conflict');
  assert.equal(compareSourceRevision(legacy, { ...baseline, title: 'સર્વરનું નવું શીર્ષક' }), 'conflict');
  assert.equal(compareSourceRevision({ ...legacy, baseUpdatedAt: undefined }, baseline), 'conflict');
});

test('same text already on the server succeeds without another write', async (t) => {
  installDOM(t);
  const edit = buildEditedTopic(baseline, baseline.title, 'એક જ સુધારો', 100);
  const network = mockSourceNetwork(t, { ...edit, remoteUpdateTime: '2026-12-11T11:00:00Z' });
  const setup = hostFor([edit]);
  const service = await createSourceSync(setup.host);
  const saved = await service.patch(edit, 'test-token');
  assert.equal(saved.pendingSync, false);
  assert.equal(network.calls.filter((call) => call.method === 'PATCH').length, 0);
});

test('a safe source write first saves history and then uses a server precondition', async (t) => {
  installDOM(t); const network = mockSourceNetwork(t);
  const setup = hostFor(); const service = await createSourceSync(setup.host);
  const edit = buildEditedTopic(baseline, baseline.title, 'નવું લખાણ', 100);
  network.beforePatch(async () => {
    const history = await service.getHistory();
    assert.equal(history.topics[baseline.id][0].content, baseline.content);
  });
  const saved = await service.patch(edit, 'test-token');
  const call = network.calls.find((request) => request.method === 'PATCH');
  assert.equal(call.url.searchParams.get('currentDocument.updateTime'), baseline.remoteUpdateTime);
  assert.deepEqual(call.url.searchParams.getAll('updateMask.fieldPaths').sort(), ['content', 'editOrigin', 'title', 'updatedAt']);
  assert.equal(saved.content, 'નવું લખાણ');
  assert.equal(saved.pendingSync, false);
});

test('a missing source becomes a preserved deletion conflict without being recreated', async (t) => {
  installDOM(t); const network = mockSourceNetwork(t, null);
  const edit = buildEditedTopic(baseline, baseline.title, 'સાચવવાનો સુધારો', 100);
  const setup = hostFor([edit]); const service = await createSourceSync(setup.host);
  const summary = await service.pushPending('test-token');
  assert.equal(summary.conflicts, 1);
  const saved = setup.topics.get(edit.id);
  assert.equal(saved.content, edit.content);
  assert.equal(saved.pendingSync, true);
  assert.equal(saved.conflict.deleted, true);
  assert.equal(network.calls.filter((call) => call.method === 'PATCH').length, 0);
});

test('canonical FAILED_PRECONDITION responses also surface as conflicts', async (t) => {
  installDOM(t); const network = mockSourceNetwork(t);
  network.failPatch(400, 'FAILED_PRECONDITION');
  const setup = hostFor(); const service = await createSourceSync(setup.host);
  const edit = buildEditedTopic(baseline, baseline.title, 'સુધારો', 100);
  await assert.rejects(service.patch(edit, 'test-token'), SourceConflictError);
});

test('a newer edit made during upload keeps its text and rebases only the acknowledged revision', async (t) => {
  installDOM(t); const network = mockSourceNetwork(t);
  const first = buildEditedTopic(baseline, baseline.title, 'પહેલો સુધારો', 100);
  const setup = hostFor([first]); const service = await createSourceSync(setup.host);
  let inserted = false;
  network.beforePatch(async () => {
    if (inserted) return;
    inserted = true;
    setup.topics.set(first.id, buildEditedTopic(first, first.title, 'આ દરમિયાન બીજો સુધારો', 200));
  });
  await service.pushPending('test-token');
  const pending = setup.topics.get(first.id);
  assert.equal(pending.content, 'આ દરમિયાન બીજો સુધારો');
  assert.equal(pending.pendingSync, true);
  assert.equal(pending.baseContent, 'પહેલો સુધારો');
  assert.equal(pending.remoteUpdateTime, network.getRemote().remoteUpdateTime);
  await service.pushPending('test-token');
  assert.equal(setup.topics.get(first.id).pendingSync, false);
  assert.equal(network.getRemote().content, 'આ દરમિયાન બીજો સુધારો');
});

test('an old request failure cannot replace a newer queued local edit', async (t) => {
  installDOM(t);
  const old = buildEditedTopic(baseline, baseline.title, 'પહેલો સુધારો', 100);
  const current = buildEditedTopic(old, baseline.title, 'તાજેતરનો સુધારો', 200);
  const setup = hostFor([current]); const service = await createSourceSync(setup.host);
  await service.preserveFailure(old, new SourceConflictError({ ...baseline, content: 'બીજા ઉપકરણમાં' }));
  assert.equal(setup.topics.get(old.id).content, current.content);
  assert.equal(setup.topics.get(old.id).updatedAt, current.updatedAt);
});
