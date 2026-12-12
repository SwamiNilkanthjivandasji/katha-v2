/* Autosave only the user's editor session; it never publishes source text. */
export async function createEditorTools(host) {
  let activeKey = null;
  let baseTopic = null;
  let timer = null;
  let saving = Promise.resolve();
  let drafts = {};
  let activeUid = '';
  let dirty = false;
  const uid = () => host.getUserId?.() || 'local';
  const keyFor = id => `editor-drafts-v1:${id}`;
  const recoveryKey = id => `katha-editor-recovery:${id}`;
  const status = document.createElement('p');
  status.className = 'editor-save-status';
  status.id = 'editorSaveStatus';
  status.setAttribute('role', 'status');
  host.el.noteContentInput.insertAdjacentElement('afterend', status);
  const recovery = document.createElement('button');
  recovery.type = 'button';
  recovery.id = 'recoverEditorBtn';
  recovery.className = 'btn-secondary';
  recovery.hidden = true;
  document.getElementById('personalToolsBar').append(recovery);
  const recoveryDialog = document.createElement('dialog');
  recoveryDialog.className = 'upgrade-dialog';
  recoveryDialog.id = 'editorRecoveryDialog';
  recoveryDialog.setAttribute('aria-label', 'અધૂરી નોંધો');
  document.body.append(recoveryDialog);
  function refreshRecovery() {
    const entries = Object.values(drafts).filter(x => x.title?.trim() || x.content?.trim());
    recovery.hidden = entries.length === 0;
    recovery.textContent = `અધૂરી નોંધો: ${entries.length.toLocaleString('gu-IN')}`;
  }
  async function setAccount() {
    if (activeUid) await flush();
    activeUid = uid();
    activeKey = null;
    baseTopic = null;
    dirty = false;
    drafts = await host.dbGetMeta(keyFor(activeUid), {});
    try {
      const quick = JSON.parse(localStorage.getItem(recoveryKey(activeUid)) || 'null');
      if (quick && typeof quick === 'object' && quick.key && quick.draft?.ownerUid === activeUid &&
          (!drafts[quick.key] || quick.draft.updatedAt > drafts[quick.key].updatedAt)) drafts[quick.key] = quick.draft;
    } catch { /* The IndexedDB copy remains usable if recovery storage is corrupt. */ }
    refreshRecovery();
  }
  function snapshot() {
    return { ownerUid: activeUid, editingTopicId: host.state.editingTopicId,
      title: host.el.noteTitleInput.value, content: host.el.noteContentInput.value,
      section: host.state.activeSection, updatedAt: new Date().toISOString(), baseTopic };
  }
  function emergencySave() {
    if (!activeKey || !dirty) return;
    const draft = snapshot();
    drafts[activeKey] = draft;
    try { localStorage.setItem(recoveryKey(activeUid), JSON.stringify({ key: activeKey, draft })); }
    catch { /* Normal IndexedDB autosave continues when localStorage is full. */ }
  }
  function schedule() {
    if (!activeKey) return;
    dirty = true;
    status.textContent = 'સાચવાઈ રહ્યું છે…';
    emergencySave();
    clearTimeout(timer);
    timer = setTimeout(() => flush().catch(() => {}), 400);
  }
  async function flush() {
    clearTimeout(timer);
    if (!activeKey || !dirty) return saving;
    const account = activeUid;
    const key = activeKey;
    const draft = snapshot();
    drafts[key] = draft;
    const savedDrafts = structuredClone(drafts);
    saving = saving.catch(() => {}).then(async () => {
      await host.dbSetMeta(keyFor(account), savedDrafts);
      if (account === activeUid) {
        if (activeKey === key && host.el.noteTitleInput.value === draft.title && host.el.noteContentInput.value === draft.content) dirty = false;
        status.textContent = 'આ ઉપકરણમાં આપોઆપ સાચવાયું';
        refreshRecovery();
      }
    }).catch(error => {
      status.textContent = 'સાચવવામાં સમસ્યા છે — .md ડાઉનલોડથી નકલ રાખો.';
      throw error;
    });
    return saving;
  }
  async function begin(topic = null, forcedKey = null) {
    await flush();
    activeKey = forcedKey || (topic ? `edit:${topic.id}` : `new:${host.state.activeSection}`);
    baseTopic = topic ? structuredClone(topic) : null;
    dirty = false;
    const saved = drafts[activeKey];
    if (saved && saved.ownerUid === activeUid) {
      host.el.noteTitleInput.value = saved.title || '';
      host.el.noteContentInput.value = saved.content || '';
      if (topic && saved.baseTopic?.id === topic.id && typeof saved.baseTopic.content === 'string') baseTopic = saved.baseTopic;
      status.textContent = 'અધૂરી નોંધ પાછી મેળવી';
    } else status.textContent = 'લખતાં આપોઆપ આ ઉપકરણમાં સાચવાશે';
  }
  async function clearSaved() {
    clearTimeout(timer);
    await saving.catch(() => {});
    if (activeKey) delete drafts[activeKey];
    activeKey = null;
    baseTopic = null;
    dirty = false;
    try { localStorage.removeItem(recoveryKey(activeUid)); } catch { /* optional recovery copy */ }
    await host.dbSetMeta(keyFor(activeUid), drafts);
    refreshRecovery();
  }
  async function getDrafts() { try { await flush(); } catch { /* Export the recovery copy even when storage is full. */ } return structuredClone(drafts); }
  async function restoreDrafts(incoming) {
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return;
    for (const [key, draft] of Object.entries(incoming).slice(0, 100)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key) || !draft || typeof draft.title !== 'string' || typeof draft.content !== 'string') continue;
      const safeDraft = { ...draft, ownerUid: activeUid,
        updatedAt: typeof draft.updatedAt === 'string' && Number.isFinite(Date.parse(draft.updatedAt))
          ? draft.updatedAt : new Date().toISOString() };
      if (!drafts[key]) drafts[key] = safeDraft;
      else if (drafts[key].content !== draft.content || drafts[key].title !== draft.title) {
        drafts[`recovered:${crypto.randomUUID()}`] = { ...safeDraft, editingTopicId: null, baseTopic: null };
      }
    }
    await host.dbSetMeta(keyFor(activeUid), drafts);
    refreshRecovery();
  }
  async function recoverDraft(key, draft) {
    const topic = host.state.topics.find(t => t.id === draft.editingTopicId);
    host.state.editingTopicId = topic?.id || null;
    host.state.activeSection = draft.section === 'shastra' ? 'shastra' : 'vishay';
    host.el.noteModalTitle.textContent = topic ? 'અધૂરો સુધારો' : 'અધૂરી કથા નોંધ';
    host.el.noteForm.reset();
    await begin(topic || null, key);
    if (recoveryDialog.open) recoveryDialog.close();
    host.el.noteModal.showModal();
  }
  recovery.addEventListener('click', async () => {
    await flush();
    recoveryDialog.replaceChildren();
    const header = document.createElement('header');
    header.className = 'upgrade-dialog-header';
    const title = document.createElement('h2');
    title.textContent = 'અધૂરી નોંધો';
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'btn-secondary'; close.textContent = 'બંધ કરો';
    close.addEventListener('click', () => recoveryDialog.close());
    header.append(title, close);
    const body = document.createElement('div'); body.className = 'upgrade-dialog-content';
    for (const [key, draft] of Object.entries(drafts).sort((a, b) => String(b[1].updatedAt || '').localeCompare(String(a[1].updatedAt || '')))) {
      const row = document.createElement('section'); row.className = 'upgrade-card';
      const name = document.createElement('h3'); name.textContent = draft.title || 'શીર્ષક વગરની નોંધ';
      const excerpt = document.createElement('p'); excerpt.textContent = (draft.content || '').slice(0, 160);
      const resume = document.createElement('button'); resume.type = 'button'; resume.className = 'btn-primary'; resume.textContent = 'આગળ લખો';
      resume.addEventListener('click', () => recoverDraft(key, draft));
      row.append(name, excerpt, resume); body.append(row);
    }
    recoveryDialog.append(header, body);
    recoveryDialog.showModal();
  });
  host.el.noteTitleInput.addEventListener('input', schedule);
  host.el.noteContentInput.addEventListener('input', schedule);
  host.el.noteModal.addEventListener('close', () => flush().catch(() => {}));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { emergencySave(); flush().catch(() => {}); }
  });
  window.addEventListener('pagehide', () => { emergencySave(); flush().catch(() => {}); });
  await setAccount();
  return { begin, flush, clearSaved, getDrafts, restoreDrafts, setAccount,
    getBaseTopic: () => baseTopic, hasUnfinished: () => dirty || Object.keys(drafts).length > 0,
    hasOpenPanel: () => recoveryDialog.open,
    closePanel: () => { if (!recoveryDialog.open) return false; recoveryDialog.close(); return true; } };
}
