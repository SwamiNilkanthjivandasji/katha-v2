/* =========================================================
   ટોપિક કથા — Offline-First PWA & Android APK Reader
   ========================================================= */

import { createPersonalData } from './personal-data.js';
import { createReaderTools } from './reader-tools.js';
import { createStudyTools } from './study-tools.js';
import { createEditorTools } from './editor-tools.js';
import { createSourceSync, buildEditedTopic, topicFromFirestore } from './source-sync.js';

let personalData = null;
let readerTools = null;
let studyTools = null;
let editorTools = null;
let sourceSync = null;
let personalRefreshTimer = null;

const DB_NAME = 'topic-katha-db';
const DB_VERSION = 1;
const FIREBASE_API_KEY = 'REPLACE_WITH_TEST_FIREBASE_API_KEY';
const FIREBASE_PROJECT_ID = 'REPLACE_WITH_TEST_FIREBASE_PROJECT';
const AUTH_STORAGE_KEY = 'katha_firebase_auth';

// App State
const state = {
  topics: [],
  filteredTopics: [],
  activeTopicId: null,
  editingTopicId: null,
  activeSection: 'vishay',
  currentFolderPath: [],
  searchQuery: '',
  onlyBookmarks: false,
  bookmarks: new Set(),
  fontSize: 20,
  theme: 'sepia',
  kathaMode: false,
  wakeLock: null,
  deferredInstallPrompt: null,
  isSyncing: false,
  currentHeadings: [],
  activeHeadingId: '',
  readerChapterList: [],
  loadedChapters: [],
};

