/* Revision-aware source editing. Personal study data lives in personal-data.js. */
export function topicFromFirestore(doc) {
  const f = doc.fields || {};
  const str = (key, fallback = '') => f[key]?.stringValue ?? fallback;
  return {
    id: doc.name.split('/').pop(), title: str('title'), content: str('content'),
    section: str('section', 'vishay'), folderPath: str('folderPath'),
    format: str('format', '.md'), updatedAt: str('updatedAt'),
    sourceHash: str('sourceHash'), editOrigin: str('editOrigin'),
    remoteUpdateTime: doc.updateTime || '', isLocalDraft: false,
  };
}

export function buildEditedTopic(existing, title, content, now = Date.now()) {
  return {
    ...existing, title, content, updatedAt: `edit-${now}`, editOrigin: 'app',
    baseUpdatedAt: existing.pendingSync ? existing.baseUpdatedAt : existing.updatedAt,
    baseTitle: existing.pendingSync ? existing.baseTitle : existing.title,
    baseContent: existing.pendingSync ? existing.baseContent : existing.content,
    pendingSync: !existing.isLocalDraft,
    conflict: existing.conflict || null,
  };
}

export function compareSourceRevision(local, remote) {
  if (!remote) return 'deleted';
  if (local.title === remote.title && local.content === remote.content) return 'same';
  if (local.remoteUpdateTime) {
    return local.remoteUpdateTime === remote.remoteUpdateTime ? 'safe' : 'conflict';
  }
  // Old app caches only have updatedAt. A known baseline is required for writes.
  if (typeof local.baseUpdatedAt === 'string' && local.baseUpdatedAt !== '') {
    const unchanged = local.baseUpdatedAt === remote.updatedAt &&
      (typeof local.baseTitle !== 'string' || local.baseTitle === remote.title) &&
      (typeof local.baseContent !== 'string' || local.baseContent === remote.content);
    return unchanged ? 'safe' : 'conflict';
  }
  return 'conflict';
}

export class SourceConflictError extends Error {
  constructor(remote, deleted = false) {
    super(deleted ? 'SOURCE_DELETED' : 'SOURCE_CHANGED');
    this.name = 'SourceConflictError';
    this.remote = remote;
    this.deleted = deleted;
  }
}

