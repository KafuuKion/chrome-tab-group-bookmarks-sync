import { COLORS, isMarker, markerUrl, MARKER_TITLE, scanCloudFolders } from './cloud-links.js';
import { baseTitle, localDate, formatFolderTitle, parseDatedFolderTitle } from './folder-titles.js';
import { inspectMappingRecovery } from './mapping-guard.js';
export const STATE_KEY = 'tabGroupBookmarkSync';
export const SESSION_KEY = 'tabGroupBookmarkSession';
export const SETTLE_MS = 1400;
const ROOT_TITLE = 'Tab Group Sync';
const clone = (value) => structuredClone(value);
const signature = (entries) => JSON.stringify(entries.map((entry) => entry.url).sort());
const folderTitle = baseTitle;
const folderMetadata = (node, record = {}, link = {}) => {
  const datedTitle = !!(record.datedTitle || link.dated);
  const parsed = datedTitle ? parseDatedFolderTitle(node.title) : { title: node.title, date: null };
  return { title: parsed.title === baseTitle(record.title) ? (record.title ?? '') : parsed.title, folderTitle: node.title, ...(datedTitle ? { datedTitle: true, lastSyncedDate: parsed.date } : {}) };
};
const tabEntries = (tabs) => tabs.filter((tab) => !tab.incognito && tab.url).sort((a, b) => a.index - b.index).map((tab) => ({ tabId: tab.id, url: tab.url, title: tab.title || tab.url }));
const sameEntries = (a, b) => JSON.stringify(a.map(({ tabId, url, title }) => ({ tabId, url, title }))) === JSON.stringify(b.map(({ tabId, url, title }) => ({ tabId, url, title })));
const browserSnapshot = (group, entries) => ({ title: group.title || '', entries: entries.map(({ url, title }) => ({ url, title })) });
const sameBrowserSnapshot = (a, b) => a?.title === b.title && Array.isArray(a.entries) && a.entries.length === b.entries.length && a.entries.every((entry, index) => entry.url === b.entries[index].url && entry.title === b.entries[index].title);
const matchesRecord = (record, entries) => [record.entries, record.localSnapshot?.entries].some((list) => list?.length && signature(list) === signature(entries));
const possiblyMatchesRecord = (record, group, entries) => record.requiresConfirmation || record.status === 'active' || [record.title, record.localSnapshot?.title].some((title) => typeof title === 'string' && title === (group.title || '')) || [record.entries, record.localSnapshot?.entries].some((list) => list?.some((old) => entries.some((entry) => entry.url === old.url)));

export class SyncEngine {
  constructor(api, { now = Date.now, uuid = () => crypto.randomUUID() } = {}) {
    this.api = api;
    this.now = now;
    this.uuid = uuid;
    this.queue = Promise.resolve();
    this.revision = 0;
    this.closingWindows = new Set();
    this.removedGroups = new Set();
  }