// DOM Elements
const el = {
  homeTopbar: document.getElementById('homeTopbar'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  syncNowBtn: document.getElementById('syncNowBtn'),
  installAppBtn: document.getElementById('installAppBtn'),
  fontDecreaseBtn: document.getElementById('fontDecreaseBtn'),
  fontIncreaseBtn: document.getElementById('fontIncreaseBtn'),
  kathaModeBtn: document.getElementById('kathaModeBtn'),
  themeToggleBtn: document.getElementById('themeToggleBtn'),
  readerThemeBtn: document.getElementById('readerThemeBtn'),
  newNoteBtn: document.getElementById('newNoteBtn'),

  loginView: document.getElementById('loginView'),
  loginForm: document.getElementById('loginForm'),
  loginEmailInput: document.getElementById('loginEmailInput'),
  loginPasswordInput: document.getElementById('loginPasswordInput'),
  loginError: document.getElementById('loginError'),
  loginSubmitBtn: document.getElementById('loginSubmitBtn'),

  homeView: document.getElementById('homeView'),
  tabVishay: document.getElementById('tabVishay'),
  tabShastra: document.getElementById('tabShastra'),
  searchInput: document.getElementById('searchInput'),
  clearSearchBtn: document.getElementById('clearSearchBtn'),
  bookmarkFilterBtn: document.getElementById('bookmarkFilterBtn'),
  topicCountLabel: document.getElementById('topicCountLabel'),
  lastSyncTime: document.getElementById('lastSyncTime'),
  topicsDirectory: document.getElementById('topicsDirectory'),

  readerScroll: document.getElementById('readerScroll'),
  editTopicBtn: document.getElementById('editTopicBtn'),
  articleBookmarkBtn: document.getElementById('articleBookmarkBtn'),
  readerSettingsWrap: document.getElementById('readerSettingsWrap'),
  readerSettingsBtn: document.getElementById('readerSettingsBtn'),
  readerSettingsMenu: document.getElementById('readerSettingsMenu'),
  kathaModeState: document.getElementById('kathaModeState'),
  readerThemeState: document.getElementById('readerThemeState'),
  chapterStrip: document.getElementById('chapterStrip'),

  articleView: document.getElementById('articleView'),
  chaptersContainer: document.getElementById('chaptersContainer'),
  nextChapterSentinel: document.getElementById('nextChapterSentinel'),
  articleEndOrnament: document.getElementById('articleEndOrnament'),

  openTocSheetBtn: document.getElementById('openTocSheetBtn'),

  tocSheetBackdrop: document.getElementById('tocSheetBackdrop'),
  tocSheet: document.getElementById('tocSheet'),
  tocSheetCount: document.getElementById('tocSheetCount'),
  closeTocSheetBtn: document.getElementById('closeTocSheetBtn'),
  tocList: document.getElementById('tocList'),

  noteModal: document.getElementById('noteModal'),
  noteModalTitle: document.getElementById('noteModalTitle'),
  noteForm: document.getElementById('noteForm'),
  closeNoteModalBtn: document.getElementById('closeNoteModalBtn'),
  noteTitleInput: document.getElementById('noteTitleInput'),
  noteContentInput: document.getElementById('noteContentInput'),
  downloadNoteBtn: document.getElementById('downloadNoteBtn'),
  toast: document.getElementById('toast'),
};

/* ---------------- IndexedDB Helpers ---------------- */
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('topics')) {
        db.createObjectStore('topics', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAllTopics() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('topics', 'readonly');
    const req = tx.objectStore('topics').getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbPutTopics(topics) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('topics', 'readwrite');
    const store = tx.objectStore('topics');
    for (const t of topics) {
      store.put(t);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDeleteMissingRemoteTopics(validRemoteIds) {
  const all = await dbGetAllTopics();
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('topics', 'readwrite');
    const store = tx.objectStore('topics');
    for (const t of all) {
      if (!t.isLocalDraft && !t.pendingSync && !t.conflict && !validRemoteIds.has(t.id)) {
        store.delete(t.id);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbGetMeta(key, fallback = null) {
  const db = await openDB();
  return new Promise((resolve) => {
    const tx = db.transaction('meta', 'readonly');
    const req = tx.objectStore('meta').get(key);
    req.onsuccess = () => resolve(req.result ? req.result.value : fallback);
    req.onerror = () => resolve(fallback);
  });
}

async function dbSetMeta(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDeleteTopic(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('topics', 'readwrite');
    tx.objectStore('topics').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function currentUserId() {
  const auth = getStoredAuth();
  if (auth?.uid) return auth.uid;
  try {
    const part = auth?.idToken?.split('.')[1];
    if (part) return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).sub || 'local';
  } catch { /* Old offline sessions still retain their local notes. */ }
  return 'local';
}

async function refreshPersonalCache() {
  if (!personalData) return;
  const uid = currentUserId();
  const drafts = personalData.entries('draft:').map(([, note]) => ({ ...note, isLocalDraft: true, ownerUid: uid }));
  if (drafts.length) await dbPutTopics(drafts);
  const validDraftIds = new Set(drafts.map(d => d.id));
  for (const topic of await dbGetAllTopics()) {
    if (topic.isLocalDraft && topic.ownerUid === uid && !validDraftIds.has(topic.id)) await dbDeleteTopic(topic.id);
  }
  state.bookmarks = new Set(personalData.entries('bookmark:')
    .filter(([, value]) => value === true || (value && value.value !== false))
    .map(([key, value]) => value?.topicId || key.slice('bookmark:'.length)));
  await loadTopicsFromDB();
  studyTools?.refresh();
  readerTools?.refresh();
}

function closeUpgradePanel() {
  return editorTools?.closePanel() || sourceSync?.closePanel() || studyTools?.closePanel() || personalData?.closePanel() || readerTools?.closePanel() || false;
}

/* ---------------- Toast ---------------- */
let toastTimer = null;
function showToast(message) {
  el.toast.textContent = message;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 2600);
}

/* ---------------- Gujarati Person & Village Name Highlighter ---------------- */
const GUJ_MATRAS = '[\\u0A81-\\u0A83\\u0ABE-\\u0ACC\\u0ACD]*';
const GUJ_SUFFIX = '(?:ને|ના|નો|ની|નું|નાં|થી|માં|એ|ઓ)?';
const GUJ_END = `${GUJ_MATRAS}${GUJ_SUFFIX}(?=$|[^\\u0A80-\\u0AFF])`;

const PLACE_REGEX = new RegExp(
  '(^|[^\\u0A80-\\u0AFF])(' +
    '(?:' +
      'ગઢપુર|ગઢડ|કંથકોટ|માણાવદર|ભુજ|ઝીંઝર|શિહોર|રામેશ્વર|તિરુપતિ|વેંકટાદ્રિ|' +
      'વડતાલ|લોયા|સારંગપુર|જુનાગઢ|જૂનાગઢ|અમદાવાદ|ધોલેરા|કાશી|વૃંદાવન|દ્વારકા|અયોધ્યા|' +
      'ભૂતપુરી|સિરપુર|બંગદેશ|ભાલપ્રદેશ|સોરઠ|કાઠિયાવાડ|' +
      '[\\u0A80-\\u0AFF]{2,}(?:પુર|પુરી|નગર|ગઢ|કોટ|વદર)|' +
      '[\\u0A80-\\u0AFF]{2,}\\s+ગામ' +
    ')' +
    GUJ_END +
  ')',
  'g'
);

const PERSON_REGEX = new RegExp(
  '(^|[^\\u0A80-\\u0AFF])(' +
    '(?:' +
      'શ્રીજીમહારાજ|શ્રીહરિ|મહારાજ|' +
      'નીલકંઠ\\s+વર્ણી|નીલકંઠ\\s+બ્રહ્મચારી|' +
      'સ્વામિનારાયણ|પુરુષોત્તમ\\s+નારાયણ|બાલાજી\\s+ભગવાન|' +
      '[\\u0A80-\\u0AFF]{2,}\\s+(?:ભક્ત|ભગત|સ્વામી|મહારાજ|ભટ્ટ|દવે|પટેલ|શાહ|શર્મા|દાસ)|' +
      '[\\u0A80-\\u0AFF]{2,}(?:ભક્ત|ભગત|સ્વામી|ભાઈ|બહેન|દાસ)|' +
      'સેવકરામ|મંથરા|શકુનિ|પિબેક|દશરથ|કચર|માવા|ખોડા' +
    ')' +
    GUJ_END +
  ')',
  'g'
);

function highlightEntitiesInText(escapedText) {
  let out = escapedText;
  // Explicit markers if authored: [[@Person]] or [[#Place]]
  out = out.replace(/\[\[@([^\]]+)\]\]/g, '<span class="name-person">$1</span>');
  out = out.replace(/\[\[#([^\]]+)\]\]/g, '<span class="name-place">$1</span>');

  // Split by HTML tags so we never replace inside tags
  const parts = out.split(/(<[^>]+>)/g);
  return parts
    .map((part) => {
      if (part.startsWith('<')) return part;
      const res = part.replace(PLACE_REGEX, '$1<span class="name-place">$2</span>');
      const subParts = res.split(/(<span[^>]*>.*?<\/span>)/g);
      return subParts
        .map((sp) => {
          if (sp.startsWith('<span')) return sp;
          return sp.replace(PERSON_REGEX, '$1<span class="name-person">$2</span>');
        })
        .join('');
    })
    .join('');
}

/* ---------------- Frontmatter & Markdown Parser ---------------- */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseFrontmatter(raw) {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { meta: {}, body: normalized };
  }
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx === -1) {
    return { meta: {}, body: normalized };
  }
  const yamlBlock = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5);
  const meta = {};
  for (const line of yamlBlock.split('\n')) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val
        .slice(1, -1)
        .split(',')
        .map((s) => s.trim().replace(/^["']|["']$/g, ''))
        .filter(Boolean);
    } else {
      meta[key] = val.replace(/^["']|["']$/g, '');
    }
  }
  return { meta, body };
}

function formatInlineMarkdown(text, highlightNames = true) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  if (highlightNames) {
    out = highlightEntitiesInText(out);
  }
  return out;
}

function renderMarkdown(mdText, idPrefix = 'sec') {
  const lines = mdText.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const headings = [];
  let inList = null;
  let quoteLines = [];
  let quoteType = 'shastra';
  let paragraphBuffer = [];

  const flushParagraph = () => {
    if (paragraphBuffer.length > 0) {
      const joined = paragraphBuffer
        .map((ln) => {
          const hardBreak = /  $/.test(ln);
          const clean = formatInlineMarkdown(ln.trim(), true);
          return hardBreak ? `${clean}<br />` : `${clean} `;
        })
        .join('')
        .trim();
      html.push(`<p>${joined}</p>`);
      paragraphBuffer = [];
    }
  };

  const closeList = () => {
    if (inList) {
      html.push(`</${inList}>`);
      inList = null;
    }
  };

  const isColophonText = (txt) => /^[*_\s]*[ઈઇ]તિ\s*શ્રી/u.test(txt.trim());

  const closeQuote = () => {
    if (quoteLines.length > 0) {
      const rawJoined = quoteLines.join(' ').trim();
      const inner = quoteLines
        .map((q) => formatInlineMarkdown(q, false))
        .join('<br />');
      if (isColophonText(rawJoined)) {
        html.push(`<div class="colophon-note">${inner}</div>`);
      } else if (quoteType === 'kirtan') {
        html.push(`<blockquote class="kirtan-quote"><p>${inner}</p></blockquote>`);
      } else {
        html.push(`<blockquote><p>${inner}</p></blockquote>`);
      }
      quoteLines = [];
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushParagraph();
      closeList();
      closeQuote();
      continue;
    }

    if (/^[-*_]{3,}$/.test(line)) {
      flushParagraph();
      closeList();
      closeQuote();
      html.push('<hr />');
      continue;
    }

    const headingMatch = line.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushParagraph();
      closeList();
      closeQuote();
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      const id = `${idPrefix}-${headings.length + 1}`;
      headings.push({ level, text, id });
      html.push(`<h${level} id="${id}">${formatInlineMarkdown(text, false)}</h${level}>`);
      continue;
    }

    const ragaMatch = line.match(/^>>\s*(.+?)\s*>>$/);
    if (ragaMatch) {
      flushParagraph();
      closeList();
      closeQuote();
      html.push(
        `<div class="raga-wrap"><span class="raga-badge">${formatInlineMarkdown(ragaMatch[1].trim(), false)}</span></div>`
      );
      continue;
    }

    if (line.startsWith('>>')) {
      flushParagraph();
      closeList();
      if (quoteLines.length > 0 && quoteType !== 'kirtan') closeQuote();
      quoteType = 'kirtan';
      const quoteText = line.replace(/^>>\s?/, '').trim();
      if (quoteText) quoteLines.push(quoteText);
      continue;
    }

    if (line.startsWith('>')) {
      flushParagraph();
      closeList();
      if (quoteLines.length > 0 && quoteType !== 'shastra') closeQuote();
      quoteType = 'shastra';
      const quoteText = line.replace(/^>\s?/, '').trim();
      if (quoteText) quoteLines.push(quoteText);
      continue;
    } else {
      closeQuote();
    }

    const ulMatch = line.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      flushParagraph();
      if (inList !== 'ul') {
        closeList();
        html.push('<ul>');
        inList = 'ul';
      }
      html.push(`<li>${formatInlineMarkdown(ulMatch[1], true)}</li>`);
      continue;
    }

    const olMatch = line.match(/^\d+[.)]\s+(.+)$/);
    if (olMatch) {
      flushParagraph();
      if (inList !== 'ol') {
        closeList();
        html.push('<ol>');
        inList = 'ol';
      }
      html.push(`<li>${formatInlineMarkdown(olMatch[1], true)}</li>`);
      continue;
    }

    closeList();
    paragraphBuffer.push(rawLine);
  }

  flushParagraph();
  closeList();
  closeQuote();

  return { html: html.join('\n'), headings };
}

/* ---------------- Firebase Auth & Firestore Sync Engine ---------------- */
function getStoredAuth() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveStoredAuth(auth) {
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
}

function clearStoredAuth() {
  localStorage.removeItem(AUTH_STORAGE_KEY);
}

async function signInWithEmailPassword(email, password) {
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error?.message || 'LOGIN_FAILED');
  }
  const auth = {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000,
    email: data.email,
    uid: data.localId,
  };
  saveStoredAuth(auth);
  return auth;
}

async function getValidIdToken() {
  const auth = getStoredAuth();
  if (!auth?.refreshToken) return null;
  if (auth.idToken && Date.now() < (auth.expiresAt || 0) - 60000) {
    return auth.idToken;
  }
  const url = `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`,
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) {
      clearStoredAuth();
      showLoginScreen();
    }
    throw new Error('TOKEN_REFRESH_FAILED');
  }
  const data = await res.json();
  const updated = {
    ...auth,
    idToken: data.id_token,
    uid: data.user_id || auth.uid,
    refreshToken: data.refresh_token || auth.refreshToken,
    expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
  };
  saveStoredAuth(updated);
  return updated.idToken;
}

function updateConnectionUI() {
  const online = navigator.onLine;
  el.statusDot.className = 'status-dot';
  if (state.isSyncing) {
    el.statusDot.classList.add('syncing');
    el.statusText.textContent = 'સિંક થઈ રહ્યું છે...';
  } else if (online) {
    el.statusText.textContent = 'ઓનલાઇન';
  } else {
    el.statusDot.classList.add('offline');
    el.statusText.textContent = 'ઓફલાઇન';
  }
}

