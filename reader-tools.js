/* Gujarati search and per-chapter reading positions. No source text is changed. */

const GUJARATI_DIGITS = '૦૧૨૩૪૫૬૭૮૯';
const SEARCH_LIMIT = 1000;
const ANCHOR_SELECTOR = 'h1,h2,h3,h4,h5,h6,p,li,.txt-plain';

function graphemes(text) {
  if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    return [...new Intl.Segmenter('gu', { granularity: 'grapheme' }).segment(text)]
      .map((part) => ({ text: part.segment, index: part.index }));
  }
  let index = 0;
  return Array.from(text, (part) => {
    const result = { text: part, index };
    index += part.length;
    return result;
  });
}

// Keep a map back to the original UTF-16 positions. Gujarati vowel signs and
// combining marks remain intact; only digits, case and whitespace are normalized.
export function normalizedSearchMap(value) {
  const original = String(value ?? '');
  let text = '';
  const starts = [];
  const ends = [];
  for (const part of graphemes(original)) {
    const normalized = part.text.normalize('NFC').toLocaleLowerCase('gu')
      .replace(/[૦-૯]/g, (digit) => String(GUJARATI_DIGITS.indexOf(digit)))
      .replace(/[\u200B\uFEFF]/g, '');
    for (const character of normalized) {
      if (/\s/u.test(character)) {
        if (text.endsWith(' ')) {
          ends[ends.length - 1] = part.index + part.text.length;
          continue;
        }
        text += ' ';
        starts.push(part.index);
        ends.push(part.index + part.text.length);
      } else {
        text += character;
        for (let i = 0; i < character.length; i += 1) {
          starts.push(part.index);
          ends.push(part.index + part.text.length);
        }
      }
    }
  }
  return { text, starts, ends };
}

