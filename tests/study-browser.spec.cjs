/* Real-browser study workflows on isolated fixture data; every remote request is intercepted. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const resultsDir = path.join(root, 'test-results');
const uid = 'study-browser-fixture';
const project = 'REPLACE_WITH_TEST_FIREBASE_PROJECT';
const updateTime = '2026-12-11T10:00:00.000001Z';
const selectedQuote = 'ભક્તિ અને મહિમાની વાત.';
const fixtures = [
  {
    id: 'study-137', title: 'પ્રકરણ ૧૩૭', section: 'shastra', folderPath: 'ભક્તચિંતામણિ', format: '.md',
    content: '## અભ્યાસ માટેનો પ્રસંગ\n\n' + selectedQuote + ' આ માત્ર કાર્યચકાસણી માટેનું નમૂના લખાણ છે.\n\n'
      + Array.from({ length: 14 }, (_, index) => `અભ્યાસનો મુદ્દો ${index + 1}. સત્સંગ, સેવા અને વાંચન અંગેનું નમૂના લખાણ. આ કોઈ શાસ્ત્રનો ઉદ્ધરણ નથી.`).join('\n\n'),
    updatedAt: 'study-137-v1', remoteUpdateTime: updateTime, isLocalDraft: false,
  },
  {
    id: 'study-138', title: 'પ્રકરણ ૧૩૮', section: 'shastra', folderPath: 'ભક્તચિંતામણિ', format: '.md',
    content: '## બીજો નમૂના પ્રસંગ\n\nકથાની તૈયારી માટેના બીજા પ્રકરણનું નમૂના લખાણ.',
    updatedAt: 'study-138-v1', remoteUpdateTime: updateTime, isLocalDraft: false,
  },
  {
    id: 'study-topic', title: 'વિષયની નોંધ', section: 'vishay', folderPath: '', format: '.md',
    content: 'આ વિષયવાર અભ્યાસનો નમૂનો છે.', updatedAt: 'study-topic-v1', remoteUpdateTime: updateTime, isLocalDraft: false,
  },
];

function firestoreTopic(topic) {
  const fields = {};
  for (const key of ['title', 'section', 'folderPath', 'format', 'updatedAt', 'content']) fields[key] = { stringValue: topic[key] || '' };
  return { name: `projects/${project}/databases/(default)/documents/kathas/${topic.id}`, fields, updateTime };
}

async function startServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
      if (pathname === '/study-fixture-blank') {
        response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Study fixture seed</title>'); return;
      }
      const filename = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!filename.startsWith(root + path.sep)) { response.writeHead(403); response.end(); return; }
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
      response.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream');
      response.setHeader('Cache-Control', 'no-store');
      response.end(await fs.readFile(filename));
    } catch { response.writeHead(404); response.end('Not found'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function installFixtureRoutes(context, origin) {
  const cloud = new Map();
  const forbidden = [];
  const requests = [];
  let version = 10;
  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin) return route.continue();
    requests.push({ method: request.method(), host: url.hostname, path: url.pathname });
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.hostname !== 'firestore.googleapis.com') {
      forbidden.push(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort('blockedbyclient');
    }
    const relative = decodeURIComponent(url.pathname.slice(url.pathname.indexOf('/documents/') + '/documents/'.length));
    if (relative === 'kathas' && request.method() === 'GET') return json({ documents: fixtures.map(firestoreTopic) });
    if (relative.startsWith('kathas/')) {
      if (request.method() !== 'GET') {
        forbidden.push(`Source mutation: ${request.method()} ${relative}`);
        return json({ error: { status: 'PERMISSION_DENIED' } }, 403);
      }
      const topic = fixtures.find((item) => item.id === relative.slice('kathas/'.length));
      return topic ? json(firestoreTopic(topic)) : json({ error: { status: 'NOT_FOUND' } }, 404);
    }
    const privatePrefix = `users/${uid}/studyData`;
    if (relative === privatePrefix && request.method() === 'GET') return json({ documents: [...cloud.values()] });
    if (relative.startsWith(privatePrefix + '/')) {
      const previous = cloud.get(relative);
      if (request.method() === 'GET') return previous ? json(previous) : json({ error: { status: 'NOT_FOUND' } }, 404);
      if (request.method() === 'PATCH') {
        if ((url.searchParams.get('currentDocument.exists') === 'false' && previous)
            || (url.searchParams.has('currentDocument.updateTime') && previous?.updateTime !== url.searchParams.get('currentDocument.updateTime'))) {
          return json({ error: { status: 'FAILED_PRECONDITION' } }, 412);
        }
        const document = {
          name: `projects/${project}/databases/(default)/documents/${relative}`,
          fields: request.postDataJSON().fields,
          updateTime: `2026-12-11T11:00:00.${String(++version).padStart(6, '0')}Z`,
        };
        cloud.set(relative, document);
        return json(document);
      }
    }
    forbidden.push(`${request.method()} ${relative}`);
    return route.abort('blockedbyclient');
  });
  return { forbidden, requests, cloud };
}

async function seed(page, origin) {
  await page.goto(origin + '/study-fixture-blank');
  await page.evaluate(async ({ fixtures, uid }) => {
    const idToken = `fixture.${btoa(JSON.stringify({ sub: uid, user_id: uid }))}.fixture`;
    localStorage.setItem('katha_firebase_auth', JSON.stringify({ uid, email: 'study-fixture@example.invalid', idToken, refreshToken: 'study-fixture-only', expiresAt: Date.now() + 3600000 }));
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('topic-katha-db', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('topics', { keyPath: 'id' });
        request.result.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(['topics', 'meta'], 'readwrite');
    fixtures.forEach((topic) => transaction.objectStore('topics').put(topic));
    transaction.objectStore('meta').put({ key: 'bookmarks', value: [] });
    await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onerror = () => reject(transaction.error); });
    database.close();
  }, { fixtures, uid });
}

async function assertFitsViewport(page, dialogSelector = null) {
  const measurements = await page.evaluate((selector) => {
    const result = { width: innerWidth, pageWidth: document.documentElement.scrollWidth, failures: [] };
    if (!selector) return result;
    const dialog = document.querySelector(selector);
    const rect = dialog.getBoundingClientRect();
    if (rect.left < -1 || rect.right > innerWidth + 1 || rect.top < -1 || rect.bottom > innerHeight + 1) result.failures.push(`dialog rectangle ${JSON.stringify(rect.toJSON())}`);
    if (dialog.scrollWidth > dialog.clientWidth + 2) result.failures.push(`dialog horizontal overflow ${dialog.scrollWidth} > ${dialog.clientWidth}`);
    for (const control of dialog.querySelectorAll('button,input,textarea,select')) {
      if (!control.getClientRects().length) continue;
      const box = control.getBoundingClientRect();
      if (box.left < rect.left - 2 || box.right > rect.right + 2) result.failures.push(`control outside dialog: ${control.textContent?.slice(0, 30) || control.id}`);
    }
    return result;
  }, dialogSelector);
  assert.ok(measurements.pageWidth <= measurements.width + 1, `page horizontal overflow: ${JSON.stringify(measurements)}`);
  assert.deepEqual(measurements.failures, [], `clipped dialog controls: ${JSON.stringify(measurements)}`);
}

async function home(page, origin) {
  // A fresh same-origin load also checks persistence and removes any open modal.
  await page.goto(origin + '/index.html');
  await page.locator('#personalDataBtn').waitFor();
  await page.locator('#homeView').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.getElementById('lastSyncTime')?.textContent.includes('સિંક:'));
}

async function openSource(page, origin, number = 137) {
  await home(page, origin);
  await page.locator('#reader-tools-search-scope').selectOption('all');
  await page.locator('#searchInput').fill(String(number));
  await page.locator('.topic-card').waitFor();
  assert.equal(await page.locator('.topic-card').count(), 1);
  await page.locator('.topic-card').click();
  await page.locator(`#chaptersContainer [data-topic-id="study-${number}"]`).waitFor();
}

async function runViewport(browser, origin, viewport, name) {
  const context = await browser.newContext({ viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', deviceScaleFactor: 1, serviceWorkers: 'block' });
  const { forbidden, requests } = await installFixtureRoutes(context, origin);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('dialog', (dialog) => dialog.accept());
  page.setDefaultTimeout(10000);
  try {
    await seed(page, origin);
    await home(page, origin);
    await assertFitsViewport(page);
    await page.screenshot({ path: path.join(resultsDir, `study-${name}-home.png`) });

    // Write, close, reload, recover: this is persisted autosave, not merely retained input values.
    await page.locator('#newNoteBtn').click();
    await page.locator('#noteModal').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#noteModal');
    await page.locator('#noteTitleInput').fill('મારી કથા નોંધ');
    await page.locator('#noteContentInput').fill('આ મારી પોતાની સમજણ છે.\n\nકથાના મહત્વના મુદ્દા.');
    await page.locator('#closeNoteModalBtn').click();
    await page.locator('#recoverEditorBtn').waitFor({ state: 'visible' });
    await home(page, origin);
    await page.locator('#recoverEditorBtn').click();
    await page.locator('#editorRecoveryDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#editorRecoveryDialog');
    assert.match(await page.locator('#editorRecoveryDialog').innerText(), /મારી કથા નોંધ/);
    await page.locator('#editorRecoveryDialog').getByRole('button', { name: 'આગળ લખો', exact: true }).click();
    assert.equal(await page.locator('#noteTitleInput').inputValue(), 'મારી કથા નોંધ');
    assert.match(await page.locator('#noteContentInput').inputValue(), /મારી પોતાની સમજણ/);
    await page.locator('#noteModal button[type="submit"]').click();
    await page.locator('#noteModal').waitFor({ state: 'hidden' });
    await page.locator('.article-title', { hasText: 'મારી કથા નોંધ' }).waitFor();

    await home(page, origin);
    await page.locator('#stPlansButton').click();
    await page.locator('#stPlansDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#stPlansDialog');
    await page.locator('#stPlansDialog .st-new-plan input').fill('સત્સંગનો મહિમા');
    await page.locator('#stPlansDialog .st-new-plan button[type="submit"]').click();
    await page.locator('#stPlansDialog .st-plan-items').waitFor();
    await page.locator('#stPlansDialog').getByLabel('પ્રારંભના મુદ્દા', { exact: true }).fill('મારી પ્રસ્તાવના');
    await page.locator('#stPlansDialog .st-dialog-header').getByRole('button', { name: 'બંધ કરો', exact: true }).click();
    for (const number of [137, 138]) {
      await openSource(page, origin, number);
      await page.locator('#stAddToPlanButton').click();
      await page.locator('#stPickerDialog').waitFor({ state: 'visible' });
      await assertFitsViewport(page, '#stPickerDialog');
      await page.locator('#stPickerDialog').getByRole('button', { name: 'સત્સંગનો મહિમા', exact: true }).click();
      await page.locator('#stPickerDialog').waitFor({ state: 'hidden' });
    }
    await home(page, origin);
    await page.locator('#stPlansButton').click();
    await page.locator('#stPlansDialog').getByRole('button', { name: 'ગોઠવો / સુધારો', exact: true }).click();
    assert.equal(await page.locator('#stPlansDialog .st-plan-item').count(), 2);
    await page.locator('#stPlansDialog .st-plan-item').nth(1).getByRole('button', { name: /ઉપર કરો/ }).click();
    await page.waitForFunction(() => document.querySelector('#stPlansDialog .st-plan-item .st-source')?.textContent.includes('૧૩૮'));
    await assertFitsViewport(page, '#stPlansDialog');
    await page.locator('#stPlansDialog').getByRole('button', { name: 'સતત વાંચો', exact: true }).click();
    await page.locator('#stReadingDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#stReadingDialog');
    const preparedText = await page.locator('#stReadingDialog').innerText();
    assert.match(preparedText, /મારી પ્રસ્તાવના/);
    assert.match(preparedText, /ભક્તચિંતામણિ/);
    assert.ok(preparedText.indexOf('પ્રકરણ ૧૩૮') < preparedText.indexOf('પ્રકરણ ૧૩૭'));
    await page.screenshot({ path: path.join(resultsDir, `study-${name}-prepared-katha.png`) });

    await openSource(page, origin, 137);
    const body = page.locator('[data-topic-id="study-137"] .article-body');
    await page.evaluate(() => document.fonts.ready);
    await body.locator('p').first().scrollIntoViewIfNeeded();
    // Native pointer selection follows a completed scroll gesture. Do not select
    // in the same frame as scrolling, which legitimately dismisses the toolbar.
    await page.waitForTimeout(350);
    const sourceBefore = await body.textContent();
    // Establish a genuine native Selection/Range. Touch-handle gestures themselves are not simulated.
    const selected = await page.evaluate((quote) => {
      const body = document.querySelector('[data-topic-id="study-137"] .article-body');
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && !node.data.includes(quote)) {}
      if (!node) return false;
      const range = document.createRange();
      const start = node.data.indexOf(quote);
      range.setStart(node, start); range.setEnd(node, start + quote.length);
      getSelection().removeAllRanges(); getSelection().addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return getSelection().toString() === quote;
    }, selectedQuote);
    assert.equal(selected, true, 'real native source selection exists');
    await page.locator('#stSelectionBar').waitFor({ state: 'visible' });
    await page.locator('#stSelectionBar').getByRole('button', { name: 'હાઇલાઇટ / નોંધ', exact: true }).click();
    await page.locator('#stSelectionDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#stSelectionDialog');
    await page.locator('#stSelectionDialog').getByLabel('મારી સમજણ / નોંધ', { exact: true }).fill('આ વાક્ય કથામાં ખાસ ઉપયોગી છે.');
    await page.locator('#stSelectionDialog').getByRole('button', { name: 'સાચવો', exact: true }).click();
    await page.locator('#stSelectionDialog').waitFor({ state: 'hidden' });
    await page.locator('mark.st-highlight').first().waitFor();
    assert.equal(await body.textContent(), sourceBefore, 'annotation wrappers preserve every source character');

    await home(page, origin);
    await page.locator('#stHighlightsButton').click();
    await page.locator('#stHighlightsDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#stHighlightsDialog');
    assert.match(await page.locator('#stHighlightsDialog').innerText(), /આ વાક્ય કથામાં ખાસ ઉપયોગી છે/);
    await page.screenshot({ path: path.join(resultsDir, `study-${name}-highlights.png`) });
    await page.locator('#stHighlightsDialog .st-dialog-header').getByRole('button', { name: 'બંધ કરો', exact: true }).click();

    await page.locator('#personalDataBtn').click();
    await page.locator('#personalDataDialog').waitFor({ state: 'visible' });
    await assertFitsViewport(page, '#personalDataDialog');
    assert.match(await page.locator('#personalDataDialog').innerText(), /મારી માહિતીનો બેકઅપ/);
    await page.locator('#personalDataDialog').getByRole('button', { name: 'હવે સિંક કરો', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.pd-status')?.textContent.includes('સિંક થઈ ગઈ'));
    await page.screenshot({ path: path.join(resultsDir, `study-${name}-backup.png`) });
    assert.equal(requests.some((request) => request.method !== 'GET' && request.path.includes('/documents/kathas/')), false);
    assert.deepEqual(forbidden, [], 'no unrecognized network requests or original scripture mutations');
    assert.deepEqual(errors, [], 'no real-browser page errors');
    return { viewport: name, passed: true, checks: ['reload-safe editor autosave and recovery', 'private note save', 'prepared katha source snapshots and reordering', 'sequential reading', 'native source selection and annotations', 'source text preservation', 'backup dialog and private sync', 'page and dialog width bounds'] };
  } catch (error) {
    await page.screenshot({ path: path.join(resultsDir, `study-${name}-failure.png`) }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}

async function main() {
  await fs.mkdir(resultsDir, { recursive: true });
  const { server, origin } = await startServer();
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.KATHA_CHROMIUM_PATH ? { executablePath: process.env.KATHA_CHROMIUM_PATH } : {}),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const results = [];
    for (const [name, viewport] of [['mobile', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 900 }]]) {
      results.push(await runViewport(browser, origin, viewport, name));
    }
    console.log(JSON.stringify({ passed: true, results, screenshotDirectory: resultsDir }, null, 2));
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