function readFsStr(fields, key, fallback = '') {
  return fields?.[key]?.stringValue ?? fallback;
}

async function listFirestoreKathaMeta(idToken) {
  const docs = [];
  let pageToken = '';
  const base = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/kathas`;

  do {
    const params = new URLSearchParams({ pageSize: '300' });
    params.append('mask.fieldPaths', 'title');
    params.append('mask.fieldPaths', 'section');
    params.append('mask.fieldPaths', 'folderPath');
    params.append('mask.fieldPaths', 'format');
    params.append('mask.fieldPaths', 'updatedAt');
    if (pageToken) params.set('pageToken', pageToken);

    const res = await fetch(`${base}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data.documents)) {
      docs.push(...data.documents);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return docs;
}

async function fetchFirestoreKathaDoc(docName, idToken) {
  const res = await fetch(`https://firestore.googleapis.com/v1/${docName}`, {
    headers: { Authorization: `Bearer ${idToken}` },
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`કથા ડાઉનલોડ થઈ નથી (${res.status})`);
  return res.json();
}

async function patchFirestoreKathaDoc(topic, idToken) {
  return sourceSync.patch(topic, idToken);
}

async function pushPendingEdits(idToken) {
  return sourceSync.pushPending(idToken);
}

async function syncTopics(manual = false) {
  if (state.isSyncing || !getStoredAuth()) return;
  if (!navigator.onLine) {
    updateConnectionUI();
    if (manual) showToast('ઇન્ટરનેટ નથી — આ ઉપકરણમાં સાચવેલી કથાઓ ઉપલબ્ધ છે.');
    return;
  }
  state.isSyncing = true;
  updateConnectionUI();
  swRegistration?.update().catch(() => {});
  let sourceMessage = '';
  try {
    const idToken = await getValidIdToken();
    if (!idToken) return;
    const pushed = await pushPendingEdits(idToken);
    const remoteMetaDocs = await listFirestoreKathaMeta(idToken);
    const existingTopics = await dbGetAllTopics();
    const existingMap = new Map(existingTopics.map(t => [t.id, t]));
    const toFetch = [];
    const validRemoteIds = new Set();
    for (const doc of remoteMetaDocs) {
      const docId = doc.name.split('/').pop();
      validRemoteIds.add(docId);
      const existing = existingMap.get(docId);
      if (existing?.pendingSync || existing?.conflict) continue;
      if (!existing || !existing.content || !existing.remoteUpdateTime ||
          (doc.updateTime && existing.remoteUpdateTime !== doc.updateTime) ||
          existing.updatedAt !== readFsStr(doc.fields || {}, 'updatedAt')) toFetch.push(doc.name);
    }
    const toSave = [];
    let downloadFailures = 0;
    for (let i = 0; i < toFetch.length; i += 10) {
      const results = await Promise.allSettled(toFetch.slice(i, i + 10).map(name => fetchFirestoreKathaDoc(name, idToken)));
      for (const result of results) {
        if (result.status !== 'fulfilled') { downloadFailures++; continue; }
        const topic = topicFromFirestore(result.value);
        const previous = existingMap.get(topic.id);
        if (previous && (previous.content !== topic.content || previous.title !== topic.title)) {
          await sourceSync.remember(previous, 'સિંક પહેલાંની આવૃત્તિ');
        }
        toSave.push(topic);
      }
    }
    // Re-read after network requests so text edited while syncing cannot be lost.
    const currentMap = new Map((await dbGetAllTopics()).map(t => [t.id, t]));
    const safeToSave = toSave.filter(t => !currentMap.get(t.id)?.pendingSync && !currentMap.get(t.id)?.conflict);
    if (safeToSave.length) await dbPutTopics(safeToSave);
    await dbDeleteMissingRemoteTopics(validRemoteIds);
    const pendingCount = (await dbGetAllTopics()).filter(t => !t.isLocalDraft && (t.pendingSync || t.conflict)).length;
    if (!downloadFailures && !pendingCount) {
      const nowStr = new Date().toLocaleString('gu-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      await dbSetMeta('lastSync', nowStr);
      el.lastSyncTime.textContent = `છેલ્લું સંપૂર્ણ સિંક: ${nowStr}`;
    } else {
      el.lastSyncTime.textContent = `ડાઉનલોડ બાકી: ${downloadFailures} · સુધારા બાકી: ${pendingCount}`;
    }
    await loadTopicsFromDB();
    sourceMessage = downloadFailures || pendingCount
      ? `સિંક અધૂરું છે: ${downloadFailures} ડાઉનલોડ, ${pendingCount} સુધારા બાકી. વિગતો માટે “કથાના સુધારા” જુઓ.`
      : 'કથાઓ આ ઉપકરણમાં અપડેટ છે.';
    if (manual || safeToSave.length || pushed.saved || pendingCount || downloadFailures) showToast(sourceMessage);
  } catch (error) {
    console.warn('Katha sync incomplete:', error.message);
    sourceMessage = 'સિંક પૂર્ણ થયું નથી. આ ઉપકરણનું લખાણ સાચવેલું છે; ફરી સિંક કરો.';
    if (manual) showToast(sourceMessage);
  } finally {
    try {
      if (getStoredAuth() && navigator.onLine) await personalData?.sync();
      await refreshPersonalCache();
      await sourceSync?.refreshStatus();
    } catch (error) { console.warn('Personal sync deferred:', error.message); }
    state.isSyncing = false;
    updateConnectionUI();
  }
}

function showLoginScreen() {
  el.loginView.hidden = false;
  el.homeView.hidden = true;
  el.readerScroll.hidden = true;
  el.syncNowBtn.hidden = true;
}

function hideLoginScreen() {
  el.loginView.hidden = true;
  el.homeView.hidden = false;
  el.syncNowBtn.hidden = false;
}

/* ---------------- Rendering Main Screen & Reader ---------------- */
async function loadTopicsFromDB() {
  const all = await dbGetAllTopics();
  all.sort((a, b) => a.title.localeCompare(b.title, 'gu', { numeric: true }));
  state.topics = all.filter(t => !t.isLocalDraft || t.ownerUid === currentUserId() || (!personalData && !t.ownerUid));
  applyFilters();

  if (state.activeTopicId) {
    const current = state.topics.find((t) => t.id === state.activeTopicId);
    if (current) renderArticle(current, false);
  }
}

function applySectionUI(section) {
  state.activeSection = section;
  el.tabVishay.classList.toggle('active', section === 'vishay');
  el.tabVishay.setAttribute('aria-selected', String(section === 'vishay'));
  el.tabShastra.classList.toggle('active', section === 'shastra');
  el.tabShastra.setAttribute('aria-selected', String(section === 'shastra'));
}

function restoreHomeNavigation(section, folderPath = []) {
  const sectionChanged = state.activeSection !== section;
  applySectionUI(section);
  state.currentFolderPath = folderPath;
  if (sectionChanged) {
    applyFilters();
  } else {
    renderTopicsDirectory();
  }
}

function setActiveSection(section, fromPopState = false) {
  const prevSection = state.activeSection;
  applySectionUI(section);
  state.currentFolderPath = [];
  applyFilters();

  if (!fromPopState && section !== prevSection) {
    if (section === 'shastra') {
      history.pushState(
        { view: 'home', section: 'shastra', folderPath: [] },
        '',
        location.pathname + location.search
      );
    } else {
      history.replaceState(
        { view: 'home', section: 'vishay', folderPath: [] },
        '',
        location.pathname + location.search
      );
    }
  }
}

function getTopicFolderParts(topic) {
  if (topic.folderPath) {
    return topic.folderPath.split('/').filter(Boolean);
  }
  if (!topic.path) return [];
  const clean = topic.path.replace(/^\.\//, '');
  const parts = clean.split('/');
  if (parts.length <= 2) return [];
  return parts.slice(1, -1);
}

function applyFilters() {
  if (readerTools) {
    state.filteredTopics = readerTools.searchTopics(state.topics, state.searchQuery,
      state.activeSection, state.onlyBookmarks, state.bookmarks);
    renderTopicsDirectory();
    readerTools.refresh();
    return;
  }
  const q = state.searchQuery.trim().toLowerCase();
  state.filteredTopics = state.topics.filter((t) => {
    const sec = t.section || 'vishay';
    if (sec !== state.activeSection) {
      return false;
    }
    if (state.onlyBookmarks && !state.bookmarks.has(t.id)) {
      return false;
    }
    if (!q) return true;
    const haystack = `${t.title} ${t.content}`.toLowerCase();
    return haystack.includes(q);
  });

  renderTopicsDirectory();
}

function renderTopicsDirectory() {
  const q = state.searchQuery.trim();
  const isFlatSearch = Boolean(q || state.onlyBookmarks);

  el.topicsDirectory.innerHTML = '';

  if (isFlatSearch) {
    el.topicCountLabel.textContent = `કુલ ${state.filteredTopics.length} કથા`;
    if (state.filteredTopics.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-list';
      empty.textContent = 'કોઈ કથા મળી નથી. શોધ બદલીને જુઓ.';
      el.topicsDirectory.appendChild(empty);
      return;
    }
    for (const topic of state.filteredTopics) {
      el.topicsDirectory.appendChild(createTopicCard(topic));
    }
    return;
  }

  // Folder + File browsing at state.currentFolderPath
  const depth = state.currentFolderPath.length;
  const subFolderCounts = new Map();
  const currentFiles = [];

  for (const topic of state.filteredTopics) {
    const parts = getTopicFolderParts(topic);
    const matchesPrefix = state.currentFolderPath.every((seg, i) => parts[i] === seg);
    if (!matchesPrefix) continue;

    if (parts.length === depth) {
      currentFiles.push(topic);
    } else if (parts.length > depth) {
      const nextFolder = parts[depth];
      subFolderCounts.set(nextFolder, (subFolderCounts.get(nextFolder) || 0) + 1);
    }
  }

  const sortedFolders = [...subFolderCounts.keys()].sort((a, b) => a.localeCompare(b, 'gu', { numeric: true }));
  el.topicCountLabel.textContent =
    sortedFolders.length > 0
      ? `${sortedFolders.length} ફોલ્ડર • ${currentFiles.length} કથા`
      : `કુલ ${currentFiles.length} કથા`;

  if (sortedFolders.length === 0 && currentFiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-list';
    empty.textContent = 'આ વિભાગમાં હજી કોઈ કથા ઉમેરેલી નથી.';
    el.topicsDirectory.appendChild(empty);
    return;
  }

  for (const folderName of sortedFolders) {
    const count = subFolderCounts.get(folderName);
    const fCard = document.createElement('button');
    fCard.className = 'folder-card';
    fCard.innerHTML = `
      <div class="folder-card-left">
        <span class="folder-card-icon" aria-hidden="true">📁</span>
        <div>
          <div class="folder-card-name">${escapeHtml(folderName)}</div>
          <div class="folder-card-count">${count} કથા</div>
        </div>
      </div>
      <span class="folder-card-arrow" aria-hidden="true">›</span>
    `;
    fCard.addEventListener('click', () => {
      state.currentFolderPath.push(folderName);
      history.pushState(
        { view: 'home', section: state.activeSection, folderPath: [...state.currentFolderPath] },
        '',
        location.pathname + location.search
      );
      renderTopicsDirectory();
    });
    el.topicsDirectory.appendChild(fCard);
  }

  for (const topic of currentFiles) {
    el.topicsDirectory.appendChild(createTopicCard(topic));
  }
}

function createTopicCard(topic) {
  const card = document.createElement('button');
  card.className = 'topic-card';
  const isStarred = state.bookmarks.has(topic.id);
  const plainExcerpt = topic.content.replace(/[#>*`\-]/g, '').trim().slice(0, 105);

  card.innerHTML = `
    <div class="topic-card-header">
      <div class="topic-card-title">${escapeHtml(topic.title)}</div>
      ${isStarred ? '<span class="topic-card-star" title="બુકમાર્ક">★</span>' : ''}
    </div>
    <div class="topic-card-excerpt">${escapeHtml(plainExcerpt)}...</div>
  `;

  card.addEventListener('click', () => openTopic(topic.id));
  readerTools?.decorateCard(card, topic, state.searchQuery);
  return card;
}

function closeReaderSettingsMenu() {
  if (!el.readerSettingsMenu || el.readerSettingsMenu.hidden) return;
  el.readerSettingsMenu.hidden = true;
  el.readerSettingsBtn.setAttribute('aria-expanded', 'false');
}

function showHomeScreen(fromPopState = false) {
  readerTools?.beforeOpen();
  if (!fromPopState && history.state?.view === 'reader') {
    history.back();
    return;
  }
  closeTocSheet();
  closeReaderSettingsMenu();
  state.activeTopicId = null;
  state.loadedChapters = [];
  if (!fromPopState && location.hash) {
    history.replaceState(null, '', location.pathname + location.search);
  }
  el.homeTopbar.hidden = false;
  el.homeView.hidden = false;
  el.readerScroll.hidden = true;
  readerTools?.onHome();

  if (state.kathaMode) {
    toggleKathaMode();
  }
}

function openTopic(topicId, fromPopState = false) {
  const topic = state.topics.find((t) => t.id === topicId);
  if (!topic) return;
  readerTools?.beforeOpen();
  const wasOnHome = !state.activeTopicId;
  state.activeTopicId = topicId;
  if (!fromPopState) {
    if (wasOnHome) {
      history.pushState({ view: 'reader', topicId }, '', `#${encodeURIComponent(topicId)}`);
    } else {
      history.replaceState({ view: 'reader', topicId }, '', `#${encodeURIComponent(topicId)}`);
    }
  }

  el.homeTopbar.hidden = true;
  el.homeView.hidden = true;
  el.readerScroll.hidden = false;

  renderArticle(topic, true);
}

function getReaderChapterList(currentTopic) {
  let list = [];
  if (state.currentFolderPath.length > 0) {
    list = state.topics.filter((t) => {
      if ((t.section || 'vishay') !== state.activeSection) return false;
      const parts = getTopicFolderParts(t);
      return (
        parts.length === state.currentFolderPath.length &&
        state.currentFolderPath.every((seg, i) => parts[i] === seg)
      );
    });
    list.sort((a, b) => a.title.localeCompare(b.title, 'gu', { numeric: true }));
  } else {
    list = [...state.filteredTopics];
  }
  if (!list.some((t) => t.id === currentTopic.id)) {
    list = [currentTopic];
  }
  return list;
}

function updateReaderBookmarkButton(topicId) {
  const isBookmarked = state.bookmarks.has(topicId);
  el.articleBookmarkBtn.setAttribute('aria-pressed', String(isBookmarked));
  el.articleBookmarkBtn.textContent = isBookmarked ? '★' : '☆';
}

function buildChapterBlock(topic, listIndex) {
  const sectionEl = document.createElement('section');
  sectionEl.className = 'chapter-block';
  sectionEl.dataset.topicId = topic.id;

  const headerEl = document.createElement('header');
  headerEl.className = 'article-header';
  const titleId = `ch-${listIndex}-title`;
  headerEl.innerHTML = `
    <div class="article-ornament" aria-hidden="true">🪷</div>
    <h1 class="article-title" id="${titleId}">${escapeHtml(topic.title)}</h1>
  `;

  const bodyEl = document.createElement('div');
  bodyEl.className = 'article-body';

  let headings = [];
  if (topic.format === '.txt') {
    bodyEl.innerHTML = `<div class="txt-plain">${escapeHtml(topic.content)}</div>`;
  } else {
    const rendered = renderMarkdown(topic.content, `ch-${listIndex}-sec`);
    bodyEl.innerHTML = rendered.html;
    headings = rendered.headings;
  }

  sectionEl.appendChild(headerEl);
  sectionEl.appendChild(bodyEl);

  return {
    index: listIndex,
    topic,
    titleId,
    sectionEl,
    headings: headings.map((h) => ({ ...h, topicId: topic.id, topicTitle: topic.title })),
  };
}

function rebuildReaderHeadingsAndToc() {
  state.currentHeadings = state.loadedChapters.flatMap((ch) => ch.headings);
  renderTocSheetList();
}

function refreshChapterNavControls() {
  const lastIdx = state.loadedChapters[state.loadedChapters.length - 1]?.index ?? 0;

  if (lastIdx < state.readerChapterList.length - 1) {
    el.nextChapterSentinel.hidden = false;
    el.articleEndOrnament.hidden = true;
  } else {
    el.nextChapterSentinel.hidden = true;
    el.articleEndOrnament.hidden = false;
  }
}

let isAppendingChapter = false;

function loadAdjacentChapter(direction) {
  if (state.loadedChapters.length === 0 || isAppendingChapter) return;
  isAppendingChapter = true;
  try {
    if (direction === -1) {
      const firstIdx = state.loadedChapters[0].index;
      if (firstIdx <= 0) return;
      const prevIdx = firstIdx - 1;
      const prevTopic = state.readerChapterList[prevIdx];
      const prevScrollHeight = el.readerScroll.scrollHeight;
      const prevScrollTop = el.readerScroll.scrollTop;

      const block = buildChapterBlock(prevTopic, prevIdx);
      el.chaptersContainer.prepend(block.sectionEl);
      state.loadedChapters.unshift(block);

      // Keep viewport anchored to the same reading position after prepending above
      const prevBehavior = el.readerScroll.style.scrollBehavior;
      el.readerScroll.style.scrollBehavior = 'auto';
      el.readerScroll.scrollTop = prevScrollTop + (el.readerScroll.scrollHeight - prevScrollHeight);
      el.readerScroll.style.scrollBehavior = prevBehavior;
    } else if (direction === 1) {
      const lastIdx = state.loadedChapters[state.loadedChapters.length - 1].index;
      if (lastIdx >= state.readerChapterList.length - 1) return;
      const nextIdx = lastIdx + 1;
      const nextTopic = state.readerChapterList[nextIdx];
      const block = buildChapterBlock(nextTopic, nextIdx);
      el.chaptersContainer.appendChild(block.sectionEl);
      state.loadedChapters.push(block);
    }

    refreshChapterNavControls();
    rebuildReaderHeadingsAndToc();
    studyTools?.afterRender();
    readerTools?.afterRender(state.topics.find(t => t.id === state.activeTopicId), { restore: false });
  } finally {
    isAppendingChapter = false;
  }
}

function extractMarkdownHeadings(mdText, idPrefix) {
  const headings = [];
  for (const rawLine of mdText.replace(/\r\n/g, '\n').split('\n')) {
    const m = rawLine.trim().match(/^(#{1,3})\s+(.+)$/);
    if (m) {
      headings.push({
        level: m[1].length,
        text: m[2].trim(),
        id: `${idPrefix}-${headings.length + 1}`,
      });
    }
  }
  return headings;
}

function renderChapterStrip() {
  if (!el.chapterStrip) return;
  if (state.readerChapterList.length <= 1) {
    el.chapterStrip.hidden = true;
    el.chapterStrip.innerHTML = '';
    return;
  }
  el.chapterStrip.hidden = false;
  el.chapterStrip.innerHTML = '';

  for (const topic of state.readerChapterList) {
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = `chapter-strip-pill${topic.id === state.activeTopicId ? ' active' : ''}`;
    pill.dataset.topicId = topic.id;
    pill.textContent = topic.title;
    pill.addEventListener('click', () => navigateToChapter(topic.id));
    el.chapterStrip.appendChild(pill);
  }
  updateChapterStripHighlight(false);
}

function updateChapterStripHighlight(smooth = true) {
  if (!el.chapterStrip || el.chapterStrip.hidden) return;
  let activePill = null;
  for (const pill of el.chapterStrip.querySelectorAll('.chapter-strip-pill')) {
    const isActive = pill.dataset.topicId === state.activeTopicId;
    pill.classList.toggle('active', isActive);
    if (isActive) activePill = pill;
  }
  if (activePill) {
    activePill.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: smooth ? 'smooth' : 'auto',
    });
  }
}

function navigateToChapter(topicId, targetElementId = null) {
  const loaded = state.loadedChapters.find((ch) => ch.topic.id === topicId);
  if (loaded) {
    const elToScroll = targetElementId ? document.getElementById(targetElementId) : loaded.sectionEl;
    if (elToScroll) {
      elToScroll.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    return;
  }
  readerTools?.suppressRestore(topicId);
  openTopic(topicId);
  if (targetElementId) {
    requestAnimationFrame(() => {
      const target = document.getElementById(targetElementId);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

let allowAutoPrepend = false;

function renderArticle(topic, scrollToTop = true) {
  if (!scrollToTop) readerTools?.beforeOpen();
  allowAutoPrepend = false;
  state.readerChapterList = getReaderChapterList(topic);
  const startIdx = Math.max(
    0,
    state.readerChapterList.findIndex((t) => t.id === topic.id)
  );

  el.chaptersContainer.innerHTML = '';
  state.loadedChapters = [];

  const preStart = Math.max(0, startIdx - 1);
  const postEnd = Math.min(state.readerChapterList.length - 1, startIdx + 1);
  let targetBlock = null;

  for (let i = preStart; i <= postEnd; i++) {
    const chTopic = state.readerChapterList[i];
    const block = buildChapterBlock(chTopic, i);
    el.chaptersContainer.appendChild(block.sectionEl);
    state.loadedChapters.push(block);
    if (i === startIdx) targetBlock = block;
  }

  updateReaderBookmarkButton(topic.id);
  renderChapterStrip();
  refreshChapterNavControls();
  rebuildReaderHeadingsAndToc();

  if (scrollToTop && targetBlock) {
    const prevBehavior = el.readerScroll.style.scrollBehavior;
    el.readerScroll.style.scrollBehavior = 'auto';
    if (startIdx === 0) {
      el.readerScroll.scrollTop = 0;
    } else {
      const topbarEl = document.getElementById('readerTopbar');
      const offset = (topbarEl ? topbarEl.offsetHeight : 0) + 6;
      el.readerScroll.scrollTop = Math.max(0, targetBlock.sectionEl.offsetTop - offset);
    }
    el.readerScroll.style.scrollBehavior = prevBehavior;
  }

  requestAnimationFrame(() => {
    allowAutoPrepend = true;
  });
  studyTools?.afterRender();
  readerTools?.afterRender(topic, { restore: true });
}

/* ---------------- Swipe Left / Right for Next / Previous ---------------- */
function navigateAdjacentTopic(direction) {
  if (!state.activeTopicId || state.readerChapterList.length < 2) return;
  const idx = state.readerChapterList.findIndex((t) => t.id === state.activeTopicId);
  if (idx === -1) return;
  const targetIdx = idx + direction;
  if (targetIdx < 0) {
    showToast('આ પહેલો ટોપિક છે');
    return;
  }
  if (targetIdx >= state.readerChapterList.length) {
    showToast('આ છેલ્લો ટોપિક છે');
    return;
  }
  const nextTopic = state.readerChapterList[targetIdx];
  openTopic(nextTopic.id);
  showToast(nextTopic.title);
}

function setupSwipeNavigation() {
  let startX = 0;
  let startY = 0;
  let tracking = false;

  el.readerScroll.addEventListener(
    'touchstart',
    (e) => {
      if (
        e.touches.length !== 1 ||
        !el.tocSheet.hidden ||
        e.target.closest?.('#readerTopbar')
      ) {
        tracking = false;
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
    },
    { passive: true }
  );

  el.readerScroll.addEventListener(
    'touchend',
    (e) => {
      if (!tracking || e.changedTouches.length !== 1) return;
      tracking = false;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;

      if (Math.abs(dx) > 75 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        if (dx < 0) {
          navigateAdjacentTopic(1); // Swipe left -> Next
        } else {
          navigateAdjacentTopic(-1); // Swipe right -> Previous
        }
      }
    },
    { passive: true }
  );
}

/* ---------------- Sidebar Drawer: વિષયસૂચિ ---------------- */
function renderTocSheetList() {
  const chapters = state.readerChapterList.length > 0
    ? state.readerChapterList
    : state.loadedChapters.map((c) => c.topic);
  const multiChapter = chapters.length > 1;
  el.tocList.innerHTML = '';

  let totalHeadings = 0;

  for (let i = 0; i < chapters.length; i++) {
    const chTopic = chapters[i];
    const titleId = `ch-${i}-title`;
    const chHeadings =
      chTopic.format === '.txt'
        ? []
        : extractMarkdownHeadings(chTopic.content, `ch-${i}-sec`);
    totalHeadings += chHeadings.length;

    const isCurrentChapter = chTopic.id === state.activeTopicId;

    if (multiChapter) {
      const groupLi = document.createElement('li');
      groupLi.className = 'toc-chapter-group';

      const row = document.createElement('div');
      row.className = 'toc-chapter-row';

      const chBtn = document.createElement('button');
      chBtn.type = 'button';
      chBtn.className = `toc-item-btn level-1${isCurrentChapter ? ' active' : ''}`;
      chBtn.dataset.headingId = titleId;
      chBtn.dataset.topicId = chTopic.id;
      chBtn.innerHTML = `<span class="toc-item-bullet">🪷</span><span>${escapeHtml(chTopic.title)}</span>`;
      chBtn.addEventListener('click', () => {
        closeTocSheet();
        navigateToChapter(chTopic.id, titleId);
      });
      row.appendChild(chBtn);

      let subUl = null;
      if (chHeadings.length > 0) {
        subUl = document.createElement('ul');
        subUl.className = 'toc-sublist';
        subUl.hidden = !isCurrentChapter;

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'toc-chapter-toggle';
        toggleBtn.setAttribute('aria-expanded', String(isCurrentChapter));
        toggleBtn.setAttribute('aria-label', `${chTopic.title} ના મુદ્દા`);
        toggleBtn.textContent = isCurrentChapter ? '▾' : '▸';
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const willOpen = subUl.hidden;
          subUl.hidden = !willOpen;
          toggleBtn.textContent = willOpen ? '▾' : '▸';
          toggleBtn.setAttribute('aria-expanded', String(willOpen));
        });
        row.appendChild(toggleBtn);
      }

      groupLi.appendChild(row);

      if (subUl) {
        for (const h of chHeadings) {
          const subLi = document.createElement('li');
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `toc-item-btn level-${h.level}${state.activeHeadingId === h.id ? ' active' : ''}`;
          btn.dataset.headingId = h.id;
          const icon = h.level <= 2 ? '🪔' : '•';
          btn.innerHTML = `<span class="toc-item-bullet">${icon}</span><span>${escapeHtml(h.text)}</span>`;
          btn.addEventListener('click', () => {
            closeTocSheet();
            navigateToChapter(chTopic.id, h.id);
          });
          subLi.appendChild(btn);
          subUl.appendChild(subLi);
        }
        groupLi.appendChild(subUl);
      }

      el.tocList.appendChild(groupLi);
    } else {
      for (const h of chHeadings) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `toc-item-btn level-${h.level}${state.activeHeadingId === h.id ? ' active' : ''}`;
        btn.dataset.headingId = h.id;
        const icon = h.level <= 2 ? '🪔' : '•';
        btn.innerHTML = `<span class="toc-item-bullet">${icon}</span><span>${escapeHtml(h.text)}</span>`;
        btn.addEventListener('click', () => {
          closeTocSheet();
          navigateToChapter(chTopic.id, h.id);
        });
        li.appendChild(btn);
        el.tocList.appendChild(li);
      }
    }
  }

  if (totalHeadings === 0 && !multiChapter) {
    el.tocSheetCount.textContent = '૦ મુદ્દા';
    const empty = document.createElement('li');
    empty.className = 'toc-chapter-label';
    empty.textContent = 'આ કથામાં કોઈ પેટા-મુદ્દા નથી';
    el.tocList.appendChild(empty);
  } else {
    el.tocSheetCount.textContent = multiChapter
      ? `${chapters.length} પ્રકરણ • ${totalHeadings} મુદ્દા`
      : `${totalHeadings} મુદ્દા`;
  }
}

let tocCloseTimer = null;

function openTocSheet() {
  closeReaderSettingsMenu();
  clearTimeout(tocCloseTimer);
  renderTocSheetList();
  updateActiveHeadingHighlight();
  el.tocSheet.style.transform = '';
  el.tocSheet.classList.remove('dragging');
  el.tocSheetBackdrop.hidden = false;
  el.tocSheet.hidden = false;
  // Force reflow so CSS transition animates smoothly from translateX(-100%) -> 0
  void el.tocSheet.offsetHeight;
  el.tocSheetBackdrop.classList.add('open');
  el.tocSheet.classList.add('open');
  el.openTocSheetBtn.setAttribute('aria-expanded', 'true');

  const activeItem = el.tocList.querySelector('.toc-item-btn.active');
  if (activeItem) {
    activeItem.scrollIntoView({ block: 'center', behavior: 'auto' });
  }
}

function closeTocSheet() {
  if (el.tocSheet.hidden) return;
  clearTimeout(tocCloseTimer);
  el.tocSheet.classList.remove('dragging', 'open');
  el.tocSheet.style.transform = '';
  el.tocSheetBackdrop.classList.remove('open');
  el.openTocSheetBtn.setAttribute('aria-expanded', 'false');
  el.openTocSheetBtn.blur();

  tocCloseTimer = setTimeout(() => {
    el.tocSheetBackdrop.hidden = true;
    el.tocSheet.hidden = true;
  }, 280);
}

function setupTocSheetSwipeClose() {
  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let swipeMode = null; // null | 'horizontal' | 'vertical'

  el.tocSheet.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) {
        swipeMode = 'vertical';
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      currentDx = 0;
      swipeMode = null;
    },
    { passive: true }
  );

  el.tocSheet.addEventListener(
    'touchmove',
    (e) => {
      if (swipeMode === 'vertical' || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (swipeMode === null) {
        if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) {
          swipeMode = 'vertical';
          return;
        }
        if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          swipeMode = 'horizontal';
        } else {
          return;
        }
      }

      if (dx < 0) {
        currentDx = dx;
        el.tocSheet.classList.add('dragging');
        el.tocSheet.style.transform = `translateX(${dx}px)`;
      } else {
        currentDx = 0;
        el.tocSheet.classList.remove('dragging');
        el.tocSheet.style.transform = '';
      }
    },
    { passive: true }
  );

  el.tocSheet.addEventListener(
    'touchend',
    () => {
      const wasHorizontal = swipeMode === 'horizontal';
      swipeMode = null;
      if (!wasHorizontal) return;
      el.tocSheet.classList.remove('dragging');
      if (currentDx < -60) {
        closeTocSheet();
      } else {
        el.tocSheet.style.transform = '';
      }
      currentDx = 0;
    },
    { passive: true }
  );
}

function updateActiveHeadingHighlight() {
  const scrollTop = el.readerScroll.scrollTop + 140;
  let activeId = state.currentHeadings[0]?.id || '';
  for (const h of state.currentHeadings) {
    const node = document.getElementById(h.id);
    if (node && node.offsetTop <= scrollTop) {
      activeId = h.id;
    }
  }
  state.activeHeadingId = activeId;
  for (const btn of el.tocList.querySelectorAll('.toc-item-btn')) {
    btn.classList.toggle('active', btn.dataset.headingId === activeId);
  }
}

function syncActiveChapterOnScroll() {
  if (state.loadedChapters.length <= 1) return;
  const scrollTop = el.readerScroll.scrollTop + 150;
  let currentTopicId = state.loadedChapters[0]?.topic.id;
  for (const ch of state.loadedChapters) {
    if (ch.sectionEl.offsetTop <= scrollTop) {
      currentTopicId = ch.topic.id;
    }
  }
  if (currentTopicId && currentTopicId !== state.activeTopicId) {
    state.activeTopicId = currentTopicId;
    updateReaderBookmarkButton(currentTopicId);
    updateChapterStripHighlight(true);
    history.replaceState({ view: 'reader', topicId: currentTopicId }, '', `#${encodeURIComponent(currentTopicId)}`);
  }
}

function handleReaderScroll() {
  closeReaderSettingsMenu();
  syncActiveChapterOnScroll();
  readerTools?.onReaderScroll();
  if (
    allowAutoPrepend &&
    state.loadedChapters.length > 0 &&
    state.loadedChapters[0].index > 0 &&
    el.readerScroll.scrollTop <= 320
  ) {
    loadAdjacentChapter(-1);
  }
  if (
    !el.nextChapterSentinel.hidden &&
    el.readerScroll.scrollTop + el.readerScroll.clientHeight >= el.readerScroll.scrollHeight - 420
  ) {
    loadAdjacentChapter(1);
  }
}

/* ---------------- User Controls ---------------- */
function applyFontSize(size) {
  state.fontSize = Math.min(28, Math.max(15, size));
  document.documentElement.style.setProperty('--reader-font-size', `${state.fontSize}px`);
  localStorage.setItem('katha_font_size', String(state.fontSize));
}

async function syncNativeStatusBar(theme) {
  const StatusBar = window.Capacitor?.Plugins?.StatusBar;
  if (!StatusBar) return;
  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
    await StatusBar.setBackgroundColor({
      color: theme === 'night-sepia' ? '#28211B' : '#FAF4E6',
    });
    await StatusBar.setStyle({
      style: theme === 'night-sepia' ? 'DARK' : 'LIGHT',
    });
  } catch (err) {
    console.warn('StatusBar config skipped:', err);
  }
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', theme === 'night-sepia' ? '#1F1914' : '#F2E7CF');
  }
  if (el.readerThemeState) {
    el.readerThemeState.textContent = theme === 'night-sepia' ? 'રાત્રિ' : 'સેપિયા';
  }
  localStorage.setItem('katha_theme', theme);
  syncNativeStatusBar(theme);
}

async function toggleKathaMode() {
  state.kathaMode = !state.kathaMode;
  document.body.classList.toggle('katha-mode', state.kathaMode);
  el.kathaModeBtn.setAttribute('aria-pressed', String(state.kathaMode));
  if (el.kathaModeState) {
    el.kathaModeState.textContent = state.kathaMode ? 'ચાલુ' : 'બંધ';
  }

  if (state.kathaMode && 'wakeLock' in navigator) {
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
      showToast('કથા મોડ ચાલુ — સ્ક્રીન બંધ નહીં થાય');
    } catch {
      showToast('કથા મોડ ચાલુ');
    }
  } else {
    if (state.wakeLock) {
      await state.wakeLock.release();
      state.wakeLock = null;
    }
    if (!state.kathaMode) showToast('કથા મોડ બંધ');
  }
}

async function toggleBookmark(topicId) {
  if (!topicId) return;
  if (state.bookmarks.has(topicId)) {
    state.bookmarks.delete(topicId);
  } else {
    state.bookmarks.add(topicId);
  }
  if (personalData) {
    if (state.bookmarks.has(topicId)) await personalData.set(`bookmark:${topicId}`, { topicId, value: true });
    else await personalData.remove(`bookmark:${topicId}`);
  } else await dbSetMeta('bookmarks', [...state.bookmarks]);
  applyFilters();
  const current = state.topics.find((t) => t.id === topicId);
  if (current) renderArticle(current, false);
}

/* ---------------- Local Note & In-App Edit ---------------- */
async function openNoteModalForNew() {
  await editorTools?.flush();
  state.editingTopicId = null;
  el.noteModalTitle.textContent = 'નવી વ્યક્તિગત કથા નોંધ';
  el.noteForm.reset();
  await editorTools?.begin(null);
  el.noteModal.showModal();
}

async function openNoteModalForEdit() {
  if (!state.activeTopicId) return;
  const topic = state.topics.find(t => t.id === state.activeTopicId);
  if (!topic) return;
  await editorTools?.flush();
  state.editingTopicId = topic.id;
  el.noteModalTitle.textContent = topic.isLocalDraft ? 'મારી નોંધમાં સુધારો' : 'મૂળ કથામાં સુધારો';
  el.noteTitleInput.value = topic.title || '';
  el.noteContentInput.value = topic.content || '';
  await editorTools?.begin(topic);
  el.noteModal.showModal();
}

function buildMarkdownFileContent() {
  const title = el.noteTitleInput.value.trim() || 'નવો ટોપિક';
  const body = el.noteContentInput.value.trim();
  return `---\ntitle: ${JSON.stringify(title)}\n---\n\n${body}\n`;
}

async function saveLocalNote(e) {
  e.preventDefault();
  const submit = el.noteForm.querySelector('[type="submit"]');
  const title = el.noteTitleInput.value.trim();
  const content = el.noteContentInput.value.trim();
  if (!title || !content) return;
  submit.disabled = true;
  try {
    await editorTools?.flush();
    let topic;
    if (state.editingTopicId) {
      const current = state.topics.find(t => t.id === state.editingTopicId);
      if (!current) throw new Error('મૂળ કથા ઉપલબ્ધ નથી. અધૂરી નોંધનો બેકઅપ સાચવો.');
      const baseline = editorTools?.getBaseTopic() || current;
      await sourceSync.remember(baseline, 'સુધારા પહેલાંની આવૃત્તિ');
      if (current.title !== baseline.title || current.content !== baseline.content) {
        await sourceSync.remember(current, 'નોંધ લખાતી હતી ત્યારે મળેલી આવૃત્તિ');
      }
      if (baseline.isLocalDraft && (current.title !== baseline.title || current.content !== baseline.content)) {
        topic = { id: `draft-${crypto.randomUUID()}`, title: `${title} — સાચવેલી નકલ`, content,
          section: current.section, format: current.format || '.md', folderPath: '',
          isLocalDraft: true, ownerUid: currentUserId(), updatedAt: new Date().toISOString() };
      } else topic = buildEditedTopic(baseline, title, content);
    } else {
      topic = { id: `draft-${crypto.randomUUID()}`, title, content,
        section: state.activeSection, folderPath: '', format: '.md',
        isLocalDraft: true, ownerUid: currentUserId(), updatedAt: new Date().toISOString() };
    }
    if (topic.isLocalDraft) {
      topic.ownerUid = currentUserId();
      await personalData.set(`draft:${topic.id}`, topic);
    }
    await dbPutTopics([topic]);
    await editorTools?.clearSaved();
    el.noteModal.close();
    el.noteForm.reset();
    state.editingTopicId = null;
    await loadTopicsFromDB();
    openTopic(topic.id);
    await sourceSync.refreshStatus();
    showToast(topic.isLocalDraft ? 'વ્યક્તિગત નોંધ આ ઉપકરણમાં સાચવી.' : 'સુધારો આ ઉપકરણમાં સાચવ્યો; સિંક સમયે આવૃત્તિ તપાસાશે.');
    if (navigator.onLine) syncTopics(false);
  } catch (error) {
    showToast(`સાચવી શકાયું નથી: ${error.message}`);
  } finally { submit.disabled = false; }
}

function downloadNoteAsMarkdown() {
  const title = el.noteTitleInput.value.trim() || 'katha-topic';
  const slug = title.toLowerCase().replace(/[^\w\u0A80-\u0AFF]+/g, '-').replace(/^-|-$/g, '') || 'katha-topic';
  const blob = new Blob([buildMarkdownFileContent()], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------------- PWA Install & Service Worker ---------------- */
function setupInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    el.installAppBtn.hidden = false;
  });

  el.installAppBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') {
      showToast('એપ ઇન્સ્ટોલ થઈ રહી છે!');
      el.installAppBtn.hidden = true;
    }
    state.deferredInstallPrompt = null;
  });

  window.addEventListener('appinstalled', () => {
    el.installAppBtn.hidden = true;
    showToast('કથા એપ ઇન્સ્ટોલ થઈ ગઈ!');
  });
}