export function normalizeGujaratiSearch(value) {
  return String(value ?? '').normalize('NFC').toLocaleLowerCase('gu')
    .replace(/[૦-૯]/g, (digit) => String(GUJARATI_DIGITS.indexOf(digit)))
    .replace(/[\u200B\uFEFF]/g, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function findSearchMatches(value, query, limit = SEARCH_LIMIT) {
  const needle = normalizeGujaratiSearch(query);
  if (!needle) return [];
  const mapped = normalizedSearchMap(value);
  const matches = [];
  let from = 0;
  while (matches.length < limit) {
    const at = mapped.text.indexOf(needle, from);
    if (at === -1) break;
    const start = mapped.starts[at];
    const end = mapped.ends[at + needle.length - 1];
    // Two normalized positions can refer to the same grapheme. Avoid marking it twice.
    if (!matches.length || start >= matches[matches.length - 1].end) {
      matches.push({ start, end });
    }
    from = at + needle.length;
  }
  return matches;
}

export function plainSearchText(value) {
  return String(value ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>+[ \t]?/gm, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

// Returns text segments rather than HTML, so callers can always use textContent.
export function buildSearchSnippet(value, query, maxLength = 175) {
  const text = plainSearchText(value);
  const hits = findSearchMatches(text, query, SEARCH_LIMIT);
  const first = hits[0];
  let start = first ? Math.max(0, first.start - 55) : 0;
  if (start > 0) {
    const boundary = text.indexOf(' ', start);
    if (boundary !== -1 && boundary < (first?.start ?? 0)) start = boundary + 1;
  }
  let end = Math.min(text.length, Math.max(start + maxLength, first?.end ?? 0));
  if (end < text.length) {
    const boundary = text.lastIndexOf(' ', end);
    if (boundary > (first?.end ?? start) && boundary > start + maxLength / 2) end = boundary;
  }
  const parts = [];
  if (start > 0) parts.push({ text: '…', match: false });
  let cursor = start;
  for (const hit of hits) {
    if (hit.start < start || hit.end > end) continue;
    if (hit.start > cursor) parts.push({ text: text.slice(cursor, hit.start), match: false });
    parts.push({ text: text.slice(hit.start, hit.end), match: true });
    cursor = hit.end;
  }
  if (cursor < end) parts.push({ text: text.slice(cursor, end), match: false });
  if (end < text.length) parts.push({ text: '…', match: false });
  return parts;
}

export function rankSearchTopics(topics, query, section, allSections, onlyBookmarks, bookmarks) {
  const needle = normalizeGujaratiSearch(query);
  return topics
    .filter((topic) => ((!needle || !allSections) ? (topic.section || 'vishay') === section : true))
    .filter((topic) => !onlyBookmarks || bookmarks.has(topic.id))
    .map((topic, index) => {
      if (!needle) return { topic, score: 0, index };
      const title = normalizeGujaratiSearch(topic.title);
      const body = normalizeGujaratiSearch(plainSearchText(topic.content));
      const score = title === needle ? 100 : title.startsWith(needle) ? 80 : title.includes(needle) ? 60 : body.includes(needle) ? 10 : -1;
      return { topic, score, index };
    })
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.topic);
}

// Match the saved paragraph by content and its neighbours. The saved index is
// only a tie-breaker/fallback, since new paragraphs can be inserted above it.
export function resolveReadingAnchor(texts, anchor = {}) {
  if (!texts.length) return { index: -1, exact: false };
  const normalized = texts.map(normalizeGujaratiSearch);
  const wanted = normalizeGujaratiSearch(anchor.text);
  const before = normalizeGujaratiSearch(anchor.before);
  const after = normalizeGujaratiSearch(anchor.after);
  const quote = normalizeGujaratiSearch(anchor.quote);
  const oldIndex = Math.max(0, Number(anchor.index) || 0);
  let best = { index: Math.min(oldIndex, texts.length - 1), score: -Infinity, exact: false };
  normalized.forEach((text, index) => {
    let score = 0;
    const exact = Boolean(wanted && (text === wanted || (anchor.truncated && text.startsWith(wanted))));
    if (exact) score += 100;
    else if (quote && text.includes(quote)) score += 65;
    if (before && index > 0 && normalized[index - 1].endsWith(before)) score += 30;
    if (after && index + 1 < normalized.length && normalized[index + 1].startsWith(after)) score += 30;
    score -= Math.min(Math.abs(index - oldIndex), 100) / 100;
    if (score > best.score) best = { index, score, exact };
  });
  return { index: best.index, exact: best.exact };
}

// One small, account-scoped checkpoint can be written synchronously on pagehide.
// It covers the final debounce window when the browser interrupts IndexedDB work.
export function parseReadingCheckpoint(serialized) {
  if (typeof serialized !== 'string' || serialized.length > 24000) return null;
  try {
    const value = JSON.parse(serialized);
    if (!value || typeof value !== 'object' || typeof value.topicId !== 'string' || !value.topicId || value.topicId.length > 1000 ||
        typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt)) ||
        !value.anchor || typeof value.anchor !== 'object' || typeof value.anchor.text !== 'string') return null;
    const text = (key, max) => typeof value.anchor[key] === 'string' ? value.anchor[key].slice(0, max) : '';
    const finite = (key, fallback = 0) => Number.isFinite(value.anchor[key]) ? value.anchor[key] : fallback;
    return {
      topicId: value.topicId, title: typeof value.title === 'string' ? value.title.slice(0, 1000) : '',
      folderPath: typeof value.folderPath === 'string' ? value.folderPath.slice(0, 2000) : '',
      section: value.section === 'shastra' ? 'shastra' : 'vishay', updatedAt: value.updatedAt,
      progress: Number.isFinite(value.progress) ? Math.max(0, Math.min(1, value.progress)) : 0,
      anchor: {
        text: text('text', 800), truncated: value.anchor.truncated === true,
        before: text('before', 100), after: text('after', 100), quote: text('quote', 120),
        quoteOffset: Math.max(0, finite('quoteOffset')), index: Math.max(0, Math.floor(finite('index'))),
        charOffset: Math.max(0, Math.floor(finite('charOffset'))),
        charLineOffset: Number.isFinite(value.anchor.charLineOffset) ? value.anchor.charLineOffset : null,
        ratio: Math.max(0, Math.min(1, finite('ratio'))), offset: finite('offset'),
      },
    };
  } catch { return null; }
}

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function makeButton(text, label, className = '') {
  const button = makeElement('button', className, text);
  button.type = 'button';
  if (label) {
    button.setAttribute('aria-label', label);
    button.title = label;
  }
  return button;
}

function appendParts(node, parts) {
  node.replaceChildren(...parts.map((part) => part.match
    ? makeElement('mark', 'rt-hit', part.text)
    : document.createTextNode(part.text)));
}

function sourceLabel(topic) {
  const section = topic.section === 'shastra' ? 'શાસ્ત્ર કથા' : 'વિષયવાર કથા';
  return [section, topic.folderPath].filter(Boolean).join(' · ');
}

function bodyAnchors(body) {
  const found = [...body.querySelectorAll(ANCHOR_SELECTOR)]
    .filter((node) => node.textContent.trim() && !node.querySelector(ANCHOR_SELECTOR));
  return found.length ? found : [body];
}

function textNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || node.parentElement?.closest('script,style,[data-study-ui],.article-ornament,.rt-search-panel')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node;
  let offset = 0;
  while ((node = walker.nextNode())) {
    nodes.push({ node, start: offset, end: offset + node.nodeValue.length });
    offset += node.nodeValue.length;
  }
  return nodes;
}

