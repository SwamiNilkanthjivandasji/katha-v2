/* Personal study notes and ordered katha preparations. Source topics are never edited here. */

export const STUDY_TAGS = ['કથામાં ઉપયોગી', 'શ્લોક', 'પ્રસંગ', 'કીર્તન', 'મારી સમજણ'];
export const STUDY_COLORS = ['yellow', 'green', 'blue'];

function newId() {
  return globalThis.crypto?.randomUUID?.() || `study-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function recordSignature(value) {
  const ordered = (entry) => {
    if (Array.isArray(entry)) return entry.map(ordered);
    if (entry && typeof entry === 'object') {
      return Object.fromEntries(Object.keys(entry).sort().map((key) => [key, ordered(entry[key])]));
    }
    return entry;
  };
  return JSON.stringify(ordered(value));
}

export function hasStudyRecordChanged(before, current) {
  return recordSignature(before) !== recordSignature(current);
}

export function textFingerprint(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

/** Offsets are UTF-16 offsets, the same units used by DOM Range. */
export function createQuoteAnchor(text, start, end, contextLength = 64) {
  start = Math.max(0, Math.min(text.length, Number(start) || 0));
  end = Math.max(start, Math.min(text.length, Number(end) || 0));
  const selected = text.slice(start, end);
  const lead = selected.length - selected.trimStart().length;
  const trail = selected.length - selected.trimEnd().length;
  start += lead;
  end = Math.max(start, end - trail);
  return {
    quote: text.slice(start, end), start, end,
    prefix: text.slice(Math.max(0, start - contextLength), start),
    suffix: text.slice(end, end + contextLength),
    textFingerprint: textFingerprint(text),
  };
}

/** Refuse ambiguous matches rather than moving a personal note to the wrong passage. */
export function resolveQuoteAnchor(text, anchor) {
  if (!anchor?.quote || typeof anchor.quote !== 'string') return { status: 'missing' };
  const quote = anchor.quote;
  if (anchor.textFingerprint === textFingerprint(text)
      && Number.isInteger(anchor.start)
      && text.slice(anchor.start, anchor.start + quote.length) === quote) {
    return { status: 'found', start: anchor.start, end: anchor.start + quote.length };
  }
  const candidates = [];
  let at = text.indexOf(quote);
  while (at !== -1 && candidates.length < 10001) {
    const end = at + quote.length;
    const prefix = typeof anchor.prefix === 'string' ? anchor.prefix : '';
    const suffix = typeof anchor.suffix === 'string' ? anchor.suffix : '';
    const left = prefix ? text.slice(Math.max(0, at - prefix.length), at) === prefix : at === 0;
    const right = suffix ? text.slice(end, end + suffix.length) === suffix : end === text.length;
    candidates.push({ start: at, end, left, right });
    at = text.indexOf(quote, at + 1);
  }
  if (!candidates.length) return { status: 'missing' };
  const exactContext = candidates.filter((item) => item.left && item.right);
  if (exactContext.length === 1) return { status: 'found', start: exactContext[0].start, end: exactContext[0].end };
  if (exactContext.length > 1) return { status: 'ambiguous' };
  const partialContext = candidates.filter((item) => item.left || item.right);
  if (partialContext.length === 1) return { status: 'found', start: partialContext[0].start, end: partialContext[0].end };
  // A long unique quote can be relocated only when the original anchor had no context.
  if (candidates.length === 1 && !anchor.prefix && !anchor.suffix && !anchor.textFingerprint) {
    return { status: 'found', start: candidates[0].start, end: candidates[0].end };
  }
  return { status: candidates.length > 1 ? 'ambiguous' : 'changed' };
}

export function reorderPlanItems(items, itemId, direction) {
  const result = [...items];
  const from = result.findIndex((item) => item.id === itemId);
  const to = from + (direction < 0 ? -1 : 1);
  if (from >= 0 && to >= 0 && to < result.length) {
    [result[from], result[to]] = [result[to], result[from]];
  }
  return result;
}

export function createPlanItem(topic, anchor = null, id = newId(), now = new Date().toISOString()) {
  return {
    id, kind: anchor?.quote ? 'quote' : 'chapter', topicId: topic.id,
    sourceTitle: String(topic.title || 'કથા'),
    sourcePath: String(topic.folderPath || topic.path || ''),
    section: topic.section || 'vishay', sourceVersion: String(topic.updatedAt || ''),
    format: topic.format || '.md', heading: '', note: '',
    quote: anchor?.quote || '',
    markdown: anchor?.quote ? '' : String(topic.content || ''),
    anchor: anchor ? clone(anchor) : null, addedAt: now,
  };
}

export async function createStudyTools(host) {
  const { el, state, personal } = host;
  const doc = el.chaptersContainer.ownerDocument;
  const win = doc.defaultView;
  let capturedSelection = null;
  let reanchorId = null;
  let activePlanId = null;
  let currentPlan = null;
  let planView = 'list';
  let annotationView = 'list';
  let pickerItem = null;
  let selectedTag = '';
  let openedAnnotationId = null;
  const textCache = new Map();
  const planBaselines = new Map();
  const modalStack = [];

  const make = (tag, className = '', text = null) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== null) node.textContent = String(text);
    return node;
  };
  const button = (text, handler, className = 'st-button') => {
    const node = make('button', className, text);
    node.type = 'button';
    if (handler) node.addEventListener('click', handler);
    return node;
  };
  const heading = (text, level = 3) => make(`h${level}`, 'st-heading', text);
  const msg = (text, className = 'st-muted') => make('p', className, text);
  const safeRun = (callback) => async (event) => {
    try { await callback(event); }
    catch (error) {
      console.warn('Personal study operation failed:', error?.message || error);
      host.toast('સાચવવામાં સમસ્યા આવી. કૃપા કરીને ફરી પ્રયત્ન કરો.');
    }
  };
  const all = (prefix) => personal.entries(prefix)
    .map(([key, value]) => ({ ...value, id: value?.id || key.slice(prefix.length) }))
    .filter((value) => value && typeof value.id === 'string');
  const plans = () => all('plan:').filter((value) => Array.isArray(value.items))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const annotations = () => all('annotation:').filter((value) => typeof value.quote === 'string')
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const labelFor = (value) => [value.sourcePath, value.sourceTitle].filter(Boolean).join(' · ');
  const topicFor = (id) => host.getTopic(id);

  function field(label, value = '', { multiline = false, rows = 3, maxLength = 100000, placeholder = '' } = {}) {
    const wrap = make('label', 'st-field');
    wrap.append(make('span', '', label));
    const input = make(multiline ? 'textarea' : 'input');
    if (!multiline) input.type = 'text';
    else input.rows = rows;
    input.value = value || '';
    input.maxLength = maxLength;
    input.placeholder = placeholder;
    wrap.append(input);
    return { wrap, input };
  }

  function makeDialog(id, title, wide = false) {
    const dialog = make('dialog', `st-dialog${wide ? ' st-dialog-wide' : ''}`);
    dialog.id = id;
    const card = make('section', 'st-dialog-card');
    const header = make('header', 'st-dialog-header');
    const titleNode = heading(title, 2);
    titleNode.id = `${id}-title`;
    dialog.setAttribute('aria-labelledby', titleNode.id);
    const close = button('✕', () => closeDialog(dialog), 'st-icon-button');
    close.setAttribute('aria-label', 'બંધ કરો');
    header.append(titleNode, close);
    const body = make('div', 'st-dialog-body');
    card.append(header, body);
    dialog.append(card);
    doc.body.append(dialog);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeDialog(dialog);
    });
    dialog.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') event.stopPropagation();
    });
    dialog.addEventListener('close', () => {
      const index = modalStack.indexOf(dialog);
      if (index >= 0) modalStack.splice(index, 1);
    });
    return { dialog, body, title: titleNode };
  }

  function openDialog(part) {
    selectionBar.hidden = true;
    if (!part.dialog.open) {
      part.dialog.showModal();
      modalStack.push(part.dialog);
    }
  }
  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
    const index = modalStack.indexOf(dialog);
    if (index >= 0) modalStack.splice(index, 1);
  }
  function closeAll() {
    for (const dialog of [...modalStack].reverse()) closeDialog(dialog);
  }

  const plansPart = makeDialog('stPlansDialog', 'આજની કથા', true);
  const highlightsPart = makeDialog('stHighlightsDialog', 'મારી હાઇલાઇટ અને નોંધો', true);
  const selectionPart = makeDialog('stSelectionDialog', 'વ્યક્તિગત હાઇલાઇટ / નોંધ');
  const pickerPart = makeDialog('stPickerDialog', 'કથામાં ઉમેરો');
  const readingPart = makeDialog('stReadingDialog', 'મારી તૈયાર કથા', true);

  let homeActions = doc.getElementById('personalToolsBar');
  if (!homeActions) {
    homeActions = make('div', 'st-home-actions');
    doc.querySelector('.home-controls')?.append(homeActions);
  }
  const plansButton = button('આજની કથા', () => { renderPlanList(); openDialog(plansPart); });
  plansButton.id = 'stPlansButton';
  const highlightsButton = button('મારી હાઇલાઇટ', () => { renderAnnotationList(); openDialog(highlightsPart); });
  highlightsButton.id = 'stHighlightsButton';
  homeActions.append(plansButton, highlightsButton);

  const readerActions = doc.querySelector('.reader-topbar-actions');
  const highlightButton = button('▰', () => {
    const selection = captureSelection() || capturedSelection;
    if (!selection || !topicFor(selection.topicId)) {
      host.toast('વાંચનમાંથી શબ્દો કે ફકરો પસંદ કરો, પછી હાઇલાઇટ દબાવો.');
      return;
    }
    openAnnotationEditor(selection, reanchorId ? personal.get(`annotation:${reanchorId}`) : null);
  }, 'icon-btn st-reader-button');
  highlightButton.id = 'stHighlightSelectionButton';
  highlightButton.title = 'પસંદ કરેલા લખાણની હાઇલાઇટ / નોંધ';
  highlightButton.setAttribute('aria-label', highlightButton.title);
  highlightButton.addEventListener('pointerdown', (event) => {
    const selection = captureSelection();
    if (selection) capturedSelection = selection;
    if (event.pointerType !== 'touch') event.preventDefault();
  });
  const addButton = button('＋ કથા', () => {
    const selection = captureSelection() || capturedSelection;
    if (selection && topicFor(selection.topicId)) {
      openPlanPicker(createPlanItem(topicFor(selection.topicId), selection));
    } else addTopicToPlan(state.activeTopicId);
  }, 'st-reader-add');
  addButton.id = 'stAddToPlanButton';
  addButton.title = 'પસંદ કરેલો ભાગ અથવા આ પ્રકરણ કથામાં ઉમેરો';
  addButton.addEventListener('pointerdown', () => {
    const selection = captureSelection();
    if (selection) capturedSelection = selection;
  });
  readerActions?.append(highlightButton, addButton);

  const selectionBar = make('div', 'st-selection-bar');
  selectionBar.id = 'stSelectionBar';
  selectionBar.hidden = true;
  selectionBar.dataset.studyUi = '';
  selectionBar.setAttribute('role', 'toolbar');
  selectionBar.setAttribute('aria-label', 'પસંદ કરેલા લખાણ માટે');
  const selectHighlight = button('હાઇલાઇટ / નોંધ', () => {
    if (capturedSelection) openAnnotationEditor(capturedSelection, reanchorId ? personal.get(`annotation:${reanchorId}`) : null);
  });
  const selectPlan = button('કથામાં ઉમેરો', () => {
    if (capturedSelection) openPlanPicker(createPlanItem(topicFor(capturedSelection.topicId), capturedSelection));
  });
  const dismissSelection = button('✕', () => { selectionBar.hidden = true; capturedSelection = null; }, 'st-icon-button');
  dismissSelection.setAttribute('aria-label', 'પસંદગીના વિકલ્પો બંધ કરો');
  for (const control of [selectHighlight, selectPlan]) {
    control.addEventListener('pointerdown', (event) => event.preventDefault());
  }
  selectionBar.append(selectHighlight, selectPlan, dismissSelection);
  doc.body.append(selectionBar);

  function textMap(root) {
    const walker = doc.createTreeWalker(root, win.NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        return node.parentElement?.closest('script,style,[data-study-ui]')
          ? win.NodeFilter.FILTER_REJECT : win.NodeFilter.FILTER_ACCEPT;
      },
    });
    const entries = [];
    let text = '';
    let node;
    while ((node = walker.nextNode())) {
      entries.push({ node, start: text.length, end: text.length + node.data.length });
      text += node.data;
    }
    return { text, entries };
  }

  function bodyForTopic(id) {
    return [...el.chaptersContainer.querySelectorAll('.chapter-block')]
      .find((node) => node.dataset.topicId === id)?.querySelector('.article-body') || null;
  }

  function renderedText(topic) {
    if (!topic) return null;
    const cacheKey = `${topic.id}:${textFingerprint(String(topic.content || ''))}:${topic.format || '.md'}`;
    if (textCache.has(cacheKey)) return textCache.get(cacheKey);
    const body = make('div');
    if (topic.format === '.txt') body.textContent = topic.content || '';
    else body.innerHTML = host.renderMarkdown(topic.content || '', 'st-anchor-preview').html;
    const text = body.textContent || '';
    if (textCache.size > 200) textCache.clear();
    textCache.set(cacheKey, text);
    return text;
  }

  function captureSelection() {
    if (el.readerScroll.hidden) return null;
    const selection = win.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
    const range = selection.getRangeAt(0);
    const ancestor = (node) => node.nodeType === 1 ? node : node.parentElement;
    const body = ancestor(range.startContainer)?.closest('.article-body');
    if (!body || !el.chaptersContainer.contains(body) || !body.contains(range.endContainer)) return null;
    const topicId = body.closest('.chapter-block')?.dataset.topicId;
    const topic = topicFor(topicId);
    if (!topic) return null;
    const before = doc.createRange();
    before.selectNodeContents(body);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const through = doc.createRange();
    through.selectNodeContents(body);
    through.setEnd(range.endContainer, range.endOffset);
    const end = through.toString().length;
    const anchor = createQuoteAnchor(textMap(body).text, start, end);
    if (!anchor.quote || anchor.quote.length > 12000) return null;
    return {
      ...anchor, topicId, sourceTitle: topic.title,
      sourcePath: topic.folderPath || topic.path || '',
      sourceVersion: topic.updatedAt || '', section: topic.section || 'vishay',
    };
  }

  let selectionTimer;
  function updateSelectionBar() {
    if (modalStack.some((dialog) => dialog.open)) return;
    const selection = captureSelection();
    if (!selection) { selectionBar.hidden = true; capturedSelection = null; return; }
    capturedSelection = selection;
    const range = win.getSelection().getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > win.innerHeight) { selectionBar.hidden = true; return; }
    selectionBar.hidden = false;
    const width = Math.min(selectionBar.offsetWidth || 310, win.innerWidth - 16);
    selectionBar.style.left = `${Math.max(8, Math.min(win.innerWidth - width - 8, rect.left))}px`;
    selectionBar.style.top = `${Math.max(8, Math.min(win.innerHeight - selectionBar.offsetHeight - 12, rect.bottom + 8))}px`;
  }
  doc.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(updateSelectionBar, 90);
  });
  el.readerScroll.addEventListener('scroll', () => { selectionBar.hidden = true; }, { passive: true });

  function sourceReference(value) {
    const reference = make('div', 'st-source', labelFor(value));
    if (!reference.textContent) reference.textContent = 'વ્યક્તિગત મુદ્દો';
    return reference;
  }

  function sourceButton(value, anchor = null) {
    const source = topicFor(value.topicId);
    const control = button('મૂળ સંદર્ભ ખોલો', () => {
      if (!source) return;
      closeAll();
      capturedSelection = null;
      host.openTopic(source.id);
      if (anchor) {
        win.requestAnimationFrame(() => win.requestAnimationFrame(() => {
          const body = bodyForTopic(source.id);
          if (!body) return;
          const resolved = resolveQuoteAnchor(textMap(body).text, anchor);
          if (resolved.status !== 'found') {
            host.toast('આ પસંદગીનું સ્થાન ફરી તપાસવું જરૂરી છે.');
            return;
          }
          const entries = textMap(body).entries;
          const entry = entries.find((item) => item.end > resolved.start);
          if (entry) entry.node.parentElement.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }));
      }
    }, 'st-text-button');
    if (!source) {
      control.disabled = true;
      control.textContent = 'મૂળ કથા આ ઉપકરણમાં ઉપલબ્ધ નથી';
    }
    return control;
  }

  function annotationStatus(annotation) {
    const topic = topicFor(annotation.topicId);
    if (!topic) return { status: 'unavailable' };
    return resolveQuoteAnchor(renderedText(topic), annotation);
  }
  function statusText(status) {
    if (status === 'unavailable') return 'મૂળ કથા આ ઉપકરણમાં ઉપલબ્ધ નથી; તમારી નોંધ સાચવેલી છે.';
    if (status === 'ambiguous') return 'આ લખાણ એકથી વધુ જગ્યાએ છે. સ્થાન ફરી પસંદ કરો.';
    return 'મૂળ લખાણ બદલાયું છે. હાઇલાઇટનું સ્થાન ફરી પસંદ કરો.';
  }

  function openAnnotationEditor(selection, existing = null) {
    const existingBaseline = existing ? recordSignature(personal.get(`annotation:${existing.id}`)) : null;
    const model = {
      ...(existing ? clone(existing) : {}),
      ...(selection ? clone(selection) : {}),
      id: existing?.id || newId(),
      color: STUDY_COLORS.includes(existing?.color) ? existing.color : 'yellow',
      tag: STUDY_TAGS.includes(existing?.tag) ? existing.tag : STUDY_TAGS[0],
      note: existing?.note || '',
    };
    if (!model.quote) return;
    openedAnnotationId = model.id;
    annotationView = 'editor';
    selectionPart.title.textContent = existing ? 'હાઇલાઇટ / નોંધ સુધારો' : 'વ્યક્તિગત હાઇલાઇટ / નોંધ';
    selectionPart.body.replaceChildren();
    const quote = make('blockquote', 'st-quote', model.quote);
    selectionPart.body.append(sourceReference(model), quote);

    const colors = make('fieldset', 'st-colors');
    colors.append(make('legend', '', 'હાઇલાઇટનો રંગ'));
    for (const [color, label] of [['yellow', 'પીળો'], ['green', 'લીલો'], ['blue', 'વાદળી']]) {
      const wrap = make('label', `st-color-choice st-color-${color}`);
      const radio = make('input');
      radio.type = 'radio'; radio.name = 'stHighlightColor'; radio.value = color;
      radio.checked = model.color === color;
      radio.addEventListener('change', () => { model.color = color; });
      wrap.append(radio, make('span', '', label)); colors.append(wrap);
    }
    const tagField = make('label', 'st-field');
    tagField.append(make('span', '', 'ટૅગ'));
    const tagSelect = make('select');
    for (const tag of STUDY_TAGS) {
      const option = make('option', '', tag); option.value = tag; tagSelect.append(option);
    }
    tagSelect.value = model.tag;
    tagSelect.addEventListener('change', () => { model.tag = tagSelect.value; });
    tagField.append(tagSelect);
    const note = field('મારી સમજણ / નોંધ', model.note, { multiline: true, rows: 4, maxLength: 50000 });
    note.input.addEventListener('input', () => { model.note = note.input.value; });
    const actions = make('div', 'st-actions');
    const save = button('સાચવો', safeRun(async () => {
      save.disabled = true;
      try {
        const changedElsewhere = existing && recordSignature(personal.get(`annotation:${existing.id}`)) !== existingBaseline;
        if (changedElsewhere) model.id = newId();
        model.updatedAt = new Date().toISOString();
        await personal.set(`annotation:${model.id}`, model);
        reanchorId = null; capturedSelection = null;
        win.getSelection()?.removeAllRanges();
        closeDialog(selectionPart.dialog);
        if (highlightsPart.dialog.open) renderAnnotationList();
        afterRender(); refreshCounts();
        host.toast(changedElsewhere ? 'નોંધ બીજી જગ્યાએ બદલાઈ હતી. તમારી નોંધ અલગ નકલમાં સાચવી છે.' : 'તમારી હાઇલાઇટ અને નોંધ સાચવાઈ.');
      } finally { save.disabled = false; }
    }), 'st-button st-primary');
    actions.append(save);
    if (existing) {
      actions.append(button('સ્થાન ફરી પસંદ કરો', () => {
        reanchorId = model.id;
        closeAll();
        const topic = topicFor(model.topicId);
        if (topic) host.openTopic(topic.id);
        host.toast('સાચો ફકરો પસંદ કરીને હાઇલાઇટ બટન દબાવો.');
      }));
      actions.append(button('દૂર કરો', safeRun(async () => {
        if (recordSignature(personal.get(`annotation:${existing.id}`)) !== existingBaseline) {
          host.toast('આ નોંધમાં બીજો ફેરફાર આવ્યો છે. નવી નોંધ જોઈને ફરી પ્રયત્ન કરો.');
          closeDialog(selectionPart.dialog); renderAnnotationList(); openDialog(highlightsPart); return;
        }
        if (!win.confirm('આ વ્યક્તિગત હાઇલાઇટ અને તેની નોંધ દૂર કરવી છે? મૂળ કથા બદલાશે નહીં.')) return;
        await personal.remove(`annotation:${model.id}`);
        closeDialog(selectionPart.dialog);
        if (highlightsPart.dialog.open) renderAnnotationList();
        afterRender(); refreshCounts();
      }), 'st-button st-danger'));
    }
    selectionPart.body.append(colors, tagField, note.wrap,
      msg('આ તમારી વ્યક્તિગત નોંધ છે. મૂળ શાસ્ત્રનું લખાણ બદલાતું નથી.'), actions);
    openDialog(selectionPart);
  }

  function renderAnnotationList() {
    annotationView = 'list';
    highlightsPart.body.replaceChildren();
    const filterWrap = make('label', 'st-field');
    filterWrap.append(make('span', '', 'ટૅગ મુજબ જુઓ'));
    const filter = make('select');
    const allOption = make('option', '', 'બધી હાઇલાઇટ'); allOption.value = ''; filter.append(allOption);
    for (const tag of STUDY_TAGS) { const option = make('option', '', tag); option.value = tag; filter.append(option); }
    filter.value = selectedTag;
    filter.addEventListener('change', () => { selectedTag = filter.value; renderAnnotationList(); });
    filterWrap.append(filter);
    highlightsPart.body.append(filterWrap);
    const items = annotations().filter((item) => !selectedTag || item.tag === selectedTag);
    if (!items.length) {
      highlightsPart.body.append(msg('કથા વાંચતાં ઉપયોગી વાક્ય પસંદ કરો અને “હાઇલાઇટ / નોંધ” દબાવો. તમારી પસંદગીઓ અહીં દેખાશે.', 'st-empty'));
    }
    for (const item of items) {
      const card = make('article', `st-study-card st-annotation-card st-color-${STUDY_COLORS.includes(item.color) ? item.color : 'yellow'}`);
      const top = make('div', 'st-card-top');
      top.append(make('span', 'st-tag', item.tag || STUDY_TAGS[0]), sourceReference(item));
      card.append(top, make('blockquote', 'st-quote', item.quote));
      if (item.note) card.append(msg(item.note, 'st-personal-note'));
      const resolved = annotationStatus(item);
      if (resolved.status !== 'found') card.append(msg(statusText(resolved.status), 'st-notice'));
      const actions = make('div', 'st-actions');
      actions.append(sourceButton(item, item), button('નોંધ સુધારો', () => openAnnotationEditor(null, item)));
      actions.append(button('કથામાં ઉમેરો', () => {
        const topic = topicFor(item.topicId) || { id: item.topicId, title: item.sourceTitle, folderPath: item.sourcePath, section: item.section, updatedAt: item.sourceVersion };
        const planItem = createPlanItem(topic, item);
        planItem.note = item.note || '';
        openPlanPicker(planItem);
      }));
      card.append(actions); highlightsPart.body.append(card);
    }
  }

  async function savePlan(plan) {
    const present = personal.get(`plan:${plan.id}`);
    const baseline = planBaselines.get(plan.id);
    if (baseline !== undefined && recordSignature(present) !== baseline) {
      // An editor can remain open during cloud sync. Preserve both preparations.
      plan.id = newId();
      plan.title = `${plan.title || 'મારી કથા'} — મારી નકલ`;
      if (currentPlan === plan) activePlanId = plan.id;
      host.toast('બીજી જગ્યાએ કથા બદલાઈ હતી. તમારી તૈયારી અલગ નકલમાં સાચવી છે.');
    }
    plan.updatedAt = new Date().toISOString();
    const pending = personal.set(`plan:${plan.id}`, clone(plan));
    planBaselines.set(plan.id, recordSignature(personal.get(`plan:${plan.id}`)));
    await pending;
    refreshCounts();
  }
  function persistPlanField(plan, key, input) {
    input.addEventListener('input', safeRun(async () => {
      plan[key] = input.value;
      await savePlan(plan);
    }));
  }

  function newPlanForm(onCreate) {
    const form = make('form', 'st-new-plan');
    const title = field('કથાનું નામ', '', { maxLength: 240, placeholder: 'દા.ત. સત્સંગનો મહિમા' });
    title.input.required = true;
    const create = make('button', 'st-button st-primary', 'નવી કથા બનાવો');
    create.type = 'submit';
    form.append(title.wrap, create);
    form.addEventListener('submit', safeRun(async (event) => {
      event.preventDefault();
      const name = title.input.value.trim();
      if (!name) return;
      create.disabled = true;
      try {
        const plan = { id: newId(), title: name, items: [], introduction: '', notes: '', conclusion: '', updatedAt: new Date().toISOString() };
        await savePlan(plan);
        await onCreate(plan);
      } finally { create.disabled = false; }
    }));
    return form;
  }

  function renderPlanList() {
    planView = 'list'; activePlanId = null; currentPlan = null;
    plansPart.title.textContent = 'આજની કથા';
    plansPart.body.replaceChildren();
    plansPart.body.append(msg('અલગ શાસ્ત્રોના પ્રસંગો, કીર્તન અને પોતાના મુદ્દાઓ ગોઠવીને કથા તૈયાર કરો.'));
    plansPart.body.append(newPlanForm((plan) => renderPlanEditor(plan.id)));
    const list = plans();
    if (!list.length) plansPart.body.append(msg('હજી કોઈ કથા તૈયાર કરેલી નથી. ઉપર નામ આપીને શરૂઆત કરો.', 'st-empty'));
    for (const plan of list) {
      const card = make('article', 'st-study-card');
      card.append(heading(plan.title || 'મારી કથા'), msg(`${plan.items.length.toLocaleString('gu-IN')} મુદ્દા / પ્રસંગ`));
      const actions = make('div', 'st-actions');
      actions.append(button('ગોઠવો / સુધારો', () => renderPlanEditor(plan.id)),
        button('સતત વાંચો', () => openPlanReading(plan.id), 'st-button st-primary'));
      card.append(actions); plansPart.body.append(card);
    }
  }

  function renderPlanEditor(id) {
    const stored = personal.get(`plan:${id}`);
    if (!stored || !Array.isArray(stored.items)) { renderPlanList(); return; }
    planView = 'editor'; activePlanId = id; currentPlan = clone(stored);
    currentPlan.id = id;
    planBaselines.set(id, recordSignature(stored));
    const plan = currentPlan;
    plansPart.title.textContent = 'મારી કથા ગોઠવો';
    plansPart.body.replaceChildren();
    const topActions = make('div', 'st-actions');
    topActions.append(button('‹ બધી કથાઓ', renderPlanList, 'st-text-button'),
      button('સતત વાંચો', () => openPlanReading(plan.id), 'st-button st-primary'));
    const title = field('કથાનું નામ', plan.title, { maxLength: 240 });
    const introduction = field('પ્રારંભના મુદ્દા', plan.introduction || '', { multiline: true });
    persistPlanField(plan, 'title', title.input);
    persistPlanField(plan, 'introduction', introduction.input);
    plansPart.body.append(topActions, title.wrap, introduction.wrap,
      msg('ફેરફારો આપોઆપ સાચવાય છે. ગ્રંથ વાંચતાં “＋ કથા” દબાવી પ્રસંગ ઉમેરો.', 'st-save-hint'));
    const itemsContainer = make('div', 'st-plan-items');
    plansPart.body.append(itemsContainer);

    const drawItems = () => {
      itemsContainer.replaceChildren();
      if (!plan.items.length) itemsContainer.append(msg('પ્રસંગ ઉમેરવા આ વિન્ડો બંધ કરીને કથા ખોલો. પોતાનો મુદ્દો નીચેના બટનથી ઉમેરી શકાય.', 'st-empty'));
      plan.items.forEach((item, index) => {
        const card = make('article', 'st-study-card st-plan-item');
        card.dataset.planItemId = item.id;
        const top = make('div', 'st-card-top');
        top.append(make('span', 'st-order', (index + 1).toLocaleString('gu-IN')), sourceReference(item));
        card.append(top);
        const itemHeading = field('મુદ્દાનું શીર્ષક', item.heading || '', { maxLength: 240, placeholder: item.sourceTitle || 'મારો મુદ્દો' });
        itemHeading.input.addEventListener('input', safeRun(async () => { item.heading = itemHeading.input.value; await savePlan(plan); }));
        card.append(itemHeading.wrap);
        if (item.quote) card.append(make('blockquote', 'st-quote', item.quote));
        else if (item.kind === 'chapter') card.append(msg('આખું પ્રકરણ ઉમેરેલું છે. “સતત વાંચો”માં તેનું લખાણ દેખાશે.', 'st-save-hint'));
        const note = field(item.kind === 'note' ? 'મારો મુદ્દો / લખાણ' : 'મારી સમજણ / રજૂઆતના મુદ્દા', item.note || '', { multiline: true, rows: 3 });
        note.input.addEventListener('input', safeRun(async () => { item.note = note.input.value; await savePlan(plan); }));
        card.append(note.wrap);
        const actions = make('div', 'st-actions');
        const moveUp = button('↑ ઉપર', safeRun(async () => {
          plan.items = reorderPlanItems(plan.items, item.id, -1); await savePlan(plan); drawItems();
          itemsContainer.querySelector(`[data-plan-item-id="${item.id.replace(/[^a-zA-Z0-9_-]/g, '')}"] button`)?.focus();
        }));
        const moveDown = button('↓ નીચે', safeRun(async () => {
          plan.items = reorderPlanItems(plan.items, item.id, 1); await savePlan(plan); drawItems();
        }));
        moveUp.disabled = index === 0; moveDown.disabled = index === plan.items.length - 1;
        moveUp.setAttribute('aria-label', `${index + 1} નંબરનો મુદ્દો ઉપર કરો`);
        moveDown.setAttribute('aria-label', `${index + 1} નંબરનો મુદ્દો નીચે કરો`);
        actions.append(moveUp, moveDown);
        if (item.topicId) actions.append(sourceButton(item, item.anchor));
        actions.append(button('દૂર કરો', safeRun(async () => {
          if (!win.confirm('આ મુદ્દો કથાની તૈયારીમાંથી દૂર કરવો છે?')) return;
          plan.items = plan.items.filter((entry) => entry.id !== item.id);
          await savePlan(plan); drawItems();
        }), 'st-text-button st-danger'));
        card.append(actions); itemsContainer.append(card);
      });
    };
    drawItems();
    const addOwn = button('＋ મારો મુદ્દો ઉમેરો', safeRun(async () => {
      plan.items.push({ id: newId(), kind: 'note', heading: '', note: '', sourceTitle: '', sourcePath: '', quote: '', markdown: '', addedAt: new Date().toISOString() });
      await savePlan(plan); drawItems();
      const last = itemsContainer.lastElementChild;
      last?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      last?.querySelector('input')?.focus();
    }));
    const notes = field('કથાની વધારાની નોંધ', plan.notes || '', { multiline: true });
    const conclusion = field('અંતિમ સાર', plan.conclusion || '', { multiline: true });
    persistPlanField(plan, 'notes', notes.input); persistPlanField(plan, 'conclusion', conclusion.input);
    const remove = button('આ તૈયાર કથા દૂર કરો', safeRun(async () => {
      if (planBaselines.get(plan.id) !== recordSignature(personal.get(`plan:${plan.id}`))) {
        host.toast('આ કથામાં બીજો ફેરફાર આવ્યો છે. નવી તૈયારી જોઈને ફરી પ્રયત્ન કરો.');
        renderPlanEditor(plan.id); return;
      }
      if (!win.confirm(`“${plan.title || 'મારી કથા'}” અને તેની તૈયારી દૂર કરવી છે? મૂળ ગ્રંથો બદલાશે નહીં.`)) return;
      await personal.remove(`plan:${plan.id}`); renderPlanList(); refreshCounts();
    }), 'st-text-button st-danger');
    plansPart.body.append(addOwn, notes.wrap, conclusion.wrap, remove);
  }

  function openPlanPicker(item) {
    if (!item) return;
    pickerItem = clone(item);
    pickerPart.body.replaceChildren();
    pickerPart.body.append(sourceReference(item));
    if (item.quote) pickerPart.body.append(make('blockquote', 'st-quote', item.quote));
    else pickerPart.body.append(msg('આ પ્રકરણનું હાલનું લખાણ સંદર્ભ સાથે તમારી તૈયાર કથામાં ઉમેરાશે.'));
    const list = plans();
    if (list.length) pickerPart.body.append(heading('કઈ કથામાં ઉમેરવું?'));
    for (const plan of list) {
      pickerPart.body.append(button(plan.title || 'મારી કથા', safeRun(async () => {
        await appendToPlan(plan.id, pickerItem);
      }), 'st-button st-plan-choice'));
    }
    pickerPart.body.append(newPlanForm(async (plan) => { await appendToPlan(plan.id, pickerItem); }));
    openDialog(pickerPart);
  }

  async function appendToPlan(id, item) {
    const stored = personal.get(`plan:${id}`);
    if (!stored || !Array.isArray(stored.items)) return;
    const plan = clone(stored);
    planBaselines.set(id, recordSignature(stored));
    plan.items.push({ ...clone(item), id: newId() });
    await savePlan(plan);
    capturedSelection = null;
    win.getSelection()?.removeAllRanges();
    closeDialog(pickerPart.dialog);
    if (plansPart.dialog.open) {
      if (planView === 'editor' && activePlanId === id) renderPlanEditor(id);
      else if (planView === 'list') renderPlanList();
    }
    host.toast(`“${plan.title || 'મારી કથા'}”માં ઉમેરાયું.`);
  }

  function addTopicToPlan(topicId) {
    const topic = topicFor(topicId);
    if (!topic) { host.toast('પહેલાં કથા અથવા પ્રકરણ ખોલો.'); return; }
    openPlanPicker(createPlanItem(topic));
  }

  function openPlanReading(id) {
    const plan = personal.get(`plan:${id}`);
    if (!plan || !Array.isArray(plan.items)) return;
    readingPart.title.textContent = plan.title || 'મારી તૈયાર કથા';
    readingPart.body.replaceChildren();
    const actions = make('div', 'st-actions');
    actions.append(button('ગોઠવો / સુધારો', () => {
      closeDialog(readingPart.dialog); renderPlanEditor(id); openDialog(plansPart);
    }));
    readingPart.body.append(actions);
    const addPersonalText = (title, text) => {
      if (!text) return;
      const box = make('section', 'st-preparation-note');
      box.append(heading(title), msg(text, 'st-personal-note'));
      readingPart.body.append(box);
    };
    addPersonalText('પ્રારંભના મુદ્દા', plan.introduction);
    if (!plan.items.length) readingPart.body.append(msg('આ કથામાં હજી પ્રસંગો ઉમેરવાના બાકી છે.', 'st-empty'));
    for (const [index, item] of plan.items.entries()) {
      const section = make('section', 'st-reading-item');
      section.append(heading(`${(index + 1).toLocaleString('gu-IN')}. ${item.heading || item.sourceTitle || 'મારો મુદ્દો'}`, 2));
      if (item.topicId) section.append(sourceReference(item));
      if (item.kind === 'chapter') {
        const body = make('div', 'article-body st-snapshot-body');
        if (item.format === '.txt') { body.textContent = item.markdown || ''; body.classList.add('st-plain-text'); }
        else body.innerHTML = host.renderMarkdown(item.markdown || '', `st-plan-${index}`).html;
        section.append(body);
      } else if (item.quote) section.append(make('blockquote', 'st-quote st-reading-quote', item.quote));
      if (item.note) {
        const own = make('div', 'st-preparation-note');
        own.append(make('span', 'st-tag', item.kind === 'note' ? 'મારો મુદ્દો' : 'મારી સમજણ'), msg(item.note, 'st-personal-note'));
        section.append(own);
      }
      const source = topicFor(item.topicId);
      if (source && item.sourceVersion && source.updatedAt !== item.sourceVersion) {
        section.append(msg('મૂળમાં પછીથી ફેરફાર થયો છે. અહીં ઉમેરતી વખતે સાચવેલું લખાણ દેખાય છે.', 'st-notice'));
      }
      if (item.topicId) section.append(sourceButton(item, item.anchor));
      readingPart.body.append(section);
    }
    addPersonalText('વધારાની નોંધ', plan.notes);
    addPersonalText('અંતિમ સાર', plan.conclusion);
    openDialog(readingPart);
  }

  function clearOwnHighlights(body) {
    for (const mark of [...body.querySelectorAll('mark.st-highlight')].reverse()) {
      mark.replaceWith(...mark.childNodes);
    }
  }
  function wrapRange(body, resolved, item) {
    const segments = textMap(body).entries.filter((entry) => entry.end > resolved.start && entry.start < resolved.end);
    for (const segment of segments.reverse()) {
      const range = doc.createRange();
      range.setStart(segment.node, Math.max(0, resolved.start - segment.start));
      range.setEnd(segment.node, Math.min(segment.node.data.length, resolved.end - segment.start));
      if (range.collapsed) continue;
      const mark = make('mark', `st-highlight st-color-${STUDY_COLORS.includes(item.color) ? item.color : 'yellow'}`);
      mark.dataset.annotationId = item.id;
      mark.tabIndex = 0;
      mark.setAttribute('role', 'button');
      mark.setAttribute('aria-label', `${item.tag || 'હાઇલાઇટ'}${item.note ? ': ' + item.note.slice(0, 100) : ' — નોંધ જુઓ'}`);
      mark.title = item.note || item.tag || 'વ્યક્તિગત હાઇલાઇટ';
      range.surroundContents(mark);
    }
  }
  function afterRender() {
    const list = annotations();
    for (const chapter of el.chaptersContainer.querySelectorAll('.chapter-block')) {
      const body = chapter.querySelector('.article-body');
      if (!body) continue;
      clearOwnHighlights(body);
      const text = textMap(body).text;
      for (const item of list.filter((entry) => entry.topicId === chapter.dataset.topicId).reverse()) {
        const resolved = resolveQuoteAnchor(text, item);
        if (resolved.status === 'found') wrapRange(body, resolved, item);
      }
    }
    // Selection belongs to the previous rendered text until the user selects again.
    if (capturedSelection) {
      const body = bodyForTopic(capturedSelection.topicId);
      if (!body || textFingerprint(textMap(body).text) !== capturedSelection.textFingerprint) capturedSelection = null;
    }
  }
  el.chaptersContainer.addEventListener('click', (event) => {
    const mark = event.target.closest?.('mark.st-highlight');
    if (!mark || !win.getSelection()?.isCollapsed) return;
    const annotation = personal.get(`annotation:${mark.dataset.annotationId}`);
    if (annotation) openAnnotationEditor(null, annotation);
  });
  el.chaptersContainer.addEventListener('keydown', (event) => {
    if (!['Enter', ' '].includes(event.key)) return;
    const mark = event.target.closest?.('mark.st-highlight');
    if (!mark) return;
    event.preventDefault();
    const annotation = personal.get(`annotation:${mark.dataset.annotationId}`);
    if (annotation) openAnnotationEditor(null, annotation);
  });

  function refreshCounts() {
    const planCount = plans().length;
    const count = annotations().length;
    plansButton.textContent = `આજની કથા${planCount ? ` · ${planCount.toLocaleString('gu-IN')}` : ''}`;
    highlightsButton.textContent = `મારી હાઇલાઇટ${count ? ` · ${count.toLocaleString('gu-IN')}` : ''}`;
  }
  function refresh() {
    refreshCounts();
    afterRender();
    if (plansPart.dialog.open && planView === 'list') renderPlanList();
    if (highlightsPart.dialog.open && !selectionPart.dialog.open) renderAnnotationList();
  }
  function hasOpenPanel() {
    return modalStack.some((dialog) => dialog.open) || !selectionBar.hidden;
  }
  function closePanel() {
    const opened = [...modalStack].reverse().find((dialog) => dialog.open);
    if (opened) { closeDialog(opened); return true; }
    if (!selectionBar.hidden) { selectionBar.hidden = true; return true; }
    return false;
  }

  const unsubscribe = personal.subscribe((change) => {
    if (!change?.keys || change.keys.some((key) => key.startsWith('plan:') || key.startsWith('annotation:'))) refresh();
  });
  const observer = new win.MutationObserver(() => afterRender());
  observer.observe(el.chaptersContainer, { childList: true });
  refreshCounts();

  return {
    afterRender, refresh, hasOpenPanel, closePanel, addTopicToPlan,
    openPlans() { renderPlanList(); openDialog(plansPart); },
    openHighlights() { renderAnnotationList(); openDialog(highlightsPart); },
    destroy() { observer.disconnect(); unsubscribe?.(); closeAll(); },
  };
}