let swRegistration = null;

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || refreshing) return;
      refreshing = true;
      showUpdateAvailable();
    });

    swRegistration = await navigator.serviceWorker.register('./sw.js', {
      scope: './',
      updateViaCache: 'none',
    });
    swRegistration.update().catch(() => {});
  } catch (err) {
    console.warn('ServiceWorker registration failed:', err);
  }
}

/* ---------------- Initialization ---------------- */
async function showUpdateAvailable() {
  try { await editorTools?.flush(); await personalData?.flush(); } catch { /* Keep the active page open. */ }
  if (document.getElementById('appUpdateBanner')) return;
  const banner = document.createElement('div');
  banner.id = 'appUpdateBanner';
  banner.className = 'app-update-banner';
  banner.setAttribute('role', 'status');
  const text = document.createElement('p');
  text.textContent = 'એપની નવી આવૃત્તિ તૈયાર છે.';
  const update = document.createElement('button');
  update.className = 'btn-primary';
  update.type = 'button';
  update.textContent = 'સાચવીને અપડેટ કરો';
  update.addEventListener('click', async () => {
    update.disabled = true;
    try {
      await editorTools?.flush();
      await readerTools?.beforeOpen();
      await personalData?.flush();
      location.reload();
    } catch {
      showToast('અધૂરી નોંધ સાચવી શકાઈ નથી; પહેલાં .md નકલ ડાઉનલોડ કરો.');
      update.disabled = false;
    }
  });
  banner.append(text, update);
  document.body.append(banner);
}