function rangeForOffsets(nodes, start, end) {
  const first = nodes.find((item) => item.end > start);
  const last = [...nodes].reverse().find((item) => item.start < end);
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, Math.max(0, start - first.start));
  range.setEnd(last.node, Math.min(last.node.nodeValue.length, end - last.start));
  return range;
}

export async function createReaderTools(host) {
  const { state, el, personal } = host;
  const getTopic = host.getTopic || ((id) => state.topics.find((topic) => topic.id === id));
  let scope = personal.get('preference:searchScope', 'section');
  if (!['section', 'all'].includes(scope)) scope = 'section';
  let saveTimer;
  let searchTimer;
  let mutationTimer;
  let pendingSearch = null;
  let skipRestoreFor = null;
  let renderGeneration = 0;
  let restoring = false;
  let displayedTopicId = null;
  let searchedQuery = '';
  let searchHits = [];
  let hitIndex = -1;
  let totalMatches = 0;
  let lastCaptured = null;
  let userTouched = false;
  const localPositions = new Map(personal.entries('reading:'));
  const canHighlight = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
  const checkpointKey = () => `katha_reader_checkpoint_v1:${encodeURIComponent(personal.getUserId?.() || 'local')}`;

  function mergeCheckpoint() {
    try {
      const record = parseReadingCheckpoint(localStorage.getItem(checkpointKey()));
      if (!record) return null;
      const key = `reading:${record.topicId}`;
      const previous = localPositions.get(key);
      if (!previous || Date.parse(record.updatedAt) > Date.parse(previous.updatedAt || '1970-01-01')) {
        localPositions.set(key, record);
        return record;
      }
    } catch { /* Private modes may disable localStorage; IndexedDB remains primary. */ }
    return null;
  }

  const recovered = mergeCheckpoint();
  if (recovered) {
    try { await personal.set(`reading:${recovered.topicId}`, recovered, { modifiedAt: recovered.updatedAt }); }
    catch { /* The in-memory checkpoint still lets the reader resume. */ }
  }

  const options = makeElement('div', 'rt-search-options');
  const scopeLabel = makeElement('label', 'rt-scope-label', 'શોધ ');
  const scopeSelect = makeElement('select', 'rt-scope-select');
  scopeSelect.id = 'reader-tools-search-scope';
  scopeSelect.setAttribute('aria-label', 'શોધ કયા વિભાગમાં કરવી');
  for (const [value, label] of [['section', 'આ વિભાગમાં'], ['all', 'બધા વિભાગમાં']]) {
    const option = makeElement('option', '', label);
    option.value = value;
    scopeSelect.append(option);
  }
  scopeSelect.value = scope;
  scopeLabel.append(scopeSelect);
  options.append(scopeLabel, makeElement('span', 'rt-search-hint', 'શબ્દ, વાક્ય કે પ્રકરણ નંબર'));
  el.searchInput.closest('.search-row')?.after(options);
  scopeSelect.addEventListener('change', () => {
    scope = scopeSelect.value;
    personal.set('preference:searchScope', scope).catch(() => host.toast('શોધની પસંદગી સાચવી શકાઈ નથી'));
    host.onSearchChanged?.();
  });

  const recentSection = makeElement('section', 'rt-recent');
  recentSection.id = 'reader-tools-recent';
  recentSection.setAttribute('aria-label', 'છેલ્લે વાંચેલું');
  recentSection.hidden = true;
  el.topicsDirectory.before(recentSection);

  const searchButton = makeButton('⌕', 'આ પ્રકરણમાં શોધો', 'icon-btn rt-reader-search-button');
  searchButton.id = 'reader-tools-search-toggle';
  searchButton.setAttribute('aria-expanded', 'false');
  searchButton.setAttribute('aria-controls', 'reader-tools-search-panel');
  document.querySelector('.reader-topbar-actions')?.prepend(searchButton);
  const panel = makeElement('div', 'rt-search-panel');
  panel.id = 'reader-tools-search-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'search');
  panel.setAttribute('aria-label', 'ખુલ્લા પ્રકરણમાં શોધો');
  panel.dataset.studyUi = 'true';
  const panelHeading = makeElement('div', 'rt-search-panel-heading');
  const panelTitle = makeElement('span', 'rt-search-chapter-title', 'આ પ્રકરણમાં શોધો');
  const closeButton = makeButton('✕', 'પ્રકરણની શોધ બંધ કરો', 'rt-small-button');
  panelHeading.append(panelTitle, closeButton);
  const searchRow = makeElement('div', 'rt-find-row');
  const input = makeElement('input', 'rt-find-input');
  input.type = 'search';
  input.id = 'reader-tools-find-input';
  input.placeholder = 'શબ્દ કે વાક્ય શોધો…';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'આ પ્રકરણમાં શોધવાનો શબ્દ');
  const previous = makeButton('↑', 'પાછળનું પરિણામ', 'rt-small-button');
  const next = makeButton('↓', 'આગળનું પરિણામ', 'rt-small-button');
  const counter = makeElement('span', 'rt-find-count', 'શબ્દ લખો');
  counter.setAttribute('role', 'status');
  counter.setAttribute('aria-live', 'polite');
  searchRow.append(input, previous, next);
  panel.append(panelHeading, searchRow, counter);
  document.getElementById('readerTopbar')?.append(panel);

  function chapterElement(topicId = state.activeTopicId) {
    return [...el.chaptersContainer.querySelectorAll('.chapter-block')]
      .find((node) => node.dataset.topicId === topicId) || null;
  }

  function readingLine() {
    const rect = el.readerScroll.getBoundingClientRect();
    const topbar = document.getElementById('readerTopbar');
    return rect.top + (topbar?.getBoundingClientRect().height || 0) + 12;
  }

  function capturePosition() {
    if (restoring || el.readerScroll.hidden || !state.activeTopicId) return null;
    const line = readingLine();
    const chapters = [...el.chaptersContainer.querySelectorAll('.chapter-block')];
    const chapter = [...chapters].reverse().find((node) => node.getBoundingClientRect().top <= line + 4) || chapters[0];
    const topic = getTopic(chapter?.dataset.topicId);
    const body = chapter?.querySelector('.article-body');
    if (!topic || !body) return null;
    const anchors = bodyAnchors(body);
    const anchorElement = anchors.find((node) => node.getBoundingClientRect().bottom > line + 2) || anchors.at(-1);
    const index = anchors.indexOf(anchorElement);
    const rect = anchorElement.getBoundingClientRect();
    const fullText = anchorElement.textContent;
    let charOffset = 0;
    let charLineOffset = null;
    const x = Math.min(rect.right - 3, Math.max(rect.left + 16, el.readerScroll.getBoundingClientRect().left + 16));
    const y = Math.max(rect.top + 2, Math.min(line + 3, rect.bottom - 2));
    const caret = document.caretPositionFromPoint?.(x, y);
    const caretRange = !caret && document.caretRangeFromPoint?.(x, y);
    const caretNode = caret?.offsetNode || caretRange?.startContainer;
    const caretOffset = caret?.offset ?? caretRange?.startOffset;
    if (caretNode && anchorElement.contains(caretNode)) {
      try {
        const beforeCaret = document.createRange();
        beforeCaret.selectNodeContents(anchorElement);
        beforeCaret.setEnd(caretNode, caretOffset);
        charOffset = beforeCaret.toString().length;
        const pointRange = rangeForOffsets(textNodes(anchorElement), charOffset, Math.min(fullText.length, charOffset + 1));
        const pointRect = pointRange?.getBoundingClientRect();
        if (pointRect?.height) charLineOffset = pointRect.top - line;
      } catch { /* Browser caret positions are optional; paragraph ratio is the fallback. */ }
    }
    const bodyRect = body.getBoundingClientRect();
    const visibleBottom = el.readerScroll.getBoundingClientRect().bottom;
    const progress = bodyRect.bottom <= visibleBottom + 4 ? 1
      : Math.max(0, Math.min(1, (line - bodyRect.top) / Math.max(1, bodyRect.height)));
    return {
      topicId: topic.id,
      title: topic.title,
      folderPath: topic.folderPath || '',
      section: topic.section || 'vishay',
      updatedAt: new Date().toISOString(),
      progress,
      anchor: {
        text: fullText.trim().slice(0, 800),
        truncated: fullText.trim().length > 800,
        before: (anchors[index - 1]?.textContent || '').trim().slice(-100),
        after: (anchors[index + 1]?.textContent || '').trim().slice(0, 100),
        quote: fullText.slice(Math.max(0, charOffset - 24), charOffset + 96),
        quoteOffset: Math.min(charOffset, 24),
        index,
        charOffset,
        charLineOffset,
        ratio: Math.max(0, Math.min(1, (line - rect.top) / Math.max(1, rect.height))),
        offset: rect.top - line,
      },
    };
  }

  function savePosition() {
    clearTimeout(saveTimer);
    const record = capturePosition();
    if (!record) return Promise.resolve();
    const key = `reading:${record.topicId}`;
    localPositions.set(key, record);
    lastCaptured = record;
    try { localStorage.setItem(checkpointKey(), JSON.stringify(record)); }
    catch { /* Reading continues when only IndexedDB is available. */ }
    return personal.set(key, record).catch(() => host.toast('વાંચનસ્થાન સાચવી શકાયું નથી'));
  }

  function restorePosition(topicId) {
    const saved = localPositions.get(`reading:${topicId}`) || personal.get(`reading:${topicId}`, null);
    const body = chapterElement(topicId)?.querySelector('.article-body');
    if (!saved?.anchor || !body) return;
    const anchors = bodyAnchors(body);
    const texts = anchors.map((node) => node.textContent);
    const resolved = resolveReadingAnchor(texts, saved.anchor);
    const target = anchors[resolved.index];
    if (!target) return;
    const rect = target.getBoundingClientRect();
    let desiredTop = rect.top + rect.height * Math.max(0, Math.min(1, saved.anchor.ratio || 0));
    let offset = 0;
    let charOffset = Number(saved.anchor.charOffset) || 0;
    if (!resolved.exact && saved.anchor.quote) {
      const quoteAt = target.textContent.indexOf(saved.anchor.quote);
      if (quoteAt >= 0) charOffset = quoteAt + (saved.anchor.quoteOffset || 0);
    }
    if ((resolved.exact || target.textContent.includes(saved.anchor.quote || '\u0000')) && saved.anchor.charLineOffset !== null) {
      const range = rangeForOffsets(textNodes(target), charOffset, Math.min(target.textContent.length, charOffset + 1));
      const pointRect = range?.getBoundingClientRect();
      if (pointRect?.height) {
        desiredTop = pointRect.top;
        offset = Number(saved.anchor.charLineOffset) || 0;
      }
    }
    const previousBehavior = el.readerScroll.style.scrollBehavior;
    el.readerScroll.style.scrollBehavior = 'auto';
    el.readerScroll.scrollTop += desiredTop - readingLine() - offset;
    el.readerScroll.style.scrollBehavior = previousBehavior;
  }

  function renderRecent() {
    const records = [...localPositions.values()]
      .filter((record) => record && getTopic(record.topicId))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, 5);
    recentSection.hidden = !records.length || Boolean(state.searchQuery?.trim()) || state.onlyBookmarks;
    recentSection.replaceChildren();
    if (recentSection.hidden) return;
    recentSection.append(makeElement('h2', 'rt-recent-heading', 'વાંચન ચાલુ રાખો'));
    const latest = records[0];
    const topic = getTopic(latest.topicId);
    const resumeCard = makeElement('div', 'rt-resume-card');
    const textWrap = makeElement('div', 'rt-resume-copy');
    textWrap.append(makeElement('div', 'rt-eyebrow', sourceLabel(topic)), makeElement('h3', 'rt-resume-title', topic.title));
    const percentage = Math.round(Math.max(0, Math.min(1, Number(latest.progress) || 0)) * 100);
    textWrap.append(makeElement('div', 'rt-progress-label', `${percentage.toLocaleString('gu-IN')}% વાંચેલું`));
    const track = makeElement('div', 'rt-progress-track');
    track.setAttribute('role', 'progressbar');
    track.setAttribute('aria-label', 'આ પ્રકરણનું વાંચન');
    track.setAttribute('aria-valuemin', '0');
    track.setAttribute('aria-valuemax', '100');
    track.setAttribute('aria-valuenow', String(percentage));
    const bar = makeElement('span', 'rt-progress-fill');
    bar.style.width = `${percentage}%`;
    track.append(bar);
    textWrap.append(track);
    const actions = makeElement('div', 'rt-resume-actions');
    const resume = makeButton('આગળ વાંચો →', `${topic.title} આગળ વાંચો`, 'btn-primary rt-resume-button');
    resume.addEventListener('click', () => host.openTopic(topic.id));
    const restart = makeButton('શરૂઆતથી', `${topic.title} શરૂઆતથી વાંચો`, 'rt-text-button');
    restart.addEventListener('click', () => {
      skipRestoreFor = topic.id;
      host.openTopic(topic.id);
    });
    actions.append(resume, restart);
    resumeCard.append(textWrap, actions);
    recentSection.append(resumeCard);
    if (records.length > 1) {
      const recentList = makeElement('div', 'rt-recent-list');
      recentList.append(makeElement('span', 'rt-recent-caption', 'તાજેતરમાં વાંચેલું'));
      for (const record of records.slice(1)) {
        const itemTopic = getTopic(record.topicId);
        const button = makeButton(itemTopic.title, `${itemTopic.title} વાંચવાનું ચાલુ રાખો`, 'rt-recent-item');
        button.addEventListener('click', () => host.openTopic(itemTopic.id));
        recentList.append(button);
      }
      recentSection.append(recentList);
    }
  }

  function clearSearchMarks() {
    if (canHighlight) {
      CSS.highlights.delete('rt-search');
      CSS.highlights.delete('rt-search-current');
    }
    for (const mark of el.chaptersContainer.querySelectorAll('mark.rt-search-mark')) {
      const parent = mark.parentNode;
      mark.replaceWith(...mark.childNodes);
      parent?.normalize();
    }
  }

  function setCurrentHighlight() {
    if (canHighlight) {
      CSS.highlights.delete('rt-search-current');
      const range = searchHits[hitIndex]?.range;
      if (range) CSS.highlights.set('rt-search-current', new Highlight(range));
    } else {
      for (const mark of el.chaptersContainer.querySelectorAll('mark.rt-search-mark')) {
        mark.classList.toggle('rt-search-current', Number(mark.dataset.rtMatch) === hitIndex);
      }
    }
    previous.disabled = !searchHits.length;
    next.disabled = !searchHits.length;
    if (!normalizeGujaratiSearch(input.value)) counter.textContent = 'શબ્દ લખો';
    else if (!searchHits.length) counter.textContent = 'આ પ્રકરણમાં મળ્યું નથી';
    else counter.textContent = `${(hitIndex + 1).toLocaleString('gu-IN')} / ${totalMatches.toLocaleString('gu-IN')}${totalMatches >= SEARCH_LIMIT ? '+' : ''} પરિણામ`;
  }

  function scrollToHit(index, smooth = true) {
    if (!searchHits.length) return;
    hitIndex = (index + searchHits.length) % searchHits.length;
    setCurrentHighlight();
    const hit = searchHits[hitIndex];
    const rect = hit.element?.getBoundingClientRect() || hit.range?.getBoundingClientRect();
    if (!rect) return;
    const top = el.readerScroll.scrollTop + rect.top - readingLine() - 14;
    el.readerScroll.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  function wrapFallback(nodes, matches) {
    const firstMarks = new Map();
    for (let matchIndex = matches.length - 1; matchIndex >= 0; matchIndex -= 1) {
      const match = matches[matchIndex];
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const item = nodes[i];
        if (item.end <= match.start || item.start >= match.end) continue;
        const from = Math.max(0, match.start - item.start);
        const to = Math.min(item.node.nodeValue.length, match.end - item.start);
        if (to <= from) continue;
        const textNode = item.node;
        if (to < textNode.nodeValue.length) textNode.splitText(to);
        const selected = from > 0 ? textNode.splitText(from) : textNode;
        const mark = makeElement('mark', 'rt-search-mark');
        mark.dataset.rtMatch = String(matchIndex);
        selected.replaceWith(mark);
        mark.append(selected);
        firstMarks.set(matchIndex, mark);
      }
    }
    return matches.map((_, index) => ({ element: firstMarks.get(index) }));
  }

  let observer;
  function rebuildSearch(jump = false) {
    clearTimeout(searchTimer);
    searchTimer = null;
    if (panel.hidden) return;
    observer?.disconnect();
    clearSearchMarks();
    const chapter = chapterElement();
    const topic = getTopic(state.activeTopicId);
    displayedTopicId = state.activeTopicId;
    panelTitle.textContent = topic ? `${topic.title}માં શોધો` : 'આ પ્રકરણમાં શોધો';
    const nodes = chapter ? textNodes(chapter) : [];
    const text = nodes.map((item) => item.node.nodeValue).join('');
    const matches = findSearchMatches(text, input.value);
    searchedQuery = input.value;
    totalMatches = matches.length;
    if (canHighlight) {
      searchHits = matches.map((hit) => ({ range: rangeForOffsets(nodes, hit.start, hit.end) })).filter((hit) => hit.range);
      if (searchHits.length) CSS.highlights.set('rt-search', new Highlight(...searchHits.map((hit) => hit.range)));
    } else {
      searchHits = wrapFallback(nodes, matches);
    }
    hitIndex = searchHits.length ? (jump ? 0 : Math.max(0, Math.min(hitIndex, searchHits.length - 1))) : -1;
    setCurrentHighlight();
    observer?.takeRecords();
    observer?.observe(el.chaptersContainer, { subtree: true, childList: true, characterData: true });
    if (jump && searchHits.length) scrollToHit(0, false);
  }

  function openPanel(focus = true) {
    panel.hidden = false;
    searchButton.setAttribute('aria-expanded', 'true');
    rebuildSearch(false);
    if (focus) {
      input.focus({ preventScroll: true });
      input.select();
    }
  }

  function closePanel(focus = false) {
    const wasOpen = !panel.hidden;
    clearTimeout(searchTimer);
    clearTimeout(mutationTimer);
    observer?.disconnect();
    clearSearchMarks();
    observer?.takeRecords();
    observer?.observe(el.chaptersContainer, { subtree: true, childList: true, characterData: true });
    panel.hidden = true;
    searchButton.setAttribute('aria-expanded', 'false');
    searchHits = [];
    hitIndex = -1;
    if (focus) searchButton.focus({ preventScroll: true });
    return wasOpen;
  }

  observer = new MutationObserver(() => {
    if (panel.hidden) return;
    clearTimeout(mutationTimer);
    mutationTimer = setTimeout(() => rebuildSearch(false), 80);
  });
  observer.observe(el.chaptersContainer, { subtree: true, childList: true, characterData: true });
  searchButton.addEventListener('click', () => panel.hidden ? openPanel() : closePanel(true));
  closeButton.addEventListener('click', () => closePanel(true));
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => rebuildSearch(true), 160);
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(searchTimer);
      if (normalizeGujaratiSearch(searchedQuery) !== normalizeGujaratiSearch(input.value)) rebuildSearch(true);
      else scrollToHit(hitIndex + (event.shiftKey ? -1 : 1));
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  });
  previous.addEventListener('click', () => scrollToHit(hitIndex - 1));
  next.addEventListener('click', () => scrollToHit(hitIndex + 1));
  document.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && !el.readerScroll.hidden && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      openPanel();
    }
  });
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    el.readerScroll.addEventListener(event, () => { userTouched = true; }, { passive: true });
  }
  window.addEventListener('pagehide', savePosition);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') savePosition();
  });
  personal.subscribe((change) => {
    const keys = change?.keys;
    const accountChanged = change?.source === 'account';
    // Status-only cloud notifications must not replace focused recent-reading
    // buttons or rebuild their DOM. The reader has no subscription write-back.
    if (accountChanged || !Array.isArray(keys) || keys.some((key) => key.startsWith('reading:'))) {
      localPositions.clear();
      for (const [key, value] of personal.entries('reading:')) localPositions.set(key, value);
      if (accountChanged) {
        const checkpoint = mergeCheckpoint();
        if (checkpoint) personal.set(`reading:${checkpoint.topicId}`, checkpoint, { modifiedAt: checkpoint.updatedAt }).catch(() => {
          // Keep the recoverable local checkpoint if durable storage is blocked.
        });
      }
      renderRecent();
    }
    if (accountChanged || !Array.isArray(keys) || keys.includes('preference:searchScope')) {
      const stored = personal.get('preference:searchScope', 'section');
      const nextScope = ['section', 'all'].includes(stored) ? stored : 'section';
      if (nextScope !== scope) {
        scope = nextScope;
        scopeSelect.value = scope;
        host.onSearchChanged?.();
      }
    }
  });
  renderRecent();

  return {
    getSearchScope: () => scope,
    searchTopics(topics, query, section, onlyBookmarks, bookmarks) {
      return rankSearchTopics(topics, query, section, scope === 'all', onlyBookmarks, bookmarks);
    },
    decorateCard(card, topic, query) {
      const excerpt = card.querySelector('.topic-card-excerpt');
      if (excerpt) appendParts(excerpt, buildSearchSnippet(topic.content, query));
      const title = card.querySelector('.topic-card-title');
      if (title && query.trim()) appendParts(title, buildSearchSnippet(topic.title, query, Math.max(175, topic.title.length)));
      const source = makeElement('div', 'rt-result-source', sourceLabel(topic));
      card.append(source);
      if (normalizeGujaratiSearch(query)) {
        card.addEventListener('click', (event) => {
          event.stopImmediatePropagation();
          pendingSearch = { topicId: topic.id, query };
          host.openTopic(topic.id);
        }, { capture: true });
      }
    },
    beforeOpen() {
      return savePosition();
    },
    afterRender(topic, { restore = true } = {}) {
      if (!topic) return;
      // Lazy chapter insertion does not replace the current passage. It must not
      // cancel an already scheduled resume/search jump from openTopic(), nor reset
      // the interaction flag while the reader is scrolling.
      if (!restore) {
        if (!panel.hidden) requestAnimationFrame(() => rebuildSearch(false));
        if (!restoring) {
          clearTimeout(saveTimer);
          saveTimer = setTimeout(savePosition, 700);
        }
        return;
      }
      const generation = ++renderGeneration;
      userTouched = false;
      const searchRequest = pendingSearch?.topicId === topic.id ? pendingSearch : null;
      pendingSearch = null;
      const deliberatelyStarting = skipRestoreFor === topic.id;
      const shouldRestore = restore && !searchRequest && !deliberatelyStarting;
      skipRestoreFor = null;
      restoring = shouldRestore;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (generation !== renderGeneration) return;
        if (shouldRestore && !userTouched) restorePosition(topic.id);
        if (searchRequest) {
          input.value = searchRequest.query;
          openPanel(false);
          rebuildSearch(true);
        } else if (!panel.hidden) rebuildSearch(false);
        restoring = false;
        clearTimeout(saveTimer);
        if (deliberatelyStarting) savePosition();
        else saveTimer = setTimeout(savePosition, 700);
      }));
      if (shouldRestore && document.fonts?.status === 'loading') {
        document.fonts.ready.then(() => {
          if (generation === renderGeneration && !userTouched && state.activeTopicId === topic.id) {
            restoring = true;
            restorePosition(topic.id);
            restoring = false;
          }
        });
      }
    },
    onReaderScroll() {
      if (!restoring) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(savePosition, 500);
      }
      if (!panel.hidden && displayedTopicId !== state.activeTopicId) rebuildSearch(false);
    },
    onHome() {
      clearTimeout(saveTimer);
      renderGeneration += 1;
      restoring = false;
      pendingSearch = null;
      userTouched = true;
      closePanel(false);
      renderRecent();
    },
    refresh() {
      renderRecent();
    },
    hasOpenPanel: () => !panel.hidden,
    closePanel,
    suppressRestore(topicId) {
      skipRestoreFor = topicId;
      renderGeneration += 1;
      restoring = false;
      userTouched = true;
    },
    flush: savePosition,
    getLastPosition: () => lastCaptured,
  };
}