export async function createSourceSync(host) {
  let historyQueue = Promise.resolve();
  let pendingSummary = { saved: 0, failed: 0, conflicts: 0 };
  const base = `https://firestore.googleapis.com/v1/projects/${host.projectId}/databases/(default)/documents/kathas`;
  const userId = () => host.getUserId?.() || 'local';
  const historyKey = () => `source-history-v1:${userId()}`;
  const make = (tag, cls, value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value != null) node.textContent = value;
    return node;
  };
  const button = (text, fn, cls = 'btn-secondary') => {
    const node = make('button', cls, text);
    node.type = 'button';
    node.addEventListener('click', async () => {
      node.disabled = true;
      try { await fn(); } catch (e) { host.toast(e.message || 'ફરી પ્રયત્ન કરો.'); }
      finally { node.disabled = false; }
    });
    return node;
  };

  async function getHistory() {
    await historyQueue.catch(() => {});
    return host.dbGetMeta(historyKey(), { version: 1, topics: {} });
  }
  function remember(topic, label = 'પાછલી આવૃત્તિ') {
    if (!topic || typeof topic.content !== 'string') return Promise.resolve();
    const key = historyKey();
    const snapshot = {
      id: crypto.randomUUID(), title: topic.title || '', content: topic.content,
      format: topic.format || '.md', createdAt: new Date().toISOString(), label,
    };
    historyQueue = historyQueue.catch(() => {}).then(async () => {
      const data = await host.dbGetMeta(key, { version: 1, topics: {} });
      const versions = data.topics[topic.id] || [];
      if (versions.some(v => v.title === snapshot.title && v.content === snapshot.content)) return;
      data.topics[topic.id] = [snapshot, ...versions].slice(0, 15);
      await host.dbSetMeta(key, data);
    });
    return historyQueue;
  }
  async function restoreHistory(incoming) {
    if (!incoming || incoming.version !== 1 || !incoming.topics || typeof incoming.topics !== 'object') return;
    for (const [topicId, versions] of Object.entries(incoming.topics)) {
      if (!Array.isArray(versions) || topicId === '__proto__' || topicId === 'constructor') continue;
      for (const v of versions.slice(0, 15).reverse()) {
        if (typeof v.content === 'string' && typeof v.title === 'string') {
          await remember({ ...v, id: topicId }, 'બેકઅપમાંથી મેળવેલી આવૃત્તિ');
        }
      }
    }
  }
  async function fetchRemote(id, token) {
    const response = await fetch(`${base}/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store',
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`સર્વરનું લખાણ મળી શક્યું નથી (${response.status}).`);
    return topicFromFirestore(await response.json());
  }
  async function patch(topic, token) {
    const remote = await fetchRemote(topic.id, token);
    const decision = compareSourceRevision(topic, remote);
    if (decision === 'same') return { ...remote, pendingSync: false, conflict: null };
    if (decision !== 'safe') throw new SourceConflictError(remote, !remote);
    await remember(remote, 'સુધારા પહેલાંનું સર્વર લખાણ');
    const params = new URLSearchParams();
    for (const key of ['title', 'content', 'updatedAt', 'editOrigin']) params.append('updateMask.fieldPaths', key);
    params.set('currentDocument.updateTime', remote.remoteUpdateTime);
    const response = await fetch(`${base}/${encodeURIComponent(topic.id)}?${params}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ fields: {
        title: { stringValue: topic.title }, content: { stringValue: topic.content },
        updatedAt: { stringValue: topic.updatedAt }, editOrigin: { stringValue: 'app' },
      } }),
    });
    if (!response.ok) {
      let code = '';
      try { code = (await response.json()).error?.status || ''; } catch { /* HTTP status is still available. */ }
      if ([404, 409, 412].includes(response.status) || ['FAILED_PRECONDITION', 'ALREADY_EXISTS', 'ABORTED', 'NOT_FOUND'].includes(code)) {
        const newest = await fetchRemote(topic.id, token);
        throw new SourceConflictError(newest, !newest);
      }
      throw new Error(`સુધારો મોકલી શકાયો નથી (${response.status}).`);
    }
    return { ...topicFromFirestore(await response.json()), pendingSync: false, conflict: null };
  }
  async function preserveFailure(topic, error) {
    const current = (await host.getTopics()).find(t => t.id === topic.id);
    // A newer local edit must never be replaced by an older in-flight request.
    if (!current || current.updatedAt !== topic.updatedAt) return;
    const update = { ...current, pendingSync: true };
    if (error instanceof SourceConflictError) {
      update.conflict = { remote: error.remote, deleted: error.deleted, detectedAt: new Date().toISOString() };
      if (error.remote) await remember(error.remote, 'અન્ય જગ્યાએ સુધારેલી આવૃત્તિ');
    }
    await host.putTopics([update]);
  }
  async function pushPending(token) {
    pendingSummary = { saved: 0, failed: 0, conflicts: 0 };
    const all = await host.getTopics();
    for (const topic of all.filter(t => t.pendingSync && !t.isLocalDraft)) {
      if (topic.conflict) { pendingSummary.conflicts++; continue; }
      try {
        const saved = await patch(topic, token);
        const current = (await host.getTopics()).find(t => t.id === topic.id);
        if (current?.updatedAt === topic.updatedAt) {
          await host.putTopics([saved]);
          pendingSummary.saved++;
        } else if (current?.pendingSync) {
          // Retain the newer text while rebasing only the acknowledged revision.
          await host.putTopics([{ ...current, remoteUpdateTime: saved.remoteUpdateTime,
            baseUpdatedAt: saved.updatedAt, baseTitle: saved.title, baseContent: saved.content }]);
        }
      } catch (error) {
        await preserveFailure(topic, error);
        if (error instanceof SourceConflictError) pendingSummary.conflicts++;
        else pendingSummary.failed++;
      }
    }
    await refreshStatus();
    return pendingSummary;
  }

  const statusButton = button('સુધારાની સ્થિતિ', () => showPending());
  statusButton.id = 'sourceSyncStatusBtn';
  (document.getElementById('personalToolsBar') || document.querySelector('.home-controls')).append(statusButton);
  const historyButton = button('↶', () => openHistory(host.state.activeTopicId), 'icon-btn');
  historyButton.id = 'sourceHistoryBtn';
  historyButton.title = 'પાછલી આવૃત્તિઓ';
  historyButton.setAttribute('aria-label', 'પાછલી આવૃત્તિઓ');
  document.querySelector('.reader-topbar-actions').append(historyButton);
  const dialog = make('dialog', 'upgrade-dialog');
  dialog.id = 'sourceHistoryDialog';
  dialog.setAttribute('aria-labelledby', 'sourceDialogTitle');
  const heading = make('h2', '', 'સુધારાની સ્થિતિ');
  heading.id = 'sourceDialogTitle';
  const header = make('header', 'upgrade-dialog-header');
  header.append(heading, button('બંધ કરો', () => dialog.close()));
  const content = make('div', 'upgrade-dialog-content');
  dialog.append(header, content);
  document.body.append(dialog);
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });
  function open(title) {
    heading.textContent = title;
    content.replaceChildren();
    if (!dialog.open) dialog.showModal();
  }
  function preview(label, topic) {
    const box = make('section', 'source-version-preview');
    box.append(make('h3', '', label));
    if (!topic) box.append(make('p', '', 'આ કથા સર્વરમાંથી દૂર કરવામાં આવી છે.'));
    else {
      box.append(make('strong', '', topic.title));
      box.append(make('pre', 'source-version-text', topic.content));
    }
    return box;
  }
  async function savePrivateCopy(topic) {
    const id = `draft-${crypto.randomUUID()}`;
    const copy = { id, title: `${topic.title} — સાચવેલી નકલ`, content: topic.content,
      section: topic.section || 'vishay', folderPath: '', format: topic.format || '.md',
      isLocalDraft: true, ownerUid: userId(), updatedAt: new Date().toISOString() };
    await host.getPersonal().set(`draft:${id}`, copy);
    await host.putTopics([copy]);
    return copy;
  }
  async function useServer(topic) {
    const remote = topic.conflict?.remote;
    await remember(topic, 'આ ઉપકરણની સાચવેલી આવૃત્તિ');
    if (!remote) {
      await savePrivateCopy(topic);
      await host.deleteTopic(topic.id);
    } else await host.putTopics([{ ...remote, pendingSync: false, conflict: null }]);
    await host.onChanged();
    await refreshStatus();
    await showPending();
  }
  async function keepMine(topic) {
    if (!navigator.onLine) { host.toast('આ પસંદગી મોકલવા ઇન્ટરનેટ જરૂરી છે.'); return; }
    const token = await host.getIdToken();
    if (!token) { host.toast('ફરી લૉગિન કરો.'); return; }
    // The explicit choice applies only to the server version shown in this dialog.
    const shown = topic.conflict?.remote;
    if (!shown) { host.toast('દૂર કરેલી કથાની વ્યક્તિગત નકલ સાચવો.'); return; }
    await remember(topic, 'સંઘર્ષ પહેલાંનું સ્થાનિક લખાણ');
    const rebased = { ...topic, remoteUpdateTime: shown.remoteUpdateTime, baseUpdatedAt: shown.updatedAt,
      baseTitle: shown.title, baseContent: shown.content, conflict: null, pendingSync: true };
    await host.putTopics([rebased]);
    await pushPending(token);
    await host.onChanged();
    await showPending();
  }
  async function showConflict(topic) {
    open('બે જગ્યાએ સુધારો થયો છે');
    content.append(make('p', '', 'બંને લખાણ જોઈને કઈ આવૃત્તિ રાખવી તે પસંદ કરો.'));
    const columns = make('div', 'source-compare');
    columns.append(preview('આ ઉપકરણનું લખાણ', topic), preview('સર્વરનું લખાણ', topic.conflict?.remote));
    content.append(columns);
    const actions = make('div', 'upgrade-dialog-actions');
    if (topic.conflict?.remote) {
      actions.append(button('મારું લખાણ સર્વરમાં રાખો', () => keepMine(topic)));
      actions.append(button('સર્વરની આવૃત્તિ રાખો', () => useServer(topic)));
    }
    actions.append(button('મારી વ્યક્તિગત નકલ સાચવો', async () => {
      await savePrivateCopy(topic);
      if (topic.conflict?.remote) await useServer(topic);
      else { await remember(topic, 'દૂર કરેલી કથાની સ્થાનિક નકલ'); await host.deleteTopic(topic.id); await host.onChanged(); await showPending(); }
      host.toast('તમારું લખાણ વ્યક્તિગત નોંધમાં સાચવ્યું.');
    }));
    content.append(actions);
  }
  async function showPending() {
    open('કથાના સુધારાની સ્થિતિ');
    const pending = (await host.getTopics()).filter(t => t.pendingSync && !t.isLocalDraft);
    if (!pending.length) content.append(make('p', 'upgrade-empty', 'આ ઉપકરણના કથાના કોઈ સુધારા મોકલવાના બાકી નથી.'));
    for (const topic of pending) {
      const row = make('section', 'upgrade-card');
      row.append(make('h3', '', topic.title), make('p', '', topic.conflict ? 'બે આવૃત્તિઓ છે — તમારી પસંદગી જરૂરી છે.' : 'આ ઉપકરણમાં સાચવાયું; સર્વરમાં મોકલવાનું બાકી છે.'));
      if (topic.conflict) row.append(button('બંને આવૃત્તિ જુઓ', () => showConflict(topic)));
      else row.append(button('કથા ખોલો', () => { dialog.close(); host.openTopic(topic.id); }));
      content.append(row);
    }
    if (pending.some(t => !t.conflict)) content.append(button('ફરી સિંક કરો', async () => {
      if (!navigator.onLine) { host.toast('ઇન્ટરનેટ જોડાયા પછી ફરી પ્રયત્ન કરો.'); return; }
      const token = await host.getIdToken();
      if (token) { await pushPending(token); await host.onChanged(); await showPending(); }
    }));
  }
  async function refreshStatus() {
    const pending = (await host.getTopics()).filter(t => t.pendingSync && !t.isLocalDraft);
    statusButton.textContent = pending.length ? `સુધારા બાકી: ${pending.length.toLocaleString('gu-IN')}` : 'કથાના સુધારા';
    statusButton.classList.toggle('has-pending', pending.length > 0);
  }
  async function openHistory(topicId) {
    if (!topicId) return;
    const topic = (await host.getTopics()).find(t => t.id === topicId);
    if (!topic) return;
    open(`પાછલી આવૃત્તિઓ — ${topic.title}`);
    const history = await getHistory();
    const versions = history.topics[topicId] || [];
    if (!versions.length) content.append(make('p', 'upgrade-empty', 'આ અપગ્રેડ પછી કરેલા સુધારાની પાછલી આવૃત્તિઓ અહીં સાચવાશે.'));
    for (const version of versions) {
      const row = make('section', 'upgrade-card');
      row.append(make('h3', '', version.title), make('p', '', `${version.label} · ${new Date(version.createdAt).toLocaleString('gu-IN')}`));
      row.append(button('લખાણ જુઓ', () => {
        open('સાચવેલી આવૃત્તિ');
        content.append(preview(version.label, version));
        content.append(button('આ લખાણ પાછું લાવો', async () => {
          const current = (await host.getTopics()).find(t => t.id === topicId);
          if (!current) { host.toast('મૂળ કથા ઉપલબ્ધ નથી.'); return; }
          await remember(current, 'આવૃત્તિ પાછી લાવતાં પહેલાં');
          const restored = buildEditedTopic(current, version.title, version.content);
          await host.putTopics([restored]);
          if (restored.isLocalDraft) await host.getPersonal().set(`draft:${restored.id}`, restored);
          await host.onChanged();
          await refreshStatus();
          dialog.close();
          host.openTopic(restored.id);
          host.toast(restored.isLocalDraft ? 'વ્યક્તિગત નોંધ પાછી લાવી.' : 'લખાણ પાછું લાવ્યું; સિંક સમયે આવૃત્તિ ચકાસાશે.');
        }, 'btn-primary'));
      }));
      content.append(row);
    }
  }
  await refreshStatus();
  return { patch, pushPending, preserveFailure, remember, getHistory, restoreHistory, refreshStatus,
    openHistory, getSummary: () => pendingSummary,
    hasOpenPanel: () => dialog.open,
    closePanel: () => { if (!dialog.open) return false; dialog.close(); return true; },
  };
}
