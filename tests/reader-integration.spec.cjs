/*
 * Full-app reader smoke test. Every non-local request is intercepted; no live
 * Firebase account or production data is used.
 * Run: node tests/reader-integration.spec.cjs
 * Optional installed browser: KATHA_CHROMIUM_PATH=/path/to/chrome
 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const uid = 'reader-fixture-user';
const project = 'REPLACE_WITH_TEST_FIREBASE_PROJECT';
const updateTime = '2026-12-11T10:00:00.000000Z';
const gu = (n) => String(n).replace(/\d/g, (d) => '૦૧૨૩૪૫૬૭૮૯'[Number(d)]);
const asciiDigits = (text) => text.replace(/[૦-૯]/g, (digit) => String('૦૧૨૩૪૫૬૭૮૯'.indexOf(digit)));
const paragraph = (chapter, n) => `પ્રકરણ ${gu(chapter)}નો ફકરો ${gu(n)}. સત્સંગના અભ્યાસ માટેનું પરીક્ષણ લખાણ. ${n === 22 || n === 27 ? 'વિશેષમહિમા શબ્દ અહીં આવે છે.' : 'સાધુ જીવન અને ભક્તિ વિષેનો આ નમૂનો માત્ર પરીક્ષણ માટે છે.'}`;
const fixtures = Array.from({ length: 8 }, (_, i) => {
  const number = 137 + i;
  return {
    id: `fixture-${number}`, title: `પ્રકરણ ${gu(number)}`, section: 'shastra',
    folderPath: 'ભક્તચિંતામણિ', format: '.md', updatedAt: `fixture-${number}`,
    remoteUpdateTime: updateTime, isLocalDraft: false,
    content: `## પરીક્ષણ વિભાગ ${gu(number)}\n\n${Array.from({ length: 50 }, (_, n) => paragraph(number, n)).join('\n\n')}`,
  };
});
fixtures.push({ id: 'fixture-topic', title: 'વિષયની નોંધ', section: 'vishay', folderPath: '', format: '.md', content: 'વિષયવાર અભ્યાસનું પરીક્ષણ.', updatedAt: 'fixture-topic', remoteUpdateTime: updateTime, isLocalDraft: false });

function firestoreTopic(topic) {
  const fields = {};
  for (const key of ['title', 'section', 'folderPath', 'format', 'updatedAt', 'content']) fields[key] = { stringValue: topic[key] || '' };
  return { name: `projects/${project}/databases/(default)/documents/kathas/${topic.id}`, fields, updateTime };
}

async function startServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (pathname === '/reader-fixture-blank') {
        res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Fixture seed</title>'); return;
      }
      const filename = path.resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
      if (!filename.startsWith(`${root}${path.sep}`)) { res.writeHead(403); res.end(); return; }
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
      res.setHeader('Content-Type', types[path.extname(filename)] || 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.end(await fs.readFile(filename));
    } catch { res.writeHead(404); res.end('Not found'); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function seed(page, origin) {
  await page.goto(`${origin}/reader-fixture-blank`);
  await page.evaluate(async ({ fixtures, uid, updateTime }) => {
    const idToken = `fixture.${btoa(JSON.stringify({ sub: uid, user_id: uid }))}.fixture`;
    localStorage.setItem('katha_firebase_auth', JSON.stringify({ uid, email: 'fixture@example.invalid', idToken, refreshToken: 'fixture-only', expiresAt: Date.now() + 3600000 }));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('topic-katha-db', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('topics', { keyPath: 'id' });
        request.result.createObjectStore('meta', { keyPath: 'key' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const tx = db.transaction(['topics', 'meta'], 'readwrite');
    for (const topic of fixtures) tx.objectStore('topics').put(topic);
    const farTopic = fixtures.find((topic) => topic.id === 'fixture-144');
    const paragraphText = farTopic.content.split('\n\n')[41];
    const readingKey = 'reading:fixture-144';
    tx.objectStore('meta').put({ key: `personal-data-v1:${uid}`, value: {
      version: 1, lastSync: '', records: {
        [readingKey]: { key: readingKey, value: {
          topicId: farTopic.id, title: farTopic.title, section: 'shastra', folderPath: farTopic.folderPath,
          updatedAt: '2026-12-10T10:00:00Z', progress: .8,
          anchor: { text: paragraphText, quote: paragraphText.slice(0, 96), quoteOffset: 0, index: 41, charOffset: 0, charLineOffset: 0, ratio: 0 },
        }, modifiedAt: '2026-12-10T10:00:00Z', revision: 'fixture-reading', dirty: true, serverUpdateTime: '' },
      },
    } });
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, { fixtures, uid, updateTime });
}

async function readStoredPosition(page, topicId) {
  return page.evaluate(({ uid, topicId }) => new Promise((resolve, reject) => {
    const request = indexedDB.open('topic-katha-db', 1);
    request.onsuccess = () => {
      const db = request.result;
      const item = db.transaction('meta', 'readonly').objectStore('meta').get(`personal-data-v1:${uid}`);
      item.onsuccess = () => { resolve(item.result?.value?.records?.[`reading:${topicId}`]); db.close(); };
      item.onerror = () => reject(item.error);
    };
    request.onerror = () => reject(request.error);
  }), { uid, topicId });
}

async function main() {
  const { server, origin } = await startServer();
  let browser;
  let page;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.KATHA_CHROMIUM_PATH ? { executablePath: process.env.KATHA_CHROMIUM_PATH } : {}), args: ['--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const cloud = new Map();
    const forbidden = [];
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.hostname !== 'firestore.googleapis.com') {
        forbidden.push(`${request.method()} ${url.origin}${url.pathname}`);
        return route.abort('blockedbyclient');
      }
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      const marker = '/documents/';
      const relative = decodeURIComponent(url.pathname.slice(url.pathname.indexOf(marker) + marker.length));
      if (relative === 'kathas') return json({ documents: fixtures.map(firestoreTopic) });
      if (relative.startsWith('kathas/')) {
        assert.equal(request.method(), 'GET', 'Reader tests must never write original scripture');
        const topic = fixtures.find((item) => item.id === relative.slice(7));
        return json(topic ? firestoreTopic(topic) : { error: { status: 'NOT_FOUND' } }, topic ? 200 : 404);
      }
      if (relative.startsWith(`users/${uid}/studyData`)) {
        if (request.method() === 'GET') {
          if (relative === `users/${uid}/studyData`) return json({ documents: [...cloud.values()] });
          return json(cloud.get(relative) || { error: { status: 'NOT_FOUND' } }, cloud.has(relative) ? 200 : 404);
        }
        assert.equal(request.method(), 'PATCH');
        const doc = { name: `projects/${project}/databases/(default)/documents/${relative}`, fields: request.postDataJSON().fields, updateTime: new Date().toISOString() };
        cloud.set(relative, doc);
        return json(doc);
      }
      forbidden.push(`${request.method()} ${relative}`);
      return route.abort('blockedbyclient');
    });
    page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await seed(page, origin);
    await page.goto(`${origin}/index.html`);
    await page.locator('#reader-tools-search-scope').waitFor();
    await page.locator('#tabShastra').click();
    await page.locator('#searchInput').fill('137');
    await page.locator('.topic-card').first().waitFor();
    assert.equal(await page.locator('.topic-card').count(), 1, 'ASCII chapter number should match Gujarati title');
    await page.locator('.topic-card').first().click();
    await page.locator('#reader-tools-find-input').waitFor();
    await page.locator('#reader-tools-find-input').fill('વિશેષમહિમા');
    await page.waitForTimeout(400);
    console.log('Reader search diagnostics:', JSON.stringify(await page.evaluate(() => ({ counter: document.querySelector('.rt-find-count')?.textContent, query: document.querySelector('#reader-tools-find-input')?.value, headings: [...document.querySelectorAll('.article-title')].map(n => n.textContent), guNumerals: (2).toLocaleString('gu-IN') }))));
    await page.waitForFunction(() => document.querySelector('.rt-find-count')?.textContent.replace(/[૦-૯]/g, (digit) => String('૦૧૨૩૪૫૬૭૮૯'.indexOf(digit))).includes('/ 2'), null, { timeout: 5000 });
    const firstCounter = await page.locator('.rt-find-count').innerText();
    await page.locator('[aria-label="આગળનું પરિણામ"]').click();
    assert.ok(asciiDigits(await page.locator('.rt-find-count').innerText()).startsWith('2'));
    await page.screenshot({ path: '/tmp/topic-katha-reader-search-mobile.png', fullPage: true });
    await page.locator('#reader-tools-find-input').focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#reader-tools-search-panel').isVisible(), false);
    assert.equal(await page.locator('#readerScroll').isVisible(), true, 'Closing search should not navigate home');

    await page.evaluate(() => {
      const reader = document.getElementById('readerScroll');
      const target = document.querySelector('[data-topic-id="fixture-137"] .article-body p:nth-of-type(36)');
      reader.scrollTop += target.getBoundingClientRect().top - document.getElementById('readerTopbar').getBoundingClientRect().bottom - 12;
    });
    await page.waitForTimeout(900);
    const positionBefore = await page.evaluate(() => {
      const node = document.querySelector('[data-topic-id="fixture-137"] .article-body p:nth-of-type(36)');
      return node.getBoundingClientRect().top - document.getElementById('readerTopbar').getBoundingClientRect().bottom;
    });
    const storedBefore = await readStoredPosition(page, 'fixture-137');
    console.log('Stored position before reload:', JSON.stringify(storedBefore ? { topicId: storedBefore.value.topicId, anchorIndex: storedBefore.value.anchor?.index } : 'Debounced save pending; pagehide checkpoint will be exercised'));
    await page.reload();
    await page.locator('#readerScroll').waitFor({ state: 'visible' });
    await page.waitForTimeout(1000);
    const positionAfter = await page.evaluate(() => {
      const node = document.querySelector('[data-topic-id="fixture-137"] .article-body p:nth-of-type(36)');
      return node.getBoundingClientRect().top - document.getElementById('readerTopbar').getBoundingClientRect().bottom;
    });
    const storedAfter = await readStoredPosition(page, 'fixture-137');
    console.log('Stored position after reload:', JSON.stringify({ topicId: storedAfter?.value.topicId, anchorIndex: storedAfter?.value.anchor?.index }));
    await page.screenshot({ path: '/tmp/topic-katha-reader-resume-mobile.png', fullPage: true });
    assert.ok(Math.abs(positionAfter - positionBefore) < 100, `Saved passage drift: ${positionBefore} -> ${positionAfter}`);

    await page.goto(`${origin}/index.html`);
    await page.locator('.rt-text-button').waitFor();
    await page.locator('.rt-text-button').click();
    await page.waitForTimeout(450);
    const restartedTop = await page.evaluate(() => document.querySelector('[data-topic-id="fixture-137"] .article-title').getBoundingClientRect().top);
    assert.ok(restartedTop > -150 && restartedTop < 300, `Start-from-beginning restored the old deep position: ${restartedTop}`);

    await page.goto(`${origin}/index.html`);
    await page.locator('#tabShastra').click();
    await page.locator('.folder-card', { hasText: 'ભક્તચિંતામણિ' }).click();
    await page.locator('.topic-card', { hasText: 'પ્રકરણ ૧૩૭' }).click();
    await page.locator('#openTocSheetBtn').click();
    await page.locator('#tocList button[data-topic-id="fixture-144"]').click();
    await page.waitForTimeout(900);
    const targetTop = await page.evaluate(() => document.querySelector('[data-topic-id="fixture-144"] .article-title').getBoundingClientRect().top);
    assert.ok(targetTop > -150 && targetTop < 300, `Explicit TOC navigation was overridden by saved position: ${targetTop}`);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `Mobile page overflows horizontally: ${width}`);
    assert.deepEqual(forbidden, [], 'Every remote request should be served by an explicit fixture');
    assert.deepEqual(errors, [], 'Full app should not raise page errors');
    console.log(JSON.stringify({ passed: true, checks: ['Gujarati digit search', 'chapter match navigation', 'Escape closes search only', 'reading restoration after reload', 'start from beginning', 'TOC overrides saved reading position', 'mobile width'], firstCounter, positionBefore, positionAfter, restartedTop, targetTop }));
  } catch (error) {
    if (page) {
      console.error('Failure diagnostics:', JSON.stringify(await page.evaluate(() => ({ url: location.href, counter: document.querySelector('.rt-find-count')?.textContent, searchHidden: document.querySelector('#reader-tools-search-panel')?.hidden, readerHidden: document.querySelector('#readerScroll')?.hidden })).catch(() => ({}))));
      await page.screenshot({ path: '/tmp/topic-katha-reader-failure.png', fullPage: true }).catch(() => {});
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