async function initializeUpgrades() {
  const getTopic = id => state.topics.find(t => t.id === id);
  sourceSync = await createSourceSync({ state, projectId: FIREBASE_PROJECT_ID,
    dbGetMeta, dbSetMeta, getTopics: dbGetAllTopics, putTopics: dbPutTopics,
    getIdToken: getValidIdToken, getUserId: currentUserId, getPersonal: () => personalData,
    onChanged: loadTopicsFromDB, deleteTopic: dbDeleteTopic, openTopic, toast: showToast });
  editorTools = await createEditorTools({ state, el, dbGetMeta, dbSetMeta, getUserId: currentUserId });
  personalData = await createPersonalData({
    dbGetMeta, dbSetMeta, getAuth: getStoredAuth, getIdToken: getValidIdToken,
    projectId: FIREBASE_PROJECT_ID, getTopics: dbGetAllTopics, putTopics: dbPutTopics,
    getBookmarks: () => [...state.bookmarks],
    setBookmarks: values => { state.bookmarks = new Set(values); },
    getEditorDrafts: () => editorTools.getDrafts(), restoreEditorDrafts: data => editorTools.restoreDrafts(data),
    getSourceHistory: () => sourceSync.getHistory(), restoreSourceHistory: data => sourceSync.restoreHistory(data),
    onImported: () => refreshPersonalCache(), toast: showToast,
  });
  const shared = { state, el, personal: personalData, getTopic, openTopic, renderMarkdown, escapeHtml, toast: showToast };
  readerTools = await createReaderTools({ ...shared, onSearchChanged: applyFilters });
  studyTools = await createStudyTools({ ...shared, openTopic: (id, fromPopState = false) => {
    readerTools.suppressRestore(id);
    return openTopic(id, fromPopState);
  } });
  personalData.subscribe(event => {
    if (!event?.keys || event.keys.some(key => key.startsWith('draft:') || key.startsWith('bookmark:'))) {
      clearTimeout(personalRefreshTimer);
      personalRefreshTimer = setTimeout(() => refreshPersonalCache().catch(() => showToast('સ્થાનિક નોંધો ફરી ખોલો.')), 80);
    }
  });
  await refreshPersonalCache();
}

