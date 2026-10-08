export const STATE_KEY = 'tabGroupBookmarkSync';
export const SESSION_KEY = 'tabGroupBookmarkSession';
export const SETTLE_MS = 1400;
const ROOT_TITLE = 'Tab Group Sync';
const COLORS = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
const clone = (value) => structuredClone(value);
const signature = (entries) => JSON.stringify(entries.map((entry) => entry.url).sort());
const folderTitle = (title) => title || '未命名标签组';
const tabEntries = (tabs) => tabs.filter((tab) => !tab.incognito && tab.url).sort((a, b) => a.index - b.index).map((tab) => ({ tabId: tab.id, url: tab.url, title: tab.title || tab.url }));
const sameEntries = (a, b) => JSON.stringify(a.map(({ tabId, url, title }) => ({ tabId, url, title }))) === JSON.stringify(b.map(({ tabId, url, title }) => ({ tabId, url, title })));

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
    this.state = stored[STATE_KEY] || { version: 1, records: {}, rootId: null, rootToken: this.uuid() };
    if (this.state.version !== 1) throw new Error('不支持的映射数据版本，请保留现有书签并检查扩展版本。');
    const sessionData = await this.api.storage.session.get(SESSION_KEY);
    this.session = sessionData[SESSION_KEY];
    if (!this.session) {
      this.session = { epoch: this.uuid(), bindings: {}, recovery: Object.values(this.state.records).filter((record) => record.status === 'active' || record.status === 'snapshot').map((record) => record.id), pending: {}, issues: {} };
      await this.saveSession();
    }
  }
  async saveState() { await this.api.storage.local.set({ [STATE_KEY]: this.state }); }
  async saveSession() { await this.api.storage.session.set({ [SESSION_KEY]: this.session }); }
  async getNode(id) {
    if (!id) return null;
    // Only missing-node errors mean deletion; transient API errors must be retried.
    try { return (await this.api.bookmarks.get(id))[0] || null; }
    catch (error) {
      if (/can't find|not found|no (bookmark|node)|invalid bookmark/i.test(String(error))) return null;
      throw error;
    }
  }
  async ensureRoot() {
    const existing = await this.getNode(this.state.rootId);
    if (existing && !existing.url && !existing.unmodifiable) {
      if (existing.title === `Tab Group Sync setup ${this.state.rootToken}`) await this.api.bookmarks.update(existing.id, { title: ROOT_TITLE });
      return existing.id;
    }
    await this.saveState(); // Persist the creation token before creating any bookmark node.
    const parents = await this.api.bookmarks.getChildren('0');
    const parent = parents.find((node) => node.folderType === 'bookmarks-bar' && !node.syncing && !node.unmodifiable) || parents.find((node) => node.folderType === 'bookmarks-bar' && !node.unmodifiable) || parents.find((node) => node.id === '1' && !node.unmodifiable) || parents.find((node) => !node.unmodifiable && !node.url);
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
      if (tabs.some((tab) => !tab.url)) return { group, entries: null };
      return { group, entries: tabEntries(tabs) };
    } catch (error) {
      if (/no group|not found|invalid group|can't find/i.test(String(error))) return null;
      throw error;
    }
  }

  // Each occurrence consumes one bookmark. A tab's existing ID wins over URL matching.
  async writeFolder(record, desired) {
    const folderId = await this.ensureFolder(record);
    const children = await this.api.bookmarks.getChildren(folderId);
    const unused = new Map(children.filter((child) => child.url && !child.unmodifiable).map((child) => [child.id, child]));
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
    if (!record.transaction) return;
    const before = record.transaction;
    record.entries = await this.writeFolder(record, before.entries);
    record.title = before.title;
    await this.api.bookmarks.update(record.folderId, { title: folderTitle(before.title) });
    delete record.transaction;
    await this.saveState();
  }
  async archive(record) {
    await this.rollback(record);
    record.status = 'snapshot';
    delete record.recoverable; // Legacy versions excluded explicitly closed groups from recovery.
    await this.saveState();
  }
  async bind(groupId, record) {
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

  async reconcile() {
    return this.serial(async () => {
      await this.load();
      try {
        // A previous worker may have died halfway through a write, including during browser shutdown.
        for (const record of Object.values(this.state.records)) if (record.transaction) await this.rollback(record);
        const groups = await this.api.tabGroups.query({});
        const live = new Map();
        for (const group of groups) {
          const current = await this.currentGroup(group.id);
          if (current) live.set(String(group.id), current);
        }
        // Missing groups keep their original folder, which remains eligible for later reuse.
        for (const [groupId, recordId] of Object.entries(this.session.bindings)) {
          const record = this.state.records[recordId];
          const current = live.get(groupId);
          const removedAndReused = this.removedGroups.has(Number(groupId)) && current?.entries && !current.entries.some((entry) => record.entries.some((old) => old.tabId === entry.tabId));
          if (!current || removedAndReused) {
            await this.archive(record);
            delete this.session.bindings[groupId];
            delete this.session.pending[groupId];
            delete this.session.issues[groupId];
          }
        }
        this.removedGroups.clear();
        for (const id of Object.keys(this.session.issues)) if (!live.has(id)) delete this.session.issues[id];
        const claimed = new Set(Object.values(this.session.bindings));
        const available = Object.values(this.state.records).filter((record) => !claimed.has(record.id) && (record.status === 'snapshot' || this.session.recovery.includes(record.id)));
        const unbound = [...live.entries()].filter(([id]) => !this.session.bindings[id]);
        // Resolve all candidates against the whole live set, so the first group cannot steal an ambiguous folder.
        const choices = new Map();
        for (const [id, current] of unbound) {
          if (!current.entries) continue;
          const moved = Object.values(this.state.records).filter((record) => !claimed.has(record.id) && record.epoch === this.session.epoch && ((record.status === 'active' && record.groupId === Number(id)) || (record.status === 'snapshot' && record.entries.length === current.entries.length && record.entries.every((old) => current.entries.some((entry) => entry.tabId === old.tabId)))));
          const matching = available.filter((record) => record.entries.length && signature(record.entries) === signature(current.entries));
          choices.set(id, moved.length ? moved : matching);
        }
        for (const [id, current] of unbound) {
          if (!current.entries || this.closingWindows.has(current.group.windowId)) continue;
          const candidates = choices.get(id) || [];
          const competitors = candidates.length === 1 ? [...choices.values()].filter((list) => list.some((record) => record.id === candidates[0].id)).length : 0;
          if (candidates.length === 1 && competitors === 1) {
            await this.bind(id, candidates[0]);
          }
        }
        for (const [id, current] of unbound) {
          if (this.session.bindings[id] || !current.entries || this.closingWindows.has(current.group.windowId)) continue;
          const candidates = choices.get(id) || [];
          if (candidates.length || this.session.issues[id] || available.some((old) => !Object.values(this.session.bindings).includes(old.id) && (old.status === 'active' || old.title === (current.group.title || '') || old.entries.some((entry) => current.entries.some((tab) => tab.url === entry.url))))) {
            // After reload, changed URLs and a renamed group can erase all matching clues.
            // An unmatched previously active record requires an explicit choice before creating another folder.
            this.session.issues[id] = { groupId: Number(id), title: folderTitle(current.group.title), tabCount: current.entries.length, candidateIds: candidates.map((record) => record.id) };
          } else {
            await this.createRecord(id, current.group.title);
          }
        }
        await this.saveSession();
        for (const [id, current] of live) {
          const record = this.state.records[this.session.bindings[id]];
          if (!record || !current.entries || this.closingWindows.has(current.group.windowId)) continue;
          record.windowId = current.group.windowId;
          record.color = current.group.color;
          if (record.transaction) await this.rollback(record);
          const desired = current.entries;
          const removed = record.entries.filter((old) => record.epoch === this.session.epoch ? !desired.some((entry) => entry.tabId === old.tabId) : false);
          if (removed.length) {
            const key = JSON.stringify(desired);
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
          record.transaction = { title: record.title, entries: clone(record.entries) };
          await this.saveState();
          const result = await this.writeFolder(record, desired);
          const folder = await this.getNode(record.folderId);
          if (folder.title !== folderTitle(fresh.group.title)) await this.api.bookmarks.update(record.folderId, { title: folderTitle(fresh.group.title) });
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
            record.entries = result;
            record.title = fresh.group.title || '';
            record.epoch = this.session.epoch;
            record.status = 'active';
            record.updatedAt = this.now();
            delete record.transaction;
            delete this.session.pending[id];
            await this.saveState();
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
    return { rootId: this.state.rootId, lastSync: this.state.lastSync, error: this.state.error, activeCount: Object.keys(this.session.bindings).length, snapshotCount: Object.values(this.state.records).filter((record) => record.status === 'snapshot').length, pending: Object.keys(this.session.pending).length, issues: Object.values(this.session.issues), folders: Object.values(this.state.records).map((record) => ({ id: record.id, folderId: record.folderId, title: folderTitle(record.title), tabCount: record.entries.length, sampleUrl: record.entries[0]?.url || '', color: record.color || null, updatedAt: record.updatedAt, active: Object.values(this.session.bindings).includes(record.id) })) };
  }
  async detectGroups() {
    try {
      const [groups, tabs] = await Promise.all([this.api.tabGroups.query({}), this.api.tabs.query({})]);
      const visible = tabs.filter((tab) => !tab.incognito);
      const windowIds = [...new Set(visible.map((tab) => tab.windowId))].sort((a, b) => a - b);
      return { detectedGroups: groups.filter((group) => visible.some((tab) => tab.groupId === group.id)).map((group) => ({ groupId: group.id, title: folderTitle(group.title), tabCount: visible.filter((tab) => tab.groupId === group.id).length, windowNumber: windowIds.indexOf(group.windowId) + 1 })), detectionError: null };
    } catch (error) {
      return { detectedGroups: null, detectionError: String(error?.message || error) };
    }
  }
  captureGroup(group) {
    return this.serial(async () => {
      await this.load();
      const record = this.state.records[this.session.bindings[group.id]];
      if (record && COLORS.has(group.color) && record.color !== group.color) { record.color = group.color; await this.saveState(); }
    });
  }
  getStatus() {
    return this.serial(async () => {
      await this.load();
      const detection = await this.detectGroups();
      const status = this.status();
      if (detection.detectedGroups) {
        const liveIds = new Set(detection.detectedGroups.map((group) => String(group.groupId)));
        const activeRecords = new Set(Object.entries(this.session.bindings).filter(([groupId]) => liveIds.has(groupId)).map(([, recordId]) => recordId));
        status.activeCount = activeRecords.size;
        for (const folder of status.folders) folder.active = activeRecords.has(folder.id);
      }
      return { ...status, ...detection };
    });
  }
  restore(recordId) {
    return this.serial(async () => {
      await this.load();
      const record = this.state.records[recordId];
      if (!record) throw new Error('找不到所选书签folder的关联记录。');
      const staleBindings = [];
      for (const [groupId, id] of Object.entries(this.session.bindings)) {
        if (id !== recordId) continue;
        if (await this.currentGroup(groupId)) throw new Error('该folder已经关联一个打开的tab group，请先关闭或解除该组。');
        staleBindings.push(groupId);
      }
      const folder = await this.getNode(record.folderId);
      if (!folder || folder.url) throw new Error('所选书签folder已删除或无法读取。');
      const bookmarks = (await this.api.bookmarks.getChildren(folder.id)).filter((node) => node.url);
      if (!bookmarks.length) throw new Error('所选folder没有可恢复的直接书签。');
      const created = [];
      const before = clone(record);
      const previousSession = clone(this.session);
      try {
        for (const bookmark of bookmarks) created.push(await this.api.tabs.create({ url: bookmark.url, active: false, ...(created.length ? { windowId: created[0].windowId } : {}) }));
        const groupId = await this.api.tabs.group({ tabIds: created.map((tab) => tab.id), createProperties: { windowId: created[0].windowId } });
        const title = folder.title === folderTitle(record.title) ? record.title : folder.title;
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
        delete record.transaction;
        await this.bind(groupId, record);
        return { groupId, folderId: folder.id, title: folderTitle(title) };
      } catch (error) {
        this.state.records[recordId] = before;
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
      if (!this.session.issues[groupId]) throw new Error('该组已完成恢复或已关闭，请刷新状态。');
      const current = await this.currentGroup(groupId);
      if (!current?.entries) throw new Error('该组已关闭或仍在加载，请稍后重试。');
      if (recordId) {
        const record = this.state.records[recordId];
        if (!record || Object.values(this.session.bindings).includes(recordId)) throw new Error('所选目录不存在或已关联另一个打开的组。');
        await this.bind(groupId, record);
      } else {
        await this.createRecord(groupId, current.group.title);
      }
      delete this.session.pending[groupId];
      await this.saveSession();
      return this.status();
    });
  }
}
