/**
 * Semantic app integration, deliberately without layout claims or live network.
 * Run with happy-dom + fake-indexeddb installed, or set KATHA_QA_NODE_MODULES.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const dependencyResolver = process.env.KATHA_QA_NODE_MODULES
  ? createRequire(join(dirname(process.env.KATHA_QA_NODE_MODULES), 'package.json'))
  : createRequire(import.meta.url);
let dependencies;
let dependencyError;
try {
  const happy = await import(pathToFileURL(dependencyResolver.resolve('happy-dom')).href);
  const fake = await import(pathToFileURL(dependencyResolver.resolve('fake-indexeddb')).href);
  dependencies = { Window: happy.Window, IDBFactory: fake.IDBFactory, IDBKeyRange: fake.IDBKeyRange };
} catch (error) {
  dependencyError = `Semantic DOM dependencies unavailable: ${error.message}`;
}

const fixtures = [
  {
    id: 'qa-source-137', title: 'પ્રકરણ ૧૩૭', section: 'shastra', folderPath: 'ભક્તચિંતામણિ', format: '.md',
    content: '## પ્રથમ પ્રસંગ\n\n' + 'પ્રસ્તાવનાનું સામાન્ય લખાણ. '.repeat(12)
      + '\n\nવૈરાગ્યથી જીવનમાં શાંતિ મળે. ભક્તિ અને મહિમાની વાત.\n\n## અંતિમ સાર\n\nશ્રદ્ધાથી ભજન કરવું.',
    updatedAt: 'fixture-137', remoteUpdateTime: '2026-12-11T00:00:00.000001Z', isLocalDraft: false,
  },
  {
    id: 'qa-source-138', title: 'પ્રકરણ ૧૩૮', section: 'shastra', folderPath: 'ભક્તચિંતામણિ', format: '.md',
    content: '## બીજો પ્રસંગ\n\nસત્સંગ અને સેવા અંગે પસંદ કરેલો પ્રસંગ.',
    updatedAt: 'fixture-138', remoteUpdateTime: '2026-12-11T00:00:00.000002Z', isLocalDraft: false,
  },
  {
    id: 'qa-vishay', title: 'પ્રેરક પ્રસંગ', section: 'vishay', folderPath: '', format: '.md',
    content: '## પ્રારંભ\n\n' + 'આ શરૂઆતનો સામાન્ય ફકરો છે. '.repeat(12)
      + '\n\nવૈરાગ્યનો ઉપયોગી પ્રસંગ અહીં છે.\n\nભક્તિ અને સેવા.',
    updatedAt: 'fixture-vishay', remoteUpdateTime: '2026-12-11T00:00:00.000003Z', isLocalDraft: false,
  },
];

function firestoreDoc(topic) {
  const fields = {};
  for (const key of ['title', 'section', 'folderPath', 'format', 'content', 'updatedAt']) {
    fields[key] = { stringValue: topic[key] || '' };
  }
  return {
    name: `projects/REPLACE_WITH_TEST_FIREBASE_PROJECT/databases/(default)/documents/kathas/${topic.id}`,
    fields, updateTime: topic.remoteUpdateTime,
  };
}

async function seedDatabase(factory) {
  const db = await new Promise((resolve, reject) => {
    const request = factory.open('topic-katha-db', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('topics', { keyPath: 'id' });
      request.result.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  await new Promise((resolve, reject) => {
    const transaction = db.transaction(['topics', 'meta'], 'readwrite');
    for (const topic of fixtures) transaction.objectStore('topics').put(structuredClone(topic));
    transaction.objectStore('meta').put({ key: 'bookmarks', value: [] });
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  db.close();
}

test('full application: real DOM contracts, personal writing and study workflows', {
  skip: dependencyError || false, timeout: 45000,
}, async (t) => {
  t.diagnostic('Happy DOM validates semantics and persistence only. Browser layout, touch behavior, font rendering and service-worker installation require a real browser.');
  const { Window, IDBFactory, IDBKeyRange } = dependencies;
  const window = new Window({
    url: 'https://katha.test/',
    settings: { enableJavaScriptEvaluation: false, disableJavaScriptFileLoading: true, disableCSSFileLoading: true },
  });
  const { document } = window;
  const factory = new IDBFactory();
  await seedDatabase(factory);
  const html = (await readFile(join(projectRoot, 'index.html'), 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  document.write(html);
  document.close();

  const savedGlobals = new Map();
  const setGlobal = (key, value) => {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const scheduled = new Set();
  setGlobal('setTimeout', (callback, delay, ...args) => {
    const handle = nativeSetTimeout(() => { scheduled.delete(handle); callback(...args); }, delay);
    scheduled.add(handle);
    return handle;
  });
  setGlobal('clearTimeout', (handle) => { scheduled.delete(handle); nativeClearTimeout(handle); });
  for (const key of ['document', 'navigator', 'history', 'location', 'localStorage', 'sessionStorage', 'MutationObserver',
    'Node', 'NodeFilter', 'Element', 'HTMLElement', 'HTMLDialogElement', 'Event', 'CustomEvent', 'MouseEvent',
    'KeyboardEvent', 'Range', 'CSS']) setGlobal(key, window[key]);
  setGlobal('window', window);
  setGlobal('indexedDB', factory);
  setGlobal('IDBKeyRange', IDBKeyRange);
  setGlobal('requestAnimationFrame', window.requestAnimationFrame.bind(window));
  setGlobal('cancelAnimationFrame', window.cancelAnimationFrame.bind(window));
  setGlobal('getComputedStyle', window.getComputedStyle.bind(window));
  window.indexedDB = factory;
  window.confirm = () => true;
  // Fixed geometry merely permits semantic range/scroll code to run; it is not a layout assertion.
  window.HTMLElement.prototype.scrollIntoView = function () { this.dataset.qaScrollRequested = 'true'; };
  window.HTMLElement.prototype.scrollTo = function (options) { this.scrollTop = typeof options === 'object' ? options.top || 0 : 0; };
  window.Range.prototype.getBoundingClientRect = () => new window.DOMRect(80, 160, 200, 24);
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  const readerScroll = document.getElementById('readerScroll');
  Object.defineProperty(readerScroll, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(readerScroll, 'scrollHeight', { configurable: true, get: () => 4000 });

  const payload = Buffer.from(JSON.stringify({ sub: 'qa-user', user_id: 'qa-user', email: 'qa@example.invalid' })).toString('base64url');
  const fakeToken = `qa.${payload}.signature`;
  window.localStorage.setItem('katha_firebase_auth', JSON.stringify({
    uid: 'qa-user', idToken: fakeToken, refreshToken: 'qa-firebase-refresh-token',
    expiresAt: Date.now() + 3600000, email: 'qa@example.invalid',
  }));
  const sourceDocs = new Map(fixtures.map((topic) => [topic.id, firestoreDoc(topic)]));
  const originalSources = JSON.stringify([...sourceDocs]);
  const cloudPersonal = new Map();
  const networkCalls = [];
  let revision = 10;
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const fakeFetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (options.method || 'GET').toUpperCase();
    networkCalls.push({ path: url.pathname, method });
    if (url.hostname === 'identitytoolkit.googleapis.com') {
      return reply({ idToken: fakeToken, refreshToken: 'qa-firebase-refresh-token', expiresIn: '3600', localId: 'qa-user', email: 'qa@example.invalid' });
    }
    if (url.hostname === 'securetoken.googleapis.com') {
      return reply({ id_token: fakeToken, refresh_token: 'qa-firebase-refresh-token', expires_in: '3600', user_id: 'qa-user' });
    }
    assert.equal(url.hostname, 'firestore.googleapis.com', 'all network calls must be intercepted Firebase fixture requests');
    const marker = '/documents/';
    const relative = url.pathname.slice(url.pathname.indexOf(marker) + marker.length);
    if (relative === 'kathas' && method === 'GET') return reply({ documents: [...sourceDocs.values()] });
    if (relative.startsWith('kathas/')) {
      const id = decodeURIComponent(relative.slice('kathas/'.length));
      if (method === 'GET') return sourceDocs.has(id) ? reply(sourceDocs.get(id)) : reply({ error: { status: 'NOT_FOUND' } }, 404);
      // These user flows only create personal work. A source mutation is a failing contract.
      throw new Error(`Unexpected scripture mutation: ${method} ${id}`);
    }
    const privatePrefix = 'users/qa-user/studyData';
    if (relative === privatePrefix && method === 'GET') return reply({ documents: [...cloudPersonal.values()] });
    if (relative.startsWith(privatePrefix + '/')) {
      const id = relative.slice(privatePrefix.length + 1);
      if (method === 'GET') return cloudPersonal.has(id) ? reply(cloudPersonal.get(id)) : reply({ error: { status: 'NOT_FOUND' } }, 404);
      if (method === 'PATCH') {
        const current = cloudPersonal.get(id);
        if ((url.searchParams.get('currentDocument.exists') === 'false' && current)
            || (url.searchParams.has('currentDocument.updateTime') && current?.updateTime !== url.searchParams.get('currentDocument.updateTime'))) {
          return reply({ error: { status: 'FAILED_PRECONDITION' } }, 412);
        }
        const body = JSON.parse(options.body);
        const updated = {
          name: `projects/REPLACE_WITH_TEST_FIREBASE_PROJECT/databases/(default)/documents/${relative}`,
          fields: body.fields,
          updateTime: `2026-12-11T01:00:00.${String(++revision).padStart(6, '0')}Z`,
        };
        cloudPersonal.set(id, updated);
        return reply(updated);
      }
    }
    throw new Error(`Unimplemented fixture request: ${method} ${relative}`);
  };
  setGlobal('fetch', fakeFetch);
  window.fetch = fakeFetch;

  const runtimeErrors = [];
  const oldConsoleError = console.error;
  console.error = (...args) => { runtimeErrors.push(args.map(String).join(' ')); oldConsoleError(...args); };
  window.addEventListener('error', (event) => runtimeErrors.push(event.message));
  const objectUrls = new Map();
  const oldCreateUrl = URL.createObjectURL;
  const oldRevokeUrl = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => { const url = `blob:qa-${objectUrls.size + 1}`; objectUrls.set(url, blob); return url; };
  URL.revokeObjectURL = () => {};
  const downloads = [];
  let annotationVerified = false;
  const originalAnchorClick = window.HTMLAnchorElement.prototype.click;
  window.HTMLAnchorElement.prototype.click = function () {
    if (this.download) { downloads.push({ name: this.download, href: this.href }); return; }
    return originalAnchorClick.call(this);
  };

  const delay = (milliseconds) => new Promise((resolve) => nativeSetTimeout(resolve, milliseconds));
  const waitFor = async (predicate, label, timeout = 5000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (predicate()) return;
      await delay(20);
    }
    assert.fail(`Timed out waiting for ${label}. Toast: ${document.getElementById('toast')?.textContent || ''}. Errors: ${runtimeErrors.join('; ')}. Controls: ${[...document.querySelectorAll('#personalToolsBar button')].map((node) => node.id).join(',')}. Login hidden: ${document.getElementById('loginView')?.hidden}. Sync text: ${document.getElementById('lastSyncTime')?.textContent}. Fixture requests: ${networkCalls.map((call) => call.method + ' ' + call.path).join(',')}`);
  };
  const query = (selector) => {
    const element = document.querySelector(selector);
    assert.ok(element, `Expected DOM control ${selector}`);
    return element;
  };
  const fill = (element, value) => {
    element.value = value;
    element.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const clickText = (root, label) => {
    const control = [...root.querySelectorAll('button')].find((node) => node.textContent.trim() === label);
    assert.ok(control, `Expected button “${label}”`);
    assert.equal(control.disabled, false, `Button “${label}” should be enabled`);
    control.click();
    return control;
  };
  const submit = (form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  const closeDialog = (selector) => {
    const dialog = query(selector);
    assert.equal(dialog.open, true, `${selector} is open before closing`);
    dialog.close();
  };
  const home = async () => {
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    window.getSelection().removeAllRanges();
    await delay(120);
    const panel = query('#reader-tools-search-panel');
    if (!panel.hidden) panel.querySelector('[aria-label="પ્રકરણની શોધ બંધ કરો"]').click();
    window.history.replaceState({ view: 'home', section: 'vishay', folderPath: [] }, '', '/');
    window.dispatchEvent(new window.PopStateEvent('popstate', { state: { view: 'home', section: 'vishay', folderPath: [] } }));
    await waitFor(() => !query('#homeView').hidden, 'home view after browser-back event');
  };
  const openSource = async (number) => {
    await home();
    const scope = query('#reader-tools-search-scope'); scope.value = 'all'; scope.dispatchEvent(new window.Event('change', { bubbles: true }));
    fill(query('#searchInput'), String(number));
    await waitFor(() => document.querySelectorAll('.topic-card').length === 1, `one chapter result for ${number}`);
    query('.topic-card').click();
    await waitFor(() => !query('#readerScroll').hidden && query('#chaptersContainer').textContent.includes(`પ્રકરણ ${number === 137 ? '૧૩૭' : '૧૩૮'}`), `reader chapter ${number}`);
    await delay(160);
  };

  try {
    await import(pathToFileURL(join(projectRoot, 'app.js')).href + '?semantic-dom-qa');
    await waitFor(() => document.querySelector('#stPlansButton') && query('#loginView').hidden && query('#lastSyncTime').textContent.includes('સિંક:'), 'full app initialization');

    await t.test('startup creates upgrade controls and uses the cached Gujarati source library', async () => {
      assert.equal(query('#loginView').hidden, true);
      assert.equal(query('#homeView').hidden, false);
      for (const selector of ['#personalDataBtn', '#stPlansButton', '#stHighlightsButton', '#recoverEditorBtn', '#sourceSyncStatusBtn', '#reader-tools-search-toggle']) query(selector);
      assert.match(query('#topicsDirectory').textContent, /પ્રેરક પ્રસંગ/);
      assert.equal(runtimeErrors.length, 0);
    });

    await t.test('search shows the actual matching passage and Gujarati chapter digits match ASCII', async () => {
      const scope = query('#reader-tools-search-scope'); scope.value = 'all'; scope.dispatchEvent(new window.Event('change', { bubbles: true }));
      fill(query('#searchInput'), 'વૈરાગ્ય');
      await waitFor(() => document.querySelectorAll('.topic-card').length === 2, 'search in both sections');
      const excerpts = [...document.querySelectorAll('.topic-card-excerpt')];
      assert.equal(excerpts.every((node) => node.textContent.includes('વૈરાગ્ય')), true);
      assert.equal(excerpts.every((node) => !!node.querySelector('mark')), true);
      assert.match(query('#topicsDirectory').textContent, /ભક્તચિંતામણિ/);
      await openSource(137);
      assert.match(query('#chaptersContainer').textContent, /પ્રકરણ ૧૩૭/);
      if (query('#reader-tools-search-panel').hidden) query('#reader-tools-search-toggle').click();
      fill(query('#reader-tools-find-input'), 'વૈરાગ્ય');
      await waitFor(() => /[1૧]\s*\/\s*[1૧]/.test(query('.rt-find-count').textContent), 'in-chapter search counter');
      assert.ok(document.querySelector('mark.rt-search-mark') || window.CSS?.highlights, 'matches have a real highlight representation');
    });

    await t.test('unfinished writing recovers after dialog close, then private notes can be saved and edited', async () => {
      await home();
      query('#newNoteBtn').click();
      await waitFor(() => query('#noteModal').open, 'new note editor');
      fill(query('#noteTitleInput'), 'મારી કથા નોંધ');
      fill(query('#noteContentInput'), 'આ મારી પોતાની સમજણ છે.\n\nકથાના મહત્વના મુદ્દા.');
      query('#closeNoteModalBtn').click();
      await waitFor(() => !query('#recoverEditorBtn').hidden, 'recoverable editor draft');
      query('#recoverEditorBtn').click();
      await waitFor(() => query('#editorRecoveryDialog').open, 'unfinished note picker');
      assert.match(query('#editorRecoveryDialog').textContent, /મારી કથા નોંધ/);
      clickText(query('#editorRecoveryDialog'), 'આગળ લખો');
      await waitFor(() => query('#noteModal').open, 'recovered note editor');
      assert.equal(query('#noteTitleInput').value, 'મારી કથા નોંધ');
      assert.match(query('#noteContentInput').value, /મારી પોતાની સમજણ/);
      submit(query('#noteForm'));
      await waitFor(() => !query('#noteModal').open && query('#chaptersContainer').textContent.includes('મારી કથા નોંધ'), 'saved private note in reader');
      query('#editTopicBtn').click();
      await waitFor(() => query('#noteModal').open, 'private note editor');
      fill(query('#noteContentInput'), 'આ મારી પોતાની સુધારેલી સમજણ છે.');
      submit(query('#noteForm'));
      await waitFor(() => !query('#noteModal').open && query('#chaptersContainer').textContent.includes('સુધારેલી સમજણ'), 'private note edit');
      assert.equal(JSON.stringify([...sourceDocs]), originalSources, 'personal note work must not change scripture documents');
    });

    await t.test('prepared katha accepts whole chapters and reorders preserved source snapshots', async () => {
      await home(); query('#stPlansButton').click();
      await waitFor(() => query('#stPlansDialog').open, 'katha preparation list');
      fill(query('#stPlansDialog .st-new-plan input'), 'સત્સંગનો મહિમા');
      submit(query('#stPlansDialog .st-new-plan'));
      await waitFor(() => !!document.querySelector('#stPlansDialog .st-plan-items'), 'prepared katha editor');
      const introduction = [...query('#stPlansDialog').querySelectorAll('label')].find((label) => label.firstElementChild?.textContent === 'પ્રારંભના મુદ્દા');
      fill(introduction.querySelector('textarea'), 'મારી પ્રસ્તાવના');
      closeDialog('#stPlansDialog');
      for (const chapter of [137, 138]) {
        await openSource(chapter); query('#stAddToPlanButton').click();
        await waitFor(() => query('#stPickerDialog').open, 'chapter destination picker');
        clickText(query('#stPickerDialog'), 'સત્સંગનો મહિમા');
        await waitFor(() => !query('#stPickerDialog').open, 'chapter added to preparation');
      }
      await home(); query('#stPlansButton').click();
      clickText(query('#stPlansDialog'), 'ગોઠવો / સુધારો');
      await waitFor(() => document.querySelectorAll('#stPlansDialog .st-plan-item').length === 2, 'two source snapshots');
      const cards = [...query('#stPlansDialog').querySelectorAll('.st-plan-item')];
      assert.match(cards[0].textContent, /૧૩૭/);
      assert.match(cards[1].textContent, /૧૩૮/);
      clickText(cards[1], '↑ ઉપર');
      await waitFor(() => query('#stPlansDialog .st-plan-item .st-source').textContent.includes('૧૩૮'), 'accessible reorder');
      fill(query('#stPlansDialog .st-plan-item textarea'), 'આ પ્રસંગની મારી રજૂઆત.');
      clickText(query('#stPlansDialog'), 'સતત વાંચો');
      await waitFor(() => query('#stReadingDialog').open, 'sequential prepared reading');
      assert.match(query('#stReadingDialog').textContent, /મારી પ્રસ્તાવના/);
      assert.match(query('#stReadingDialog').textContent, /ભક્તચિંતામણિ/);
      assert.match(query('#stReadingDialog').textContent, /આ પ્રસંગની મારી રજૂઆત/);
      assert.ok(query('#stReadingDialog').textContent.indexOf('પ્રકરણ ૧૩૮') < query('#stReadingDialog').textContent.indexOf('પ્રકરણ ૧૩૭'));
    });

    await t.test('selected source text becomes a personal annotation without changing the scripture', async (annotationTest) => {
      await openSource(137);
      const body = query('.chapter-block[data-topic-id="qa-source-137"] .article-body');
      const sourceBefore = body.textContent;
      const quote = 'ભક્તિ અને મહિમાની વાત.';
      const walker = document.createTreeWalker(body, window.NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && !node.data.includes(quote)) {}
      assert.ok(node, 'fixture passage exists in a rendered text node');
      const range = document.createRange();
      const start = node.data.indexOf(quote);
      range.setStart(node, start); range.setEnd(node, start + quote.length);
      const selection = window.getSelection();
      selection.removeAllRanges(); selection.addRange(range);
      if (selection.toString() !== quote) {
        annotationTest.skip('This DOM implementation cannot represent the selected source range; real-browser selection still needs verification.');
        return;
      }
      document.dispatchEvent(new window.Event('selectionchange'));
      await waitFor(() => !query('#stSelectionBar').hidden, 'selection actions');
      clickText(query('#stSelectionBar'), 'હાઇલાઇટ / નોંધ');
      await waitFor(() => query('#stSelectionDialog').open, 'annotation editor');
      fill(query('#stSelectionDialog textarea'), 'આ વાક્ય કથામાં ખાસ ઉપયોગી છે.');
      clickText(query('#stSelectionDialog'), 'સાચવો');
      await waitFor(() => !query('#stSelectionDialog').open && body.querySelector('mark.st-highlight'), 'saved personal highlight');
      assert.equal(body.textContent, sourceBefore, 'annotation markup must not alter scripture text');
      assert.match([...body.querySelectorAll('mark.st-highlight')].map((mark) => mark.textContent).join(''), /ભક્તિ અને મહિમાની વાત/);
      await home(); query('#stHighlightsButton').click();
      await waitFor(() => query('#stHighlightsDialog').open, 'annotation list');
      assert.match(query('#stHighlightsDialog').textContent, /આ વાક્ય કથામાં ખાસ ઉપયોગી છે/);
      assert.match(query('#stHighlightsDialog').textContent, /ભક્તચિંતામણિ/);
      annotationVerified = true;
    });

    await t.test('backup exports owned work and cloud sync uses the private user path', async () => {
      await home(); query('#personalDataBtn').click();
      await waitFor(() => query('#personalDataDialog').open, 'backup and sync dialog');
      assert.match(query('#personalDataDialog').textContent, /qa@example.invalid/);
      clickText(query('#personalDataDialog'), 'હવે સિંક કરો');
      await waitFor(() => query('.pd-status').textContent.includes('સિંક થઈ ગઈ'), 'fixture-backed private data sync');
      clickText(query('#personalDataDialog'), 'બેકઅપ ડાઉનલોડ કરો');
      await waitFor(() => downloads.some((item) => item.name.startsWith('Katha_Backup_')), 'backup download generated by real UI');
      const download = downloads.find((item) => item.name.startsWith('Katha_Backup_'));
      const blob = objectUrls.get(download.href);
      assert.ok(blob, 'download has actual JSON Blob content');
      const backup = JSON.parse(await blob.text());
      assert.equal(backup.app, 'topic-katha');
      const records = backup.records.filter((item) => !item.deleted);
      const draft = records.find((item) => item.key.startsWith('draft:') && item.value.title === 'મારી કથા નોંધ');
      assert.ok(draft, 'saved private note is in the real backup');
      assert.equal(draft.value.content, 'આ મારી પોતાની સુધારેલી સમજણ છે.');
      const plan = records.find((item) => item.key.startsWith('plan:'))?.value;
      assert.ok(plan, 'prepared katha is in the backup');
      assert.deepEqual(plan.items.map((item) => item.topicId), ['qa-source-138', 'qa-source-137']);
      assert.equal(plan.items[1].markdown, fixtures[0].content, 'full source snapshot retained');
      if (annotationVerified) {
        const annotation = records.find((item) => item.key.startsWith('annotation:'))?.value;
        assert.ok(annotation, 'personal highlight is in the backup');
        assert.equal(annotation.quote, 'ભક્તિ અને મહિમાની વાત.');
        assert.equal(annotation.note, 'આ વાક્ય કથામાં ખાસ ઉપયોગી છે.');
      }
      assert.ok(records.some((item) => item.key.startsWith('reading:')), 'reading progress saved through normal navigation');
      assert.equal(JSON.stringify(backup).includes('qa-firebase-refresh-token'), false);
      assert.equal(JSON.stringify(backup).includes(fakeToken), false);
      assert.ok(networkCalls.some((call) => call.method === 'PATCH' && call.path.includes('/users/qa-user/studyData/')));
      assert.equal(networkCalls.some((call) => call.method !== 'GET' && call.path.includes('/documents/kathas/')), false,
        'personal work must not even attempt a scripture mutation');
      assert.equal(JSON.stringify([...sourceDocs]), originalSources);
    });

    await t.test('manual sync notices a server version change even when the custom updatedAt stays unchanged', async () => {
      await home();
      const original = fixtures.find((topic) => topic.id === 'qa-source-138');
      const updated = {
        ...original,
        content: '## બીજો પ્રસંગ\n\nસર્વર પર ઉમેરાયેલો નવો સત્સંગનો પ્રસંગ.',
        remoteUpdateTime: '2026-12-11T02:00:00.000001Z',
      };
      sourceDocs.set(original.id, firestoreDoc(updated));
      assert.equal(sourceDocs.get(original.id).fields.title.stringValue, original.title);
      assert.equal(sourceDocs.get(original.id).fields.updatedAt.stringValue, original.updatedAt);
      const requestStart = networkCalls.length;
      query('#syncNowBtn').click();
      await waitFor(() => networkCalls.slice(requestStart).some((call) => call.method === 'GET'
        && call.path.endsWith(`/documents/kathas/${original.id}`)), 'changed Firestore version downloaded despite unchanged custom timestamp');
      await waitFor(() => !query('#statusDot').classList.contains('syncing'), 'manual source sync completed');

      await openSource(138);
      assert.match(query('.chapter-block[data-topic-id="qa-source-138"] .article-body').textContent,
        /સર્વર પર ઉમેરાયેલો નવો સત્સંગનો પ્રસંગ/);
      query('#sourceHistoryBtn').click();
      await waitFor(() => query('#sourceHistoryDialog').open
        && query('#sourceHistoryDialog').textContent.includes('સિંક પહેલાંની આવૃત્તિ'), 'previous source version retained');
      clickText(query('#sourceHistoryDialog'), 'લખાણ જુઓ');
      assert.equal(query('#sourceHistoryDialog .source-version-text').textContent, original.content,
        'the exact previous scripture content remains reviewable after downloading the new server version');
      assert.equal(networkCalls.slice(requestStart).some((call) => call.method !== 'GET'
        && call.path.includes('/documents/kathas/')), false, 'manual download does not write to the source collection');
    });
    assert.deepEqual(runtimeErrors, [], 'real app startup and interactions must not log runtime errors');
  } finally {
    for (const handle of scheduled) nativeClearTimeout(handle);
    await window.happyDOM.close();
    console.error = oldConsoleError;
    URL.createObjectURL = oldCreateUrl;
    URL.revokeObjectURL = oldRevokeUrl;
    for (const [key, descriptor] of [...savedGlobals].reverse()) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