async function init() {
  const savedFont = Number(localStorage.getItem('katha_font_size'));
  if (savedFont) applyFontSize(savedFont);
  const savedTheme = localStorage.getItem('katha_theme') || 'sepia';
  applyTheme(savedTheme);

  const savedBookmarks = await dbGetMeta('bookmarks', []);
  state.bookmarks = new Set(savedBookmarks);
  await initializeUpgrades();

  const lastSync = await dbGetMeta('lastSync', '');
  if (lastSync) el.lastSyncTime.textContent = `છેલ્લું સિંક: ${lastSync}`;

  el.tabVishay.addEventListener('click', () => setActiveSection('vishay'));
  el.tabShastra.addEventListener('click', () => setActiveSection('shastra'));

  el.searchInput.addEventListener('input', () => {
    state.searchQuery = el.searchInput.value;
    el.clearSearchBtn.hidden = !state.searchQuery;
    applyFilters();
  });

  el.clearSearchBtn.addEventListener('click', () => {
    el.searchInput.value = '';
    state.searchQuery = '';
    el.clearSearchBtn.hidden = true;
    applyFilters();
  });

  el.bookmarkFilterBtn.addEventListener('click', () => {
    state.onlyBookmarks = !state.onlyBookmarks;
    el.bookmarkFilterBtn.setAttribute('aria-pressed', String(state.onlyBookmarks));
    el.bookmarkFilterBtn.textContent = state.onlyBookmarks ? '★ બુકમાર્ક' : '☆ બુકમાર્ક';
    applyFilters();
  });

  el.syncNowBtn.addEventListener('click', () => syncTopics(true));
  el.fontDecreaseBtn.addEventListener('click', () => applyFontSize(state.fontSize - 1));
  el.fontIncreaseBtn.addEventListener('click', () => applyFontSize(state.fontSize + 1));
  el.kathaModeBtn.addEventListener('click', toggleKathaMode);

  const toggleTheme = () => {
    applyTheme(state.theme === 'sepia' ? 'night-sepia' : 'sepia');
  };
  el.themeToggleBtn.addEventListener('click', toggleTheme);
  el.readerThemeBtn.addEventListener('click', toggleTheme);

  el.articleBookmarkBtn.addEventListener('click', () => toggleBookmark(state.activeTopicId));
  el.readerSettingsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = el.readerSettingsMenu.hidden;
    el.readerSettingsMenu.hidden = !isHidden;
    el.readerSettingsBtn.setAttribute('aria-expanded', String(isHidden));
  });
  document.addEventListener('click', (e) => {
    if (el.readerSettingsWrap && !el.readerSettingsWrap.contains(e.target)) {
      closeReaderSettingsMenu();
    }
  });
  el.openTocSheetBtn.addEventListener('click', openTocSheet);
  el.closeTocSheetBtn.addEventListener('click', closeTocSheet);
  el.tocSheetBackdrop.addEventListener('click', closeTocSheet);
  setupTocSheetSwipeClose();
  el.readerScroll.addEventListener('scroll', handleReaderScroll, { passive: true });
  setupSwipeNavigation();

  el.newNoteBtn.addEventListener('click', openNoteModalForNew);
  el.editTopicBtn.addEventListener('click', openNoteModalForEdit);
  el.closeNoteModalBtn.addEventListener('click', () => el.noteModal.close());
  el.noteForm.addEventListener('submit', saveLocalNote);
  el.downloadNoteBtn.addEventListener('click', downloadNoteAsMarkdown);

  window.addEventListener('online', () => {
    updateConnectionUI();
    syncTopics(false);
  });
  window.addEventListener('offline', updateConnectionUI);

  setupInstallPrompt();
  registerServiceWorker();
  updateConnectionUI();

  // Browser / PWA Back button support
  window.addEventListener('popstate', (e) => {
    if (closeUpgradePanel()) return;
    if (!el.readerSettingsMenu.hidden) {
      closeReaderSettingsMenu();
      return;
    }
    if (!el.tocSheet.hidden) {
      closeTocSheet();
      return;
    }
    const hashId = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (hashId && state.topics.some((t) => t.id === hashId)) {
      openTopic(hashId, true);
      return;
    }
    if (state.activeTopicId) {
      showHomeScreen(true);
    }
    if (!state.activeTopicId) {
      const targetSection = e.state?.section === 'shastra' ? 'shastra' : 'vishay';
      const targetFolderPath = Array.isArray(e.state?.folderPath) ? [...e.state.folderPath] : [];
      if (
        targetSection !== state.activeSection ||
        targetFolderPath.join('/') !== state.currentFolderPath.join('/')
      ) {
        restoreHomeNavigation(targetSection, targetFolderPath);
      }
    }
  });

  // Android Capacitor Hardware Back Button support
  const CapApp = window.Capacitor?.Plugins?.App;
  if (CapApp?.addListener) {
    CapApp.addListener('backButton', () => {
      if (closeUpgradePanel()) {
        return;
      } else if (!el.readerSettingsMenu.hidden) {
        closeReaderSettingsMenu();
      } else if (!el.tocSheet.hidden) {
        closeTocSheet();
      } else if (el.noteModal.open) {
        el.noteModal.close();
      } else if (state.activeTopicId) {
        showHomeScreen();
      } else if (state.currentFolderPath.length > 0) {
        if (history.state?.view === 'home' && (history.state?.folderPath?.length || 0) > 0) {
          history.back();
        } else {
          state.currentFolderPath.pop();
          renderTopicsDirectory();
        }
      } else if (state.activeSection === 'shastra') {
        if (history.state?.view === 'home' && history.state?.section === 'shastra') {
          history.back();
        } else {
          setActiveSection('vishay', true);
        }
      } else {
        CapApp.exitApp();
      }
    });
  }

  el.loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    el.loginError.hidden = true;
    el.loginSubmitBtn.disabled = true;
    el.loginSubmitBtn.textContent = 'લૉગિન થઈ રહ્યું છે...';
    try {
      await signInWithEmailPassword(
        el.loginEmailInput.value.trim(),
        el.loginPasswordInput.value
      );
      await editorTools.setAccount();
      await personalData.setAccount();
      await refreshPersonalCache();
      el.loginForm.reset();
      hideLoginScreen();
      await syncTopics(true);
    } catch (err) {
      el.loginError.textContent = `લૉગિન નિષ્ફળ: ${err.message}`;
      el.loginError.hidden = false;
    } finally {
      el.loginSubmitBtn.disabled = false;
      el.loginSubmitBtn.textContent = 'લૉગિન કરો';
    }
  });

  await loadTopicsFromDB();

  if (!getStoredAuth()) {
    showLoginScreen();
    return;
  }

  hideLoginScreen();
  const hashId = decodeURIComponent(location.hash.replace(/^#/, ''));
  if (hashId && state.topics.some((t) => t.id === hashId)) {
    openTopic(hashId);
  }

  await syncTopics(false);
}

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !el.noteModal.open && closeUpgradePanel()) event.preventDefault();
});

init().catch(error => {
  console.error('Katha startup failed:', error.message);
  showToast('એપ ખોલવામાં સમસ્યા આવી. પેજ ફરી ખોલો; સંગ્રહિત નોંધો કાઢશો નહીં.');
});