  // A browser event can arrive while an awaited bookmark operation is running.
  noteChange() { this.revision += 1; }
  noteWindowClosing(id) { this.closingWindows.add(id); this.noteChange(); }
  noteGroupRemoved(id) { this.removedGroups.add(id); this.noteChange(); }
  serial(task) {
    const next = this.queue.then(task);
    this.queue = next.catch(() => {});
    return next;
  }
  async load() {
    if (this.state && this.session) return;
    const stored = await this.api.storage.local.get(STATE_KEY);
    const state = stored[STATE_KEY] ? clone(stored[STATE_KEY]) : { version: 1, records: {}, rootId: null, rootToken: this.uuid() };
    if (state.version !== 1) throw new Error('不支持的映射数据版本，请保留现有书签并检查扩展版本。');
    state.pausedGroups ||= {};
    state.cloudIgnoredIds ||= {};
    for (const record of Object.values(state.records)) {
      // Older cloud reads could replace this cache with remote titles even when an epoch exists.
      // Only a new native observation can establish a reliable local baseline.
      if (record.folderId && !Object.hasOwn(record, 'localSnapshot')) record.localSnapshot = null;
      if (record.localColor === undefined && record.color !== undefined && record.localSnapshot !== null) record.localColor = record.color;
    }
    const sessionData = await this.api.storage.session.get(SESSION_KEY);
    const session = sessionData[SESSION_KEY] ? clone(sessionData[SESSION_KEY]) : { epoch: this.uuid(), bindings: {}, recovery: Object.values(state.records).filter((record) => record.status === 'active' || record.status === 'snapshot').map((record) => record.id), pending: {}, issues: {} };
    session.paused ||= {};
    session.blocked ||= {};
    // Publish the loaded objects only after every required checkpoint succeeds.
    // A failed first save must remain retryable in the same worker.
    if (JSON.stringify(state) !== JSON.stringify(stored[STATE_KEY])) await this.api.storage.local.set({ [STATE_KEY]: state });
    if (JSON.stringify(session) !== JSON.stringify(sessionData[SESSION_KEY])) await this.api.storage.session.set({ [SESSION_KEY]: session });
    this.state = state;
    this.session = session;
  }
  async saveState() { await this.api.storage.local.set({ [STATE_KEY]: this.state }); }
  async saveSession() { await this.api.storage.session.set({ [SESSION_KEY]: this.session }); }
  setCloudEnabled(enabled) {
    return this.serial(async () => {
      await this.load(); const previous = this.cloudEnabled; this.cloudEnabled = enabled;
      try { if (enabled) { await this.refreshFolders(); await this.refreshCloud(); if (!this.cloudConflicts.length) await this.publishCloud(); } }
      catch (error) { this.cloudEnabled = previous; throw error; }
    });
  }
  async refreshCloud() {
    this.cloudConflicts = []; this.cloudFolders = []; this.cloudRecovery = {};
    const tree = await this.api.bookmarks.getTree();
    if (!this.cloudEnabled) { await this.refreshMappingCandidates(tree); return; }
    const folders = scanCloudFolders(tree);
    const before = JSON.stringify(this.state);
    const beforeSession = JSON.stringify(this.session);
    for (const folder of folders) {
      const { node, links } = folder;
      if (folder.valid && this.state.cloudIgnoredIds[links[0].id]) continue;
      const others = folder.valid ? folders.filter((other) => other.node.id !== node.id && other.links.some((link) => link?.id === links[0].id)) : [];
      const local = Object.values(this.state.records).find((record) => record.folderId === node.id);
      if (!folder.valid || others.length || (local && local.id !== links[0].id)) {
        this.cloudConflicts.push({ folderId: node.id, title: node.title, reason: !folder.valid ? '关联标记无效或含多个身份' : others.length ? '同一身份出现在多个folder' : '标记与本机关联不同' });
        continue;
      }
      const link = links[0];
      let record = this.state.records[link.id];
      // Deletion is a local pause decision. A late cloud copy cannot silently resume it.
      if (record?.status === 'deleted') {
        this.cloudRecovery[record.id] = [{ folderId: node.id, title: node.title, tabCount: (node.children || []).filter((child) => child.url && !isMarker(child)).length, color: link.color, syncing: node.syncing ?? null }];
        continue;
      }
      if (record && record.folderId !== node.id) {
        this.cloudConflicts.push({ folderId: node.id, title: node.title, reason: '该身份已关联本机另一folder' });
        continue;
      }
      if (!record) {
        record = { id: link.id, folderId: node.id, ...folderMetadata(node, {}, link), entries: [], status: 'snapshot', localSnapshot: null, requiresConfirmation: true };
        this.state.records[link.id] = record;
        this.session.recovery.push(link.id);
      }
      const boundGroup = Object.entries(this.session.bindings).find(([, id]) => id === record.id)?.[0];
      const stillOpen = boundGroup !== undefined && await this.currentGroup(boundGroup);
      if (!stillOpen && !record.transaction) {
        Object.assign(record, folderMetadata(node, record, link));
        record.color = link.color;
        const oldByBookmark = new Map(record.entries.map((entry) => [entry.bookmarkId, entry]));
        record.entries = (node.children || []).filter((child) => child.url && !isMarker(child)).map((child) => ({ ...(record.epoch === this.session.epoch ? { tabId: oldByBookmark.get(child.id)?.tabId } : {}), url: child.url, title: child.title || child.url, bookmarkId: child.id }));
      }
      this.cloudFolders.push({ id: record.id, folderId: node.id, syncing: node.syncing ?? null });
    }
    if (JSON.stringify(this.state) !== before) await this.saveState();
    if (JSON.stringify(this.session) !== beforeSession) await this.saveSession();
    await this.refreshMappingCandidates(tree);
  }
  async refreshMappingCandidates(tree) {
    const inventory = inspectMappingRecovery(tree, this.state.records);
    this.mappingRoots = inventory.roots;
    let changed = false;
    for (const folder of inventory.folders) {
      const link = folder.marker;
      if (link && (this.state.cloudIgnoredIds[link.id] || this.state.records[link.id]?.status === 'deleted')) continue;
      if (folder.markerConflict || (link && this.state.records[link.id] && this.state.records[link.id].folderId !== folder.folderId)) {
        if (!this.cloudConflicts.some((conflict) => conflict.folderId === folder.folderId)) this.cloudConflicts.push({ folderId: folder.folderId, title: folder.title, reason: '旧书签目录的身份标记存在冲突，请确认原目录。' });
        continue;
      }
      const id = link?.id || this.uuid();
      const unmarkedDate = !link && folder.rootId && parseDatedFolderTitle(folder.title).date;
      this.state.records[id] = { id, folderId: folder.folderId, ...folderMetadata({ title: folder.title }, {}, link || (unmarkedDate ? { dated: true } : {})), entries: clone(folder.entries), color: link?.color || 'grey', status: 'snapshot', localSnapshot: null, requiresConfirmation: true, accountStored: folder.syncing === true };
      changed = true;
    }
    if (changed) await this.saveState();
  }
  async publishCloudRecord(record, { forceColor = false } = {}) {
    if (!this.cloudEnabled || record.status === 'deleted' || record.requiresConfirmation || !record.folderId) return;
    if (forceColor && !record.pendingColor) { record.pendingColor = true; await this.saveState(); }
    forceColor ||= !!record.pendingColor;
    const folder = await this.getNode(record.folderId);
    if (!folder) return;
    const markers = (await this.api.bookmarks.getChildren(folder.id)).filter(isMarker);
    const url = markerUrl(record);
    // Never overwrite an unknown or conflicting identity.
    if (markers.some((node) => node.url !== url) && scanCloudFolders([{ ...folder, children: markers }]).some((item) => !item.valid || item.links[0].id !== record.id)) throw new Error('云关联标记与本机身份冲突，请先清理书签标记。');
    if (!markers.length) await this.api.bookmarks.create({ parentId: folder.id, title: MARKER_TITLE, url });
    else for (const marker of markers) {
      const existingLink = scanCloudFolders([{ ...folder, children: [marker] }])[0]?.links[0];
      const addDateFlag = record.dateMarkerPending && !existingLink?.dated;
      if ((forceColor && marker.url !== url) || addDateFlag || marker.title !== MARKER_TITLE) await this.api.bookmarks.update(marker.id, { title: MARKER_TITLE, ...((forceColor || addDateFlag) ? { url: forceColor ? url : markerUrl({ ...record, color: existingLink.color }) } : {}) });
    }
    if (record.dateMarkerPending) { delete record.dateMarkerPending; await this.saveState(); }
    if (record.pendingColor) { delete record.pendingColor; await this.saveState(); }
  }
  async publishCloud() {
    for (const record of Object.values(this.state.records)) await this.publishCloudRecord(record);
    await this.refreshCloud();
  }
  async reuseConfirmedRoot(folder) {
    if (this.state.rootId || !folder.parentId) return;
    const parent = await this.getNode(folder.parentId);
    if (parent && !parent.url && !parent.unmodifiable && parent.title === ROOT_TITLE) { this.state.rootId = parent.id; delete this.state.missingRootId; }
  }
  missingFolderMatches(current) {
    return Object.values(this.state.records).filter((record) => record.status === 'deleted' && !this.state.cloudIgnoredIds[record.id] && possiblyMatchesRecord(record, current.group, current.entries));
  }
  hasUsableMapping() {
    // A saved, explicitly created intent may not have a folder yet; preserve its retry path.
    return Object.values(this.state.records).some((record) => record.status !== 'deleted' && !record.requiresConfirmation && (record.folderId || record.status === 'active'));
  }
  async getNode(id) {
    if (!id) return null;
    // Only missing-node errors mean deletion; transient API errors must be retried.
    try { return (await this.api.bookmarks.get(id))[0] || null; }
    catch (error) {
      if (/can't find|not found|no (bookmark|node)|invalid bookmark/i.test(String(error))) return null;
      throw error;
    }
  }
  async stampSyncedFolder(record, title, desired, { verify = false } = {}) {
    const folder = await this.getNode(record.folderId);
    if (!folder) return false;
    if (verify) {
      const actual = (await this.api.bookmarks.getChildren(folder.id)).filter((node) => node.url && !isMarker(node));
      if (actual.length !== desired.length || !actual.every((node, index) => node.url === desired[index].url && node.title === desired[index].title)) return false;
      // Preserve a remotely renamed folder when this native group has not changed.
      if (folderMetadata(folder, record).title !== title) return false;
    }
    const date = localDate(this.now());
    const target = formatFolderTitle(title, date);
    if (folder.title !== target) await this.api.bookmarks.update(folder.id, { title: target });
    const current = await this.currentGroup(record.groupId);
    if (!current?.entries || (current.group.title || '') !== title || !sameEntries(current.entries, desired) || this.closingWindows.has(current.group.windowId)) {
      if (folder.title !== target) await this.api.bookmarks.update(folder.id, { title: folder.title });
      return false;
    }
    if (!record.datedTitle) record.dateMarkerPending = true;
    Object.assign(record, { datedTitle: true, lastSyncedDate: date, folderTitle: target });
    return true;
  }
  pauseFor(id) { return this.state.pausedGroups[id] || this.state.records[id]?.pausedGroup; }
  markDeleted(record) {
    if (record.status === 'deleted') return;
    record.previousStatus = record.status;
    record.status = 'deleted';
    record.deletedAt = this.now();
    delete record.transaction;
    const bindings = Object.entries(this.session.bindings).filter(([, id]) => id === record.id);
    if (bindings.length || (record.previousStatus === 'active' && this.session.recovery.includes(record.id))) {
      record.pausedGroup = { id: record.id, title: record.title, entries: record.entries.map(({ tabId, url, title }) => ({ tabId, url, title })), epoch: record.epoch, groupId: record.groupId, wasOpen: true };
    }
    for (const [groupId] of bindings) {
      this.session.paused[groupId] = record.id;
      delete this.session.bindings[groupId]; delete this.session.pending[groupId]; delete this.session.issues[groupId];
    }
    this.session.recovery = this.session.recovery.filter((id) => id !== record.id);
    for (const issue of Object.values(this.session.issues)) issue.candidateIds = issue.candidateIds.filter((id) => id !== record.id);
  }
  async refreshFolders() {
    const records = Object.values(this.state.records).filter((record) => record.folderId);
    // Complete all reads before changing metadata: a temporary failure is never evidence of deletion.
    const nodes = await Promise.all(records.map((record) => this.getNode(record.folderId)));
    const root = (this.state.rootId || this.state.missingRootId) ? await this.getNode(this.state.rootId || this.state.missingRootId) : null;
    const parents = records.some((record) => record.accountStored) ? await this.api.bookmarks.getChildren('0') : [];
    let changed = false;
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      if (nodes[i] && record.folderTitle !== nodes[i].title) { record.folderTitle = nodes[i].title; changed = true; }
      if (nodes[i] && typeof nodes[i].syncing === 'boolean' && record.accountStored !== nodes[i].syncing) { record.accountStored = nodes[i].syncing; changed = true; }
      if (!nodes[i] && record.status !== 'deleted') {
        this.markDeleted(record);
        record.missingReason = record.accountStored && !parents.some((parent) => parent.syncing) ? 'account-unavailable' : 'deleted';
        changed = true;
      }
      else if (nodes[i] && record.status === 'deleted') {
        record.status = record.previousStatus || 'snapshot';
        delete record.previousStatus; delete record.deletedAt; delete record.pausedGroup; delete record.missingReason;
        for (const [groupId, id] of Object.entries(this.session.paused)) if (id === record.id) {
          this.session.bindings[groupId] = record.id; delete this.session.paused[groupId];
        }
        if (!this.session.recovery.includes(record.id)) this.session.recovery.push(record.id);
        changed = true;
      }
    }
    if (this.state.rootId && !root) { this.state.missingRootId = this.state.rootId; this.state.rootId = null; changed = true; }
    else if (!this.state.rootId && root) { this.state.rootId = root.id; delete this.state.missingRootId; changed = true; }
    if (changed) { await this.saveState(); await this.saveSession(); }
  }
  async refreshPaused(live) {
    const beforeState = JSON.stringify(this.state);
    const beforeSession = JSON.stringify(this.session);
    const pauses = [...Object.values(this.state.pausedGroups), ...Object.values(this.state.records).filter((record) => record.pausedGroup).map((record) => record.pausedGroup)];
    for (const [groupId, id] of Object.entries(this.session.paused)) {
      const pause = this.pauseFor(id);
      const current = live.get(groupId);
      const reusedId = pause && this.removedGroups.has(Number(groupId)) && current?.entries && !current.entries.some((entry) => pause.entries.some((old) => old.tabId === entry.tabId));
      if (!pause || !current || reusedId || this.session.bindings[groupId]) {
        if (pause && (!current || reusedId)) pause.wasOpen = false;
        delete this.session.paused[groupId]; delete this.session.issues[groupId];
        continue;
      }
      Object.assign(pause, { title: current.group.title || '', epoch: this.session.epoch, groupId: Number(groupId), wasOpen: true });
      if (current.entries) pause.entries = clone(current.entries);
    }
    const claimed = new Set(Object.values(this.session.paused));
    const unbound = [...live.entries()].filter(([id]) => !this.session.bindings[id] && !this.session.paused[id]);
    const available = pauses.filter((pause) => !claimed.has(pause.id));
    const choices = new Map();
    const eligibleByGroup = new Map();
    const excludedByGroup = new Map();
    for (const [id, current] of unbound) {
      if (!current.entries) continue;
      const independent = Object.values(this.state.records).filter((record) => record.status !== 'deleted' && record.independentPauseIds?.length && !Object.values(this.session.bindings).includes(record.id) && ((matchesRecord(record, current.entries)) || (record.status === 'active' && record.epoch === this.session.epoch && record.groupId === Number(id) && !this.removedGroups.has(Number(id)))));
      const excluded = new Set(independent.flatMap((record) => record.independentPauseIds));
      excludedByGroup.set(id, excluded);
      const eligible = available.filter((pause) => !excluded.has(pause.id));
      eligibleByGroup.set(id, eligible);
      const sameSession = eligible.filter((pause) => pause.epoch === this.session.epoch && ((pause.wasOpen && pause.groupId === Number(id)) || (pause.entries.length === current.entries.length && pause.entries.every((entry) => current.entries.some((tab) => tab.tabId === entry.tabId)))));
      choices.set(id, sameSession.length ? sameSession : eligible.filter((pause) => pause.entries.length && signature(pause.entries) === signature(current.entries)));
    }
    const previousBlocked = this.session.blocked;
    this.session.blocked = {};
    for (const [id, current] of unbound) {
      if (!current.entries) continue;
      const candidates = choices.get(id) || [];
      const competitors = candidates.length === 1 ? [...choices.values()].filter((list) => list.some((pause) => pause.id === candidates[0].id)).length : 0;
      const hasFolderMatch = Object.values(this.state.records).some((record) => record.status !== 'deleted' && !Object.values(this.session.bindings).includes(record.id) && ((matchesRecord(record, current.entries)) || (record.independentPauseIds?.length && record.status === 'active' && record.epoch === this.session.epoch && record.groupId === Number(id) && !this.removedGroups.has(Number(id)))));
      if (candidates.length === 1 && competitors === 1 && !hasFolderMatch) {
        const pause = candidates[0];
        this.session.paused[id] = pause.id;
        Object.assign(pause, { title: current.group.title || '', entries: clone(current.entries), epoch: this.session.epoch, groupId: Number(id), wasOpen: true });
      } else {
        const eligible = eligibleByGroup.get(id) || available;
        const related = candidates.length ? candidates : eligible.filter((pause) => pause.wasOpen || pause.title === (current.group.title || '') || pause.entries.some((entry) => current.entries.some((tab) => tab.url === entry.url)));
        // No stable native group ID exists after closure. Unknown groups require a choice while a pause remains unclaimed.
        if (!related.length && !hasFolderMatch) related.push(...eligible);
        for (const pause of pauses) if (!excludedByGroup.get(id)?.has(pause.id) && pause.resumePending && previousBlocked[id]?.includes(pause.id) && !related.includes(pause)) related.push(pause);
        if (related.length) this.session.blocked[id] = related.map((pause) => pause.id);
      }
    }
    for (const [groupId, id] of Object.entries(this.session.paused)) {
      const pause = this.pauseFor(id);
      if (pause.resumePending) this.session.issues[groupId] = { groupId: Number(groupId), title: folderTitle(pause.title), tabCount: pause.entries.length, candidateIds: [], forceChoice: true };
    }
    if (JSON.stringify(this.state) !== beforeState) await this.saveState();
    if (JSON.stringify(this.session) !== beforeSession) await this.saveSession();
  }
  releasePause(groupId) {
    const id = this.session.paused[groupId];
    if (id) {
      delete this.state.pausedGroups[id];
      if (this.state.records[id]) delete this.state.records[id].pausedGroup;
    }
    delete this.session.paused[groupId]; delete this.session.blocked[groupId];
  }
  async ensureRoot() {
    const existing = await this.getNode(this.state.rootId);
    if (existing && !existing.url && !existing.unmodifiable) {
      if (existing.title === `Tab Group Sync setup ${this.state.rootToken}`) await this.api.bookmarks.update(existing.id, { title: ROOT_TITLE });
      return existing.id;
    }
    await this.saveState(); // Persist the creation token before creating any bookmark node.
    const parents = await this.api.bookmarks.getChildren('0');
    const parent = parents.find((node) => node.folderType === 'bookmarks-bar' && node.syncing === !!this.cloudEnabled && !node.unmodifiable) || parents.find((node) => node.folderType === 'bookmarks-bar' && !node.unmodifiable) || parents.find((node) => node.id === '1' && !node.unmodifiable) || parents.find((node) => !node.unmodifiable && !node.url);
    if (!parent) throw new Error('找不到可写入的书签目录。');
    const draftTitle = `Tab Group Sync setup ${this.state.rootToken}`;
    const children = await this.api.bookmarks.getChildren(parent.id);
    const draft = children.find((node) => !node.url && node.title === draftTitle);
    const root = draft || await this.api.bookmarks.create({ parentId: parent.id, title: draftTitle });
    this.state.rootId = root.id;
    await this.saveState();
    await this.api.bookmarks.update(root.id, { title: ROOT_TITLE });
    return root.id;
  }
  async ensureFolder(record) {
    const node = await this.getNode(record.folderId);
    if (node && !node.url && !node.unmodifiable) return node.id;
    if (record.status === 'deleted' || (record.folderId && !node)) {
      this.markDeleted(record); await this.saveState(); await this.saveSession();
      throw new Error('该书签folder已删除，对应group的同步已暂停。');
    }
    const rootId = await this.ensureRoot();
    const draftTitle = `Tab Group Sync setup ${record.id}`;
    const children = await this.api.bookmarks.getChildren(rootId);
    const draft = children.find((child) => !child.url && child.title === draftTitle);
    const folder = draft || await this.api.bookmarks.create({ parentId: rootId, title: draftTitle });
    record.folderId = folder.id;
    record.entries = record.entries.map((entry) => ({ ...entry, bookmarkId: undefined }));
    await this.saveState();
    return folder.id;
  }
  async currentGroup(id) {
    try {
      const group = await this.api.tabGroups.get(Number(id));
      const tabs = await this.api.tabs.query({ groupId: Number(id) });
      if (!tabs.length || tabs.some((tab) => tab.incognito)) return null;
      // A temporarily missing committed URL is not evidence that a tab disappeared.
      if (tabs.some((tab) => !tab.url)) return { group, entries: null, ready: false };
      return { group, entries: tabEntries(tabs), ready: !tabs.some((tab) => tab.status === 'loading') };
    } catch (error) {
      if (/no group|not found|invalid group|can't find/i.test(String(error))) return null;
      throw error;
    }
  }

  // Each occurrence consumes one bookmark. A tab's existing ID wins over URL matching.
  async writeFolder(record, desired) {
    const folderId = await this.ensureFolder(record);
    const children = await this.api.bookmarks.getChildren(folderId);
    const unused = new Map(children.filter((child) => child.url && !isMarker(child) && !child.unmodifiable).map((child) => [child.id, child]));
    const oldByTab = new Map(record.entries.map((entry) => [entry.tabId, entry]));
    const assigned = desired.map((entry) => {
      const old = record.epoch === this.session.epoch ? oldByTab.get(entry.tabId) : null;
      const node = old && unused.get(old.bookmarkId);
      if (node) unused.delete(node.id);
      return { entry, node };
    });
    for (const item of assigned) {
      if (item.node) continue;
      item.node = [...unused.values()].find((node) => node.url === item.entry.url && node.title === item.entry.title) || [...unused.values()].find((node) => node.url === item.entry.url);
      if (item.node) unused.delete(item.node.id);
    }
    const result = [];
    for (let index = 0; index < assigned.length; index += 1) {
      const { entry, node } = assigned[index];
      let actual;
      if (node) {
        actual = node;
        if (node.title !== entry.title || node.url !== entry.url) actual = await this.api.bookmarks.update(node.id, { title: entry.title, url: entry.url });
      } else {
        actual = await this.api.bookmarks.create({ parentId: folderId, index, title: entry.title, url: entry.url });
      }
      const ordered = await this.api.bookmarks.getChildren(folderId);
      if (ordered.findIndex((child) => child.id === actual.id) !== index) await this.api.bookmarks.move(actual.id, { parentId: folderId, index });
      result.push({ ...entry, bookmarkId: actual.id });
    }
    for (const node of unused.values()) await this.api.bookmarks.remove(node.id);
    // Nested folders are user data and are never recursively removed.
    return result;
  }
  async rollback(record) {
    if (!record.transaction || record.status === 'deleted') return;
    const before = record.transaction;
    record.entries = await this.writeFolder(record, before.entries);
    record.title = before.title;
    const title = before.folderTitle ?? folderTitle(before.title);
    await this.api.bookmarks.update(record.folderId, { title });
    record.folderTitle = title;
    if (Object.hasOwn(before, 'lastSyncedDate')) { record.lastSyncedDate = before.lastSyncedDate; record.datedTitle = before.datedTitle; }
    if (!record.datedTitle) delete record.dateMarkerPending;
    delete record.transaction;
    await this.saveState();
  }
  async archive(record) {
    if (record.status === 'deleted') return;
    await this.rollback(record);
    record.status = 'snapshot';
    delete record.recoverable; // Legacy versions excluded explicitly closed groups from recovery.
    await this.saveState();
  }
  async bind(groupId, record, { confirmed = false } = {}) {
    if (record.status === 'deleted') throw new Error('该书签folder已删除，请选择仍存在的folder。');
    if (record.requiresConfirmation && !confirmed) throw new Error('旧书签目录的原关联尚未确认，请在需要处理中选择原目录。');
    if (confirmed) delete record.requiresConfirmation;
    this.releasePause(groupId);
    this.session.bindings[groupId] = record.id;
    this.session.recovery = this.session.recovery.filter((id) => id !== record.id);
    delete this.session.issues[groupId];
    record.status = 'active';
    record.groupId = Number(groupId);
    // Keep record.epoch unchanged until bookmark matching has consumed previous entries.
    await this.saveState();
    await this.saveSession();
  }
  async createRecord(groupId, title) {
    const record = { id: this.uuid(), folderId: null, title: title || '', entries: [], status: 'active', epoch: this.session.epoch, groupId: Number(groupId) };
    this.state.records[record.id] = record;
    await this.saveState();
    await this.bind(groupId, record);
    return record;
  }

  async reconcile({ repairBookmarks = true } = {}) {
    return this.serial(async () => {
      await this.load();
      try {
        await this.refreshFolders();
        await this.refreshCloud();
        if (this.cloudConflicts.length) throw new Error('云关联标记冲突，同步已暂停。请按面板中的folder ID清理重复或无效标记。');
        // A previous worker may have died halfway through a write, including during browser shutdown.
        for (const record of Object.values(this.state.records)) if (record.transaction) {
          try { await this.rollback(record); }
          catch (error) { await this.refreshFolders(); if (record.status !== 'deleted') throw error; }
        }
        const groups = await this.api.tabGroups.query({});
        const live = new Map();
        for (const group of groups) {
          const current = await this.currentGroup(group.id);
          if (current) live.set(String(group.id), current);
        }
        await this.refreshPaused(live);
        // Missing groups keep their original folder, which remains eligible for later reuse.
        for (const [groupId, recordId] of Object.entries(this.session.bindings)) {
          const record = this.state.records[recordId];
          const current = live.get(groupId);
          const removedAndReused = this.removedGroups.has(Number(groupId)) && current?.entries && !current.entries.some((entry) => record?.entries.some((old) => old.tabId === entry.tabId));
          if (!record || record.requiresConfirmation || !current || removedAndReused) {
            if (record) await this.archive(record);
            delete this.session.bindings[groupId];
            delete this.session.pending[groupId];
            delete this.session.issues[groupId];
          }
        }
        this.removedGroups.clear();
        for (const id of Object.keys(this.session.issues)) if (!live.has(id)) delete this.session.issues[id];
        const claimed = new Set(Object.values(this.session.bindings));
        const available = Object.values(this.state.records).filter((record) => !claimed.has(record.id) && (record.status === 'snapshot' || this.session.recovery.includes(record.id)));
        const waitingForRecovery = available.length > 0 && [...live].some(([id, current]) => !current.entries && !this.session.bindings[id]);
        const unbound = [...live.entries()].filter(([id]) => !this.session.bindings[id] && !this.session.paused[id] && !this.session.blocked[id]);
        // Resolve all candidates against the whole live set, so the first group cannot steal an ambiguous folder.
        const choices = new Map();
        for (const [id, current] of unbound) {
          if (!current.entries) continue;
          const moved = Object.values(this.state.records).filter((record) => !claimed.has(record.id) && record.epoch === this.session.epoch && ((record.status === 'active' && record.groupId === Number(id)) || (record.status === 'snapshot' && record.entries.length === current.entries.length && record.entries.every((old) => current.entries.some((entry) => entry.tabId === old.tabId)))));
          const matching = available.filter((record) => matchesRecord(record, current.entries));
          choices.set(id, moved.length ? moved : matching);
        }
        for (const [id, current] of unbound) {
          if (!current.entries || this.closingWindows.has(current.group.windowId)) continue;
          const candidates = choices.get(id) || [];
          const competitors = candidates.length === 1 ? [...choices.values()].filter((list) => list.some((record) => record.id === candidates[0].id)).length : 0;
          if (!waitingForRecovery && candidates.length === 1 && !candidates[0].requiresConfirmation && !this.missingFolderMatches(current).length && competitors === 1 && !this.session.issues[id]?.forceChoice) {
            await this.bind(id, candidates[0]);
          }
        }
        for (const [id, current] of unbound) {
          if (this.session.bindings[id] || !current.entries || this.closingWindows.has(current.group.windowId)) continue;
          if (waitingForRecovery) continue;
          const candidates = choices.get(id) || [];
          const firstCloudCreation = this.cloudEnabled && !repairBookmarks && !this.hasUsableMapping();
          const missingFolders = this.missingFolderMatches(current);
          const unknownEmptyRoot = !this.state.rootId && !!this.mappingRoots?.length;
          if (firstCloudCreation || missingFolders.length || unknownEmptyRoot || candidates.length || this.session.issues[id] || available.some((old) => !Object.values(this.session.bindings).includes(old.id) && possiblyMatchesRecord(old, current.group, current.entries))) {
            // After reload, changed URLs and a renamed group can erase all matching clues.
            // An unmatched previously active record requires an explicit choice before creating another folder.
            this.session.issues[id] = { groupId: Number(id), title: folderTitle(current.group.title), tabCount: current.entries.length, candidateIds: candidates.map((record) => record.id), ...(missingFolders.length ? { missingFolderIds: missingFolders.map((record) => record.id) } : {}), ...((firstCloudCreation || missingFolders.length || unknownEmptyRoot || this.session.issues[id]?.forceChoice) ? { forceChoice: true } : {}) };
          } else {
            await this.createRecord(id, current.group.title);
          }
        }
        await this.saveSession();
        for (const [id, current] of live) {
          const record = this.state.records[this.session.bindings[id]];
          if (!record || record.status === 'deleted' || !current.entries || this.closingWindows.has(current.group.windowId)) continue;
          if (!repairBookmarks && record.epoch !== this.session.epoch && !current.ready) continue;
          try {
            record.windowId = current.group.windowId;
            const colorChanged = record.localColor !== undefined && record.localColor !== current.group.color;
            record.color = current.group.color;
            record.localColor = current.group.color;
            if (record.transaction) await this.rollback(record);
            const desired = current.entries;
            const source = browserSnapshot(current.group, desired);
            const desiredById = new Map(desired.map((entry) => [entry.tabId, entry]));
            const sameEpoch = record.epoch === this.session.epoch;
            const knownByUrl = new Map();
            let nativeIdentityChanged = false;
            if (sameEpoch && record.localSnapshot !== null) {
              for (const entry of record.entries) {
                if (!Number.isInteger(entry.tabId)) continue;
                const currentTab = desiredById.get(entry.tabId);
                if (!currentTab) { nativeIdentityChanged = true; continue; }
                if (!knownByUrl.has(currentTab.url)) knownByUrl.set(currentTab.url, []);
                knownByUrl.get(currentTab.url).push(entry.tabId);
              }
              const knownIds = new Set([...knownByUrl.values()].flat());
              const currentByUrl = new Map();
              for (const entry of desired) if (knownIds.has(entry.tabId)) {
                if (!currentByUrl.has(entry.url)) currentByUrl.set(entry.url, []);
                currentByUrl.get(entry.url).push(entry.tabId);
              }
              // Equal URL/title content can hide a native reorder or replacement of duplicate tabs.
              nativeIdentityChanged ||= [...knownByUrl].some(([url, ids]) => JSON.stringify(ids) !== JSON.stringify(currentByUrl.get(url)));
            }
            if (!repairBookmarks && record.folderId && !nativeIdentityChanged && (record.localSnapshot === null || sameBrowserSnapshot(record.localSnapshot, source))) {
              record.localSnapshot = source;
              const retainedIds = new Set(sameEpoch ? record.entries.filter((entry) => desiredById.has(entry.tabId)).map((entry) => entry.tabId) : []);
              const byUrl = new Map();
              for (const entry of desired) if (!retainedIds.has(entry.tabId)) { if (!byUrl.has(entry.url)) byUrl.set(entry.url, []); byUrl.get(entry.url).push(entry.tabId); }
              for (const entry of record.entries) if (!sameEpoch || !desiredById.has(entry.tabId)) entry.tabId = byUrl.get(entry.url)?.shift();
              record.epoch = this.session.epoch;
              await this.stampSyncedFolder(record, current.group.title || '', desired, { verify: true });
              await this.publishCloudRecord(record, { forceColor: colorChanged });
              continue;
            }
            if (!this.cloudEnabled && record.folderId && record.epoch === this.session.epoch && record.title === (current.group.title || '') && sameEntries(record.entries, desired)) {
              const actualFolder = await this.getNode(record.folderId);
              if (actualFolder && folderMetadata(actualFolder, record).title === (current.group.title || '')) {
                const actual = (await this.api.bookmarks.getChildren(actualFolder.id)).filter((node) => node.url && !isMarker(node));
                const unchanged = actual.length === desired.length && actual.every((node, index) => node.id === record.entries[index].bookmarkId && node.url === desired[index].url && node.title === desired[index].title);
                if (unchanged) { await this.stampSyncedFolder(record, current.group.title || '', desired); record.localSnapshot = source; delete this.session.pending[id]; continue; }
              }
            }
            const removed = record.entries.filter((old) => record.epoch === this.session.epoch ? !desired.some((entry) => entry.tabId === old.tabId) : false);
            if (removed.length) {
              const key = JSON.stringify(desired.map((entry) => entry.tabId).sort((a, b) => a - b));
              const pending = this.session.pending[id];
              if (!pending || pending.key !== key) {
                this.session.pending[id] = { key, since: this.now() };
                await this.saveSession();
                continue;
              }
              if (this.now() - pending.since < SETTLE_MS) continue;
            }
            const fresh = await this.currentGroup(id);
            if (!fresh?.entries || !sameEntries(fresh.entries, desired) || this.closingWindows.has(fresh.group.windowId)) continue;
            const startRevision = this.revision;
            if (this.cloudEnabled && record.folderId) {
              const folderBefore = await this.getNode(record.folderId);
              if (folderBefore) {
                const oldByBookmark = new Map(record.entries.map((entry) => [entry.bookmarkId, entry]));
                const actualEntries = (await this.api.bookmarks.getChildren(folderBefore.id)).filter((node) => node.url && !isMarker(node)).map((node) => ({ url: node.url, title: node.title || node.url, bookmarkId: node.id, tabId: oldByBookmark.get(node.id)?.tabId }));
                record.transaction = { title: folderMetadata(folderBefore, record).title, folderTitle: folderBefore.title, lastSyncedDate: record.lastSyncedDate ?? null, datedTitle: !!record.datedTitle, entries: actualEntries };
              } else { this.markDeleted(record); await this.saveState(); await this.saveSession(); continue; }
            } else { const before = await this.getNode(record.folderId); record.transaction = { title: record.title, folderTitle: before?.title ?? folderTitle(record.title), lastSyncedDate: record.lastSyncedDate ?? null, datedTitle: !!record.datedTitle, entries: clone(record.entries) }; }
            await this.saveState();
            const result = await this.writeFolder(record, desired);
            const after = await this.currentGroup(id);
            if (!after || this.closingWindows.has(fresh.group.windowId)) {
              await this.archive(record);
              delete this.session.bindings[id];
              delete this.session.pending[id];
              delete this.session.issues[id];
            } else if (!after.entries || !sameEntries(after.entries, desired) || this.revision !== startRevision || after.group.title !== fresh.group.title) {
              // Do not commit a stale contraction; restore the previous successful snapshot.
              await this.rollback(record);
            } else {
              if (!await this.stampSyncedFolder(record, fresh.group.title || '', desired)) {
                const latest = await this.currentGroup(id);
                if (!latest || this.closingWindows.has(fresh.group.windowId)) {
                  await this.archive(record);
                  delete this.session.bindings[id]; delete this.session.pending[id]; delete this.session.issues[id];
                } else await this.rollback(record);
                continue;
              }
              record.entries = result;
              record.title = fresh.group.title || '';
              record.epoch = this.session.epoch;
              record.status = 'active';
              record.updatedAt = this.now();
              record.localSnapshot = source;
              delete record.transaction;
              delete this.session.pending[id];
              await this.saveState();
              await this.publishCloudRecord(record, { forceColor: repairBookmarks || colorChanged });
            }
          } catch (error) {
            await this.refreshFolders();
            if (record.status !== 'deleted') throw error;
          }
        }
        this.state.lastSync = this.now();
        this.state.error = null;
        await this.saveState();
        await this.saveSession();
        return this.status();
      } catch (error) {
        this.state.error = String(error?.message || error);
        await this.saveState();
        throw error;
      }
    });
  }
  status() {
    const records = Object.values(this.state.records);
    return {
      rootId: this.state.rootId, lastSync: this.state.lastSync, error: this.state.error, activeCount: Object.keys(this.session.bindings).length, snapshotCount: records.filter((record) => record.status === 'snapshot').length, pending: Object.keys(this.session.pending).length, issues: Object.values(this.session.issues),
      folders: records.filter((record) => record.status !== 'deleted').map((record) => ({ id: record.id, folderId: record.folderId, title: folderTitle(record.title), folderTitle: record.folderTitle || folderTitle(record.title), lastSyncedDate: record.datedTitle ? parseDatedFolderTitle(record.folderTitle || '').date : null, requiresConfirmation: !!record.requiresConfirmation, tabCount: record.entries.length, sampleUrl: record.entries[0]?.url || '', color: record.color || null, updatedAt: record.updatedAt, active: Object.values(this.session.bindings).includes(record.id), pendingRecovery: !!record.transaction })),
      deletedFolders: records.filter((record) => record.status === 'deleted').map((record) => ({ id: record.id, folderId: record.folderId, title: folderTitle(record.title), tabCount: record.entries.length, deletedAt: record.deletedAt, paused: !!record.pausedGroup, missingReason: record.missingReason || 'deleted', recoveryFolders: this.cloudRecovery?.[record.id] || [] })),
      pausedGroups: Object.values(this.state.pausedGroups).map((pause) => { const groupId = Object.entries(this.session.paused).find(([, id]) => id === pause.id)?.[0]; return { id: pause.id, title: folderTitle(pause.title), tabCount: pause.entries.length, groupId: groupId === undefined ? null : Number(groupId), candidateGroupIds: Object.entries(this.session.blocked).filter(([, ids]) => ids.includes(pause.id)).map(([id]) => Number(id)), resuming: !!pause.resumePending }; }),
      cloud: { enabled: !!this.cloudEnabled, folders: this.cloudFolders || [], conflicts: this.cloudConflicts || [] }
    };
  }
  async detectGroups() {
    try {
      const [groups, tabs] = await Promise.all([this.api.tabGroups.query({}), this.api.tabs.query({})]);
      const visible = tabs.filter((tab) => !tab.incognito);
      const windowIds = [...new Set(visible.map((tab) => tab.windowId))].sort((a, b) => a - b);
      const live = new Map(groups.filter((group) => visible.some((tab) => tab.groupId === group.id)).map((group) => {
        const members = visible.filter((tab) => tab.groupId === group.id);
        return [String(group.id), { group, entries: members.some((tab) => !tab.url) ? null : tabEntries(members), ready: !members.some((tab) => tab.status === 'loading') }];
      }));
      return { detectedGroups: [...live.values()].map(({ group }) => ({ groupId: group.id, title: folderTitle(group.title), tabCount: visible.filter((tab) => tab.groupId === group.id).length, windowNumber: windowIds.indexOf(group.windowId) + 1 })), detectionError: null, live };
    } catch (error) {
      return { detectedGroups: null, detectionError: String(error?.message || error), live: null };
    }
  }
  captureGroup(group, { removed = false } = {}) {
    const wasUnloaded = !this.state || !this.session;
    let expectedId = this.session?.bindings[group.id];
    let observedTabs = expectedId ? this.state?.records[expectedId]?.entries.map((entry) => entry.tabId) || [] : [];
    return this.serial(async () => {
      await this.load();
      if (removed && wasUnloaded && !expectedId) {
        expectedId = this.session.bindings[group.id];
        observedTabs = expectedId ? this.state.records[expectedId]?.entries.map((entry) => entry.tabId) || [] : [];
      }
      const record = this.state.records[expectedId || (!removed && this.session.bindings[group.id])];
      if (!record || record.status === 'deleted' || !COLORS.has(group.color)) return;
      if (removed) {
        if (!expectedId || record.groupId !== group.id || Object.entries(this.session.bindings).some(([id, value]) => value === expectedId && Number(id) !== group.id)) return;
        const current = await this.currentGroup(group.id);
        if (current && !current.entries?.some((entry) => observedTabs.includes(entry.tabId))) return;
      } else {
        if (this.removedGroups.has(group.id) || (expectedId && this.session.bindings[group.id] !== expectedId)) return;
        const current = await this.currentGroup(group.id);
        if (!current) return;
        group = current.group;
      }
      if (record && record.status !== 'deleted' && COLORS.has(group.color) && record.localColor === undefined && record.localSnapshot === null) { record.localColor = group.color; await this.saveState(); return; }
      if (record && record.status !== 'deleted' && COLORS.has(group.color) && (record.localColor ?? record.color) !== group.color) { record.color = group.color; record.localColor = group.color; await this.saveState(); await this.publishCloudRecord(record, { forceColor: true }); }
    });
  }
  async recoverBindings(live) {
    const beforeState = JSON.stringify(this.state); const beforeSession = JSON.stringify(this.session);
    for (const [groupId, recordId] of Object.entries(this.session.bindings)) {
      const record = this.state.records[recordId]; const current = live.get(groupId);
      const reused = this.removedGroups.has(Number(groupId)) && current?.entries && !current.entries.some((entry) => record?.entries.some((old) => old.tabId === entry.tabId));
      if ((!current || reused || !record || record.status === 'deleted' || record.requiresConfirmation) && !record?.transaction) {
        if (record && record.status !== 'deleted') record.status = 'snapshot';
        delete this.session.bindings[groupId]; delete this.session.pending[groupId]; delete this.session.issues[groupId];
      }
    }
    for (const id of Object.keys(this.session.issues)) if (!live.has(id)) delete this.session.issues[id];
    const claimed = new Set(Object.values(this.session.bindings));
    const available = Object.values(this.state.records).filter((record) => record.status !== 'deleted' && record.folderId && !claimed.has(record.id));
    const unbound = [...live].filter(([id, current]) => current.entries && !this.session.bindings[id] && !this.session.paused[id] && !this.session.blocked[id]);
    this.waitingForRecovery = available.length > 0 && [...live].some(([id, current]) => !current.entries && !this.session.bindings[id] && !this.session.paused[id]);
    const choices = new Map(unbound.map(([id, current]) => {
      const sameTabs = available.filter((record) => record.epoch === this.session.epoch && record.entries.length === current.entries.length && record.entries.every((entry) => current.entries.some((tab) => entry.tabId === tab.tabId)));
      return [id, sameTabs.length ? sameTabs : available.filter((record) => matchesRecord(record, current.entries))];
    }));
    for (const [id, current] of unbound) {
      const candidates = choices.get(id);
      const unique = candidates.length === 1 && [...choices.values()].filter((list) => list.some((record) => record.id === candidates[0].id)).length === 1;
      if (!this.waitingForRecovery && unique && !candidates[0].requiresConfirmation && !this.missingFolderMatches(current).length && !this.session.issues[id]?.forceChoice && !this.closingWindows.has(current.group.windowId)) await this.bind(id, candidates[0]);
    }
    for (const [id, current] of unbound) {
      if (this.session.bindings[id]) continue;
      const nowClaimed = new Set(Object.values(this.session.bindings));
      const candidates = choices.get(id).filter((record) => !nowClaimed.has(record.id));
      const possible = available.filter((record) => !nowClaimed.has(record.id) && possiblyMatchesRecord(record, current.group, current.entries));
      const missingFolders = this.missingFolderMatches(current);
      const unknownEmptyRoot = !this.state.rootId && !!this.mappingRoots?.length;
      if (!this.waitingForRecovery && (candidates.length || possible.length || missingFolders.length || unknownEmptyRoot)) {
        this.session.issues[id] = { groupId: Number(id), title: folderTitle(current.group.title), tabCount: current.entries.length, candidateIds: candidates.map((record) => record.id), possibleIds: possible.map((record) => record.id), ...(missingFolders.length ? { missingFolderIds: missingFolders.map((record) => record.id) } : {}), ...((missingFolders.length || unknownEmptyRoot || this.session.issues[id]?.forceChoice) ? { forceChoice: true } : {}) };
      }
      else if (!this.waitingForRecovery && !this.session.issues[id]?.forceChoice && this.session.issues[id]?.possibleIds?.every((recordId) => nowClaimed.has(recordId))) delete this.session.issues[id];
    }
    this.uncertainRecords = new Set(Object.values(this.session.issues).flatMap((issue) => [...issue.candidateIds, ...(issue.possibleIds || [])]));
    const loadingUnbound = [...live].some(([id, current]) => !current.entries && !this.session.bindings[id] && !this.session.paused[id]);
    if (loadingUnbound || Object.values(this.session.issues).some((issue) => !issue.candidateIds.length)) for (const record of available) if (record.status === 'active') this.uncertainRecords.add(record.id);
    if (this.waitingForRecovery) for (const record of available) this.uncertainRecords.add(record.id);
    for (const [groupId, pauseId] of Object.entries(this.session.paused)) if (live.has(groupId) && this.pauseFor(pauseId)?.recordId) this.uncertainRecords.add(this.pauseFor(pauseId).recordId);
    for (const [groupId, pauseIds] of Object.entries(this.session.blocked)) if (live.has(groupId)) {
      for (const pauseId of pauseIds) if (this.pauseFor(pauseId)?.recordId) this.uncertainRecords.add(this.pauseFor(pauseId).recordId);
    }
    if (JSON.stringify(this.state) !== beforeState) await this.saveState();
    if (JSON.stringify(this.session) !== beforeSession) await this.saveSession();
  }
  getStatus() {
    return this.serial(async () => {
      await this.load();
      await this.refreshFolders();
      await this.refreshCloud();
      const { live, ...detection } = await this.detectGroups();
      if (live) { await this.refreshPaused(live); await this.recoverBindings(live); }
      const status = this.status();
      if (detection.detectedGroups) {
        const liveIds = new Set(detection.detectedGroups.map((group) => String(group.groupId)));
        const activeRecords = new Set(Object.entries(this.session.bindings).filter(([groupId]) => liveIds.has(groupId)).map(([, recordId]) => recordId));
        status.activeCount = activeRecords.size;
        for (const folder of status.folders) folder.active = activeRecords.has(folder.id);
        for (const folder of status.folders) { folder.uncertain = !folder.active && !!this.uncertainRecords?.has(folder.id); folder.waitingForBrowser = folder.uncertain && !!this.waitingForRecovery; }
        status.snapshotCount = status.folders.filter((folder) => !folder.active && !folder.uncertain).length;
        for (const group of detection.detectedGroups) {
          const record = this.state.records[this.session.bindings[group.groupId]];
          group.recordId = record?.status !== 'deleted' ? record?.id || null : null;
          group.folderId = record?.status !== 'deleted' ? record?.folderId || null : null;
          group.color = live.get(String(group.groupId))?.group.color || 'grey';
          group.paused = !!(this.session.paused[group.groupId] || this.session.blocked[group.groupId]);
          group.syncState = group.paused ? 'paused' : this.waitingForRecovery && !group.recordId ? 'loading' : this.session.issues[group.groupId] ? 'needs-choice' : group.recordId ? 'linked' : 'unlinked';
          group.canCreateIndependent = !group.recordId && !this.session.paused[group.groupId] && !!this.session.blocked[group.groupId];
        }
      }
      return { ...status, ...detection };
    });
  }
  clearDeleted(recordIds) {
    return this.serial(async () => {
      await this.load(); await this.refreshFolders();
      if (!Array.isArray(recordIds) || !recordIds.length || recordIds.some((id) => typeof id !== 'string')) throw new Error('请选择要清除的已删除folder记录。');
      const ids = [...new Set(recordIds)];
      if (ids.some((id) => this.state.records[id]?.status !== 'deleted')) throw new Error('部分folder已恢复或记录已清除，请刷新后重新确认。');
      const { live } = await this.detectGroups();
      if (!live) throw new Error('无法检测当前groups，请稍后重新确认清除。');
      await this.refreshPaused(live);
      for (const id of ids) {
        const record = this.state.records[id];
        if (record.pausedGroup) {
          const pause = { ...clone(record.pausedGroup), id: this.uuid() };
          this.state.pausedGroups[pause.id] = pause;
          for (const [groupId, oldId] of Object.entries(this.session.paused)) if (oldId === id) this.session.paused[groupId] = pause.id;
          for (const [groupId, candidates] of Object.entries(this.session.blocked)) this.session.blocked[groupId] = candidates.map((oldId) => oldId === id ? pause.id : oldId);
        }
        delete this.state.records[id];
        this.state.cloudIgnoredIds[id] = true;
        this.session.recovery = this.session.recovery.filter((oldId) => oldId !== id);
        for (const issue of Object.values(this.session.issues)) issue.candidateIds = issue.candidateIds.filter((oldId) => oldId !== id);
      }
      await this.saveState(); await this.saveSession();
      return this.status();
    });
  }
  beginResume(pauseId, groupId) {
    return this.serial(async () => {
      await this.load(); await this.refreshFolders();
      const pause = this.state.pausedGroups[pauseId];
      const current = await this.currentGroup(groupId);
      if (!pause || !current?.entries) throw new Error('请选择仍打开的暂停group，加载完成后重试。');
      if (this.session.bindings[groupId] || (this.session.paused[groupId] && this.session.paused[groupId] !== pauseId)) throw new Error('该group已经关联其他folder或暂停记录。');
      for (const [id, pausedId] of Object.entries(this.session.paused)) if (pausedId === pauseId && Number(id) !== Number(groupId) && await this.currentGroup(id)) throw new Error('该暂停记录已对应另一个打开的group。');
      this.session.paused[groupId] = pauseId;
      delete this.session.blocked[groupId];
      Object.assign(pause, { title: current.group.title || '', entries: clone(current.entries), epoch: this.session.epoch, groupId: Number(groupId), wasOpen: true, resumePending: true });
      this.session.issues[groupId] = { groupId: Number(groupId), title: folderTitle(pause.title), tabCount: pause.entries.length, candidateIds: [], forceChoice: true };
      await this.saveState(); await this.saveSession();
      return this.status();
    });
  }
  createIndependent(groupId) {
    return this.serial(async () => {
      await this.load();
      await this.refreshFolders();
      const current = await this.currentGroup(groupId);
      if (!current?.entries) throw new Error('该标签组已关闭或仍在加载，请稍后重试。');
      if (this.session.bindings[groupId]) throw new Error('该标签组已经关联书签folder，请刷新状态。');
      if (this.session.paused[groupId]) throw new Error('该标签组已有明确的暂停身份，请使用恢复同步。');
      const pending = Object.values(this.state.records).find((record) => record.status === 'active' && record.independentPauseIds?.length && record.epoch === this.session.epoch && record.groupId === Number(groupId) && !Object.values(this.session.bindings).includes(record.id) && !this.removedGroups.has(Number(groupId)));
      if (pending) { await this.bind(groupId, pending); return this.status(); }
      const pauseIds = this.session.blocked[groupId];
      if (!pauseIds?.length) throw new Error('该标签组无需独立确认，请刷新状态。');
      // Keep every old pause intact. Persist this explicit choice before binding,
      // so a worker interruption cannot turn it back into an unknown group.
      const record = { id: this.uuid(), folderId: null, title: current.group.title || '', entries: [], status: 'active', epoch: this.session.epoch, groupId: Number(groupId), independentPauseIds: [...pauseIds] };
      this.state.records[record.id] = record;
      await this.saveState();
      await this.bind(groupId, record);
      return this.status();
    });
  }
  recoverFolder(recordId, folderId) {
    return this.serial(async () => {
      await this.load(); await this.refreshFolders(); await this.refreshCloud();
      const record = this.state.records[recordId];
      if (!this.cloudEnabled || record?.status !== 'deleted' || !this.cloudRecovery?.[recordId]?.some((folder) => folder.folderId === folderId)) throw new Error('原书签目录尚未唯一找回，请开启云关联并重新检查。');
      if (this.cloudConflicts.length) throw new Error('云关联存在冲突，请先检查重复目录。');
      const node = await this.getNode(folderId);
      if (!node || node.url || node.unmodifiable) throw new Error('找回的书签目录已不可用，请重新检查。');
      const children = await this.api.bookmarks.getChildren(folderId);
      const link = scanCloudFolders([{ ...node, children }])[0];
      if (!link?.valid || link.links[0].id !== recordId) throw new Error('原目录的身份标记已改变，关联未恢复。');
      const pausedBindings = Object.entries(this.session.paused).filter(([, id]) => id === recordId);
      const liveBindings = [];
      for (const [groupId] of pausedBindings) { const current = await this.currentGroup(groupId); if (current) { if (!current.entries) throw new Error('关联的标签组仍在加载，请稍后重试。'); liveBindings.push(groupId); } }
      if (liveBindings.length > 1) throw new Error('无法唯一识别打开的标签组，请先选择对应的组。');
      const previousState = clone(this.state); const previousSession = clone(this.session);
      try {
        const paused = record.pausedGroup;
        record.folderId = folderId;
        Object.assign(record, folderMetadata(node, record, link.links[0]));
        record.entries = children.filter((child) => child.url && !isMarker(child)).map((child) => ({ url: child.url, title: child.title || child.url, bookmarkId: child.id }));
        record.color = link.links[0].color; record.accountStored = node.syncing === true; record.status = 'snapshot';
        delete record.pendingColor;
        delete record.deletedAt; delete record.previousStatus; delete record.missingReason; delete record.transaction;
        if (liveBindings.length) await this.bind(liveBindings[0], record);
        else if (paused) {
          const pause = { ...clone(paused), id: this.uuid(), recordId: record.id };
          this.state.pausedGroups[pause.id] = pause;
          for (const [id, candidates] of Object.entries(this.session.blocked)) this.session.blocked[id] = candidates.map((candidate) => candidate === recordId ? pause.id : candidate);
          for (const [id, pausedId] of Object.entries(this.session.paused)) if (pausedId === recordId) delete this.session.paused[id];
          delete record.pausedGroup;
        }
        if (!this.state.rootId && node.parentId) {
          const parent = await this.getNode(node.parentId);
          if (parent?.title === ROOT_TITLE) { this.state.rootId = parent.id; delete this.state.missingRootId; }
        }
        if (!liveBindings.length && !this.session.recovery.includes(recordId)) this.session.recovery.push(recordId);
        await this.saveState(); await this.saveSession();
        return this.status();
      } catch (error) {
        this.state = previousState; this.session = previousSession;
        await this.saveState().catch(() => {}); await this.saveSession().catch(() => {});
        throw error;
      }
    });
  }
  restore(recordId) {
    return this.serial(async () => {
      await this.load();
      await this.refreshFolders();
      await this.refreshCloud();
      if (this.cloudConflicts.length) throw new Error('云关联标记冲突，请先按面板提示清理。');
      const { live } = await this.detectGroups();
      if (!live) throw new Error('无法确认当前打开的标签组，请稍后重试。');
      const pendingRecord = this.state.records[recordId];
      if (pendingRecord?.transaction) {
        if (Object.entries(this.session.bindings).some(([groupId, id]) => id === recordId && live.has(groupId))) throw new Error('该folder已经关联一个打开的tab group，请先关闭或解除该组。');
        const transaction = clone(pendingRecord.transaction);
        try { await this.rollback(pendingRecord); }
        catch (error) { pendingRecord.transaction ||= transaction; await this.saveState().catch(() => {}); throw error; }
      }
      await this.refreshPaused(live); await this.recoverBindings(live);
      if (this.uncertainRecords?.has(recordId)) throw new Error('该目录可能已对应一个打开的标签组，请先在需要处理中确认关联，避免重复打开。');
      const record = this.state.records[recordId];
      if (!record) throw new Error('找不到所选书签folder的关联记录。');
      if (record.status === 'deleted') throw new Error('所选书签folder已删除，记录已移入已删除列表。');
      const staleBindings = [];
      for (const [groupId, id] of Object.entries(this.session.bindings)) {
        if (id !== recordId) continue;
        if (await this.currentGroup(groupId)) throw new Error('该folder已经关联一个打开的tab group，请先关闭或解除该组。');
        staleBindings.push(groupId);
      }
      const folder = await this.getNode(record.folderId);
      if (!folder || folder.url) throw new Error('所选书签folder已删除或无法读取。');
      const bookmarks = (await this.api.bookmarks.getChildren(folder.id)).filter((node) => node.url && !isMarker(node));
      if (!bookmarks.length) throw new Error('所选folder没有可恢复的直接书签。');
      const created = [];
      const beforeState = clone(this.state);
      const previousSession = clone(this.session);
      try {
        await this.reuseConfirmedRoot(folder);
        for (const bookmark of bookmarks) created.push(await this.api.tabs.create({ url: bookmark.url, active: false, ...(created.length ? { windowId: created[0].windowId } : {}) }));
        const groupId = await this.api.tabs.group({ tabIds: created.map((tab) => tab.id), createProperties: { windowId: created[0].windowId } });
        const title = folderMetadata(folder, record).title;
        const color = COLORS.has(record.color) ? record.color : 'grey';
        await this.api.tabGroups.update(groupId, { title, color });
        for (const oldId of staleBindings) {
          delete this.session.bindings[oldId]; delete this.session.pending[oldId]; delete this.session.issues[oldId];
        }
        record.title = title;
        record.color = color;
        record.windowId = created[0].windowId;
        record.epoch = this.session.epoch;
        record.entries = bookmarks.map((bookmark, index) => ({ tabId: created[index].id, bookmarkId: bookmark.id, url: bookmark.url, title: bookmark.title || bookmark.url }));
        record.localSnapshot = browserSnapshot({ title }, record.entries);
        record.localColor = color;
        delete record.transaction;
        await this.bind(groupId, record, { confirmed: true });
        const linkedPauses = new Set(Object.values(this.state.pausedGroups).filter((pause) => pause.recordId === recordId).map((pause) => pause.id));
        for (const id of linkedPauses) delete this.state.pausedGroups[id];
        for (const [id, candidates] of Object.entries(this.session.blocked)) { const remaining = candidates.filter((candidate) => !linkedPauses.has(candidate)); if (remaining.length) this.session.blocked[id] = remaining; else delete this.session.blocked[id]; }
        if (linkedPauses.size) { await this.saveState(); await this.saveSession(); }
        return { groupId, folderId: folder.id, title: folderTitle(title) };
      } catch (error) {
        this.state = beforeState;
        this.session = previousSession;
        if (created.length) await this.api.tabs.remove(created.map((tab) => tab.id)).catch((cleanupError) => console.error('关闭本次恢复创建的tabs失败:', cleanupError));
        await this.saveState(); await this.saveSession();
        throw error;
      }
    });
  }
  resolve(groupId, recordId) {
    return this.serial(async () => {
      await this.load();
      await this.refreshFolders();
      await this.refreshCloud();
      if (this.cloudConflicts.length) throw new Error('旧书签目录的身份标记存在冲突，请先确认原目录。');
      if (!this.session.issues[groupId]) throw new Error('该组已完成恢复或已关闭，请刷新状态。');
      const current = await this.currentGroup(groupId);
      if (!current?.entries) throw new Error('该组已关闭或仍在加载，请稍后重试。');
      if (recordId) {
        const record = this.state.records[recordId];
        if (!record || Object.values(this.session.bindings).includes(recordId)) throw new Error('所选目录不存在或已关联另一个打开的组。');
        const folder = await this.getNode(record.folderId);
        if (!folder || folder.url || folder.unmodifiable) throw new Error('所选原目录已删除或不可写入，请重新检查。');
        const markers = scanCloudFolders([{ ...folder, children: await this.api.bookmarks.getChildren(folder.id) }]);
        if (markers.length && (!markers[0].valid || markers[0].links[0].id !== record.id)) throw new Error('原目录的身份标记已改变，请重新检查。');
        await this.reuseConfirmedRoot(folder);
        await this.bind(groupId, record, { confirmed: true });
      } else {
        await this.createRecord(groupId, current.group.title);
      }
      delete this.session.pending[groupId];
      await this.saveSession();
      return this.status();
    });
  }
}
