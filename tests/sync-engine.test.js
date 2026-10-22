import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { STATE_KEY, SESSION_KEY } from '../extension/sync-engine.js';
import { formatFolderTitle, localDate } from '../extension/folder-titles.js';

test('installation reads all groups in multiple windows, keeps duplicate URLs and unnamed groups', async () => {
  const f = fixture();
  f.group(); f.group(2, 'Research', 2); f.group(3, '');
  f.tab(10, 1, 'https://example.test/same'); f.tab(11, 1, 'https://example.test/same'); f.tab(20, 2); f.tab(30, 3);
  await f.engine.reconcile();
  assert.equal(new Set([f.record(1).folderId, f.record(2).folderId, f.record(3).folderId]).size, 3);
  assert.equal(f.children(f.record(1).folderId).length, 2);
  assert.equal(f.nodes.get(f.record(3).folderId).title, formatFolderTitle('', localDate(f.engine.now())));
});

test('adds tabs and updates committed URL/title by tab ID without changing bookmark ID', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile();
  const id = f.record().entries[0].bookmarkId;
  f.tab(10, 1, 'https://example.test/next', 'New title'); f.tab(11);
  await f.engine.reconcile();
  assert.equal(f.record().entries[0].bookmarkId, id);
  assert.equal(f.nodes.get(id).url, 'https://example.test/next');
  assert.equal(f.nodes.get(id).title, 'New title');
  assert.equal(f.record().entries.length, 2);
});

test('tab removal and moving between groups delete only after the source group stays alive', async () => {
  const f = fixture(); f.group(); f.group(2, 'Destination'); f.tab(10); f.tab(11); f.tab(12); f.tab(20, 2);
  await f.engine.reconcile(); const oldFolder = f.record().folderId;
  f.tabs.delete(10); f.tabs.get(11).groupId = 2;
  await f.engine.reconcile(); assert.equal(f.children(oldFolder).length, 3);
  f.advance(); await f.engine.reconcile();
  assert.deepEqual(f.children(oldFolder).map((node) => node.url), ['https://example.test/12']);
  assert.equal(f.children(f.record(2).folderId).length, 2);
});

test('group rename updates folder; color/collapse changes produce zero bookmark writes', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile();
  const folderId = f.record().folderId;
  f.groups.get(1).title = 'Project A'; await f.engine.reconcile();
  assert.equal(f.nodes.get(folderId).title, formatFolderTitle('Project A', localDate(f.engine.now())));
  f.calls.length = 0; f.groups.get(1).color = 'red'; f.groups.get(1).collapsed = true;
  await f.engine.reconcile(); assert.deepEqual(f.calls, []);
});

for (const action of ['close', 'ungroup', 'last tab close', 'window close']) test(`${action} preserves the last successful snapshot`, async () => {
  const f = fixture(); f.group(); f.tab(10); if (action !== 'last tab close') f.tab(11); await f.engine.reconcile();
  const folderId = f.record().folderId; const before = f.children(folderId);
  if (action === 'ungroup') { f.groups.delete(1); for (const tab of f.tabs.values()) tab.groupId = -1; f.engine.noteGroupRemoved(1); }
  else if (action === 'window close') { f.engine.noteWindowClosing(1); f.closeGroup(); }
  else f.closeGroup();
  await f.settle();
  assert.deepEqual(f.children(folderId), before);
  assert.equal((await f.engine.getStatus()).snapshotCount, 1);
});

test('whole-group close after an initial partial contraction keeps the full snapshot', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); const folderId = f.record().folderId;
  f.tabs.delete(10); await f.engine.reconcile(); f.closeGroup(); await f.settle();
  assert.equal(f.children(folderId).length, 2);
});

test('group disappearance during destructive writes rolls back the complete previous snapshot', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); f.tab(12); await f.engine.reconcile();
  const folderId = f.record().folderId;
  f.tabs.delete(10); await f.engine.reconcile(); f.advance();
  let triggered = false;
  f.setHook((name) => { if (name === 'remove' && !triggered) { triggered = true; f.closeGroup(); } });
  await f.engine.reconcile();
  assert.equal(f.children(folderId).length, 3);
  assert.deepEqual(f.children(folderId).map((node) => node.url), ['https://example.test/10', 'https://example.test/11', 'https://example.test/12']);
  assert.equal((await f.engine.getStatus()).pending, 0);
});

test('worker suspension retains session mappings even after URL changes', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const folderId = f.record().folderId;
  f.restartWorker(); f.tab(10, 1, 'https://example.test/changed'); await f.engine.reconcile();
  assert.equal(f.record().folderId, folderId);
  assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1);
});

test('browser restart remaps new group/tab IDs, keeps duplicate occurrences and existing folders', async () => {
  const f = fixture(); f.group(); f.group(2, 'Research'); f.tab(10, 1, 'https://example.test/a'); f.tab(11, 1, 'https://example.test/a'); f.tab(20, 2, 'https://example.test/b');
  await f.engine.reconcile(); const first = f.record(1).folderId; const second = f.record(2).folderId;
  const ids = f.record(1).entries.map((entry) => entry.bookmarkId);
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(101); f.group(102); f.tab(210, 101, 'https://example.test/a'); f.tab(211, 101, 'https://example.test/a'); f.tab(220, 102, 'https://example.test/b');
  await f.engine.reconcile();
  assert.equal(f.record(101).folderId, first); assert.equal(f.record(102).folderId, second);
  assert.deepEqual(f.record(101).entries.map((entry) => entry.bookmarkId), ids);
});

test('identical restored groups do not steal folders; explicit recovery assigns each once', async () => {
  const f = fixture(); f.group(); f.group(2); f.tab(10, 1, 'https://example.test/same'); f.tab(20, 2, 'https://example.test/same'); await f.engine.reconcile();
  const records = Object.values(f.engine.state.records).map((record) => record.id);
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(100); f.group(200); f.tab(110, 100, 'https://example.test/same'); f.tab(220, 200, 'https://example.test/same');
  const status = await f.engine.reconcile(); assert.equal(status.issues.length, 2); assert.equal(status.activeCount, 0);
  await f.engine.resolve(100, records[0]); await f.engine.reconcile();
  assert.equal(f.record(100).id, records[0]); assert.equal(f.record(200).id, records[1]);
});

test('changed restored content is never automatically identified using name alone', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const folderId = f.record().folderId;
  f.restartBrowser(); f.groups.clear(); f.tabs.clear(); f.group(100); f.tab(110, 100, 'https://example.test/different');
  assert.equal((await f.engine.reconcile()).issues.length, 1);
  assert.equal(f.children(folderId)[0].url, 'https://example.test/10');
  await f.engine.resolve(100, ''); await f.engine.reconcile();
  assert.notEqual(f.record(100).folderId, folderId); assert.equal(f.children(folderId)[0].url, 'https://example.test/10');
});

test('same-name unrelated folder is not taken over; bookmark order follows tab order', async () => {
  const f = fixture(); const foreign = await f.api.bookmarks.create({ parentId: '1', title: 'Tab Group Sync' });
  f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); assert.equal(f.engine.status().activeCount, 0); assert.equal(f.engine.status().issues.length, 1);
  await f.engine.resolve(1, null); await f.engine.reconcile(); assert.notEqual(f.engine.state.rootId, foreign.id); assert.deepEqual(f.children(foreign.id), []);
  f.tabs.get(11).index = 0; await f.engine.reconcile();
  assert.deepEqual(f.children(f.record().folderId).map((node) => node.url), ['https://example.test/11', 'https://example.test/10']);
});

test('group move across windows keeps its persistent folder via surviving tab IDs', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); const folderId = f.record().folderId;
  f.groups.delete(1); f.engine.noteGroupRemoved(1); f.group(2, 'Research', 2);
  for (const tab of f.tabs.values()) { tab.groupId = 2; tab.windowId = 2; }
  await f.engine.reconcile(); assert.equal(f.record(2).folderId, folderId);
});

test('lost URL while loading defers synchronization and does not delete an existing entry', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const folderId = f.record().folderId;
  f.tabs.get(10).url = ''; await f.settle(); assert.equal(f.children(folderId).length, 1);
});

test('incognito groups are excluded', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tabs.get(10).incognito = true;
  assert.equal((await f.engine.reconcile()).activeCount, 0); assert.equal(f.nodes.size, 2);
});

test('manual direct bookmarks repaired and user subfolders preserved', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const folderId = f.record().folderId;
  const nested = await f.api.bookmarks.create({ parentId: folderId, title: 'Manual child folder' });
  await f.api.bookmarks.create({ parentId: folderId, title: 'Manual bookmark', url: 'https://manual.test' });
  await f.engine.reconcile(); assert.ok(f.nodes.has(nested.id)); assert.equal(f.children(folderId).filter((node) => node.url).length, 1);
});

test('transient write error leaves a journal, worker resumes and converges without duplicate bookmarks', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); f.tab(11);
  let failed = false;
  f.setHook((name, details) => { if (!failed && name === 'create' && details.url) { failed = true; throw new Error('Temporary write failure'); } });
  await assert.rejects(f.engine.reconcile(), /Temporary write failure/);
  assert.ok(f.local[STATE_KEY].records[f.record().id].transaction);
  f.setHook(null); f.restartWorker(); await f.engine.reconcile();
  assert.equal(f.children(f.record().folderId).length, 2); assert.equal((await f.engine.getStatus()).error, null);
});

test('creation intent recovers a folder after a crash between API creation and state checkpoint', async () => {
  const f = fixture(); f.group(); f.tab(10);
  await f.engine.load(); const record = await f.engine.createRecord(1, 'Research');
  const rootId = await f.engine.ensureRoot();
  const draft = await f.api.bookmarks.create({ parentId: rootId, title: `Tab Group Sync setup ${record.id}` });
  f.restartWorker(); await f.engine.reconcile();
  assert.equal(f.record().folderId, draft.id); assert.equal(f.children(rootId).length, 1);
});

test('concurrent requests are serialized and leave one mapped folder', async () => {
  const f = fixture(); f.group(); f.tab(10);
  await Promise.all([f.engine.reconcile(), f.engine.reconcile(), f.engine.reconcile()]);
  assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1); assert.equal(f.children(f.record().folderId).length, 1);
  assert.equal(Object.keys(f.session[SESSION_KEY].bindings).length, 1);
});

test('explicitly closed groups reopened by Chrome reuse the original folder across browser restart', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const oldFolder = f.record().folderId;
  const recordId = f.record().id; const bookmarkId = f.record().entries[0].bookmarkId;
  f.closeGroup(); await f.engine.reconcile();
  f.restartBrowser(); f.group(2); f.tab(20, 2, 'https://example.test/10'); await f.engine.reconcile();
  assert.equal(f.record(2).folderId, oldFolder); assert.equal(f.record(2).id, recordId);
  assert.equal(f.record(2).entries[0].bookmarkId, bookmarkId);
  assert.equal(f.children(f.engine.state.rootId).length, 1);
});

test('repeated synchronization and extension reload reuse one record, folder and duplicate bookmark IDs', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11, 1, 'https://example.test/10'); await f.engine.reconcile();
  const original = structuredClone(f.record());
  for (let i = 0; i < 3; i += 1) {
    await f.engine.reconcile(); f.restartBrowser(); await f.engine.reconcile();
    assert.equal(f.record().id, original.id); assert.equal(f.record().folderId, original.folderId);
    assert.deepEqual(f.record().entries.map((entry) => entry.bookmarkId), original.entries.map((entry) => entry.bookmarkId));
    assert.equal(f.children(f.engine.state.rootId).length, 1);
  }
});

test('explicit closure and reopening within one browser session never accumulates folders', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const original = structuredClone(f.record());
  let groupId = 1;
  for (let i = 2; i < 5; i += 1) {
    f.closeGroup(groupId); await f.engine.reconcile();
    f.group(i); f.tab(i * 10, i, 'https://example.test/10'); await f.engine.reconcile(); groupId = i;
    assert.equal(f.record(i).id, original.id); assert.equal(f.record(i).folderId, original.folderId);
    assert.equal(f.children(f.engine.state.rootId).length, 1);
  }
});

test('ungroup followed by a separate sync and regrouping surviving tabs reuses the folder even after URL and name changes', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); const original = structuredClone(f.record());
  f.groups.delete(1); for (const tab of f.tabs.values()) tab.groupId = -1;
  f.engine.noteGroupRemoved(1); await f.engine.reconcile();
  f.group(2, 'Changed name'); f.tab(10, 2, 'https://changed.test/one'); f.tab(11, 2, 'https://changed.test/two');
  await f.engine.reconcile();
  assert.equal(f.record(2).id, original.id); assert.equal(f.record(2).folderId, original.folderId);
  assert.deepEqual(f.record(2).entries.map((entry) => entry.bookmarkId), original.entries.map((entry) => entry.bookmarkId));
  assert.equal(f.children(f.engine.state.rootId).length, 1);
});

test('legacy snapshots marked unrecoverable are still reused after extension reload', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const original = structuredClone(f.record());
  f.closeGroup(); await f.engine.reconcile();
  f.engine.state.records[original.id].recoverable = false; await f.engine.saveState();
  f.restartBrowser(); f.group(2); f.tab(20, 2, 'https://example.test/10'); await f.engine.reconcile();
  assert.equal(f.record(2).folderId, original.folderId); assert.equal(f.children(f.engine.state.rootId).length, 1);
});

test('reload after all URLs and group name change requires explicit original-folder selection instead of duplication', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const original = structuredClone(f.record());
  f.tab(10, 1, 'https://changed.test/completely-different'); f.groups.get(1).title = 'Renamed while paused';
  f.restartBrowser(); const status = await f.engine.reconcile();
  assert.equal(status.issues.length, 1); assert.equal(f.children(f.engine.state.rootId).length, 1);
  assert.equal(f.children(original.folderId)[0].url, original.entries[0].url);
  await f.engine.resolve(1, original.id); await f.engine.reconcile();
  assert.equal(f.record().folderId, original.folderId); assert.equal(f.children(f.engine.state.rootId).length, 1);
  assert.equal(f.children(original.folderId)[0].url, 'https://changed.test/completely-different');
});

test('new unrelated groups are created after other unique reload associations have resolved, regardless of query order', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const oldFolder = f.record().folderId;
  f.groups.clear(); f.tabs.clear(); f.restartBrowser();
  f.group(2, 'Fresh'); f.tab(20, 2, 'https://fresh.test/new'); f.group(3); f.tab(30, 3, 'https://example.test/10');
  const status = await f.engine.reconcile();
  assert.equal(status.issues.length, 0); assert.equal(f.record(3).folderId, oldFolder);
  assert.notEqual(f.record(2).folderId, oldFolder); assert.equal(f.children(f.engine.state.rootId).length, 2);
});

test('two existing identical snapshots require selecting an existing folder and never produce a third automatically', async () => {
  const f = fixture(); f.group(); f.group(2); f.tab(10); f.tab(20, 2, 'https://example.test/10'); await f.engine.reconcile();
  const original = structuredClone(f.record());
  f.closeGroup(1); f.closeGroup(2); await f.engine.reconcile();
  f.restartBrowser(); f.group(3); f.tab(30, 3, 'https://example.test/10');
  const status = await f.engine.reconcile();
  assert.equal(status.issues.length, 1); assert.equal(status.issues[0].candidateIds.length, 2);
  assert.equal(f.children(f.engine.state.rootId).length, 2);
  await f.engine.resolve(3, original.id); await f.engine.reconcile();
  assert.equal(f.record(3).folderId, original.folderId); assert.equal(f.children(f.engine.state.rootId).length, 2);
});

test('window shutdown snapshot remains eligible for browser session restoration', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const oldFolder = f.record().folderId;
  f.engine.noteWindowClosing(1); f.closeGroup(); await f.engine.reconcile();
  f.restartBrowser(); f.group(2); f.tab(20, 2, 'https://example.test/10'); await f.engine.reconcile();
  assert.equal(f.record(2).folderId, oldFolder);
});

test('a crash after record creation but before session binding does not create a second record', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.load();
  f.engine.state.records.orphan = { id: 'orphan', title: 'Research', entries: [], status: 'active', epoch: f.engine.session.epoch, groupId: 1, folderId: null };
  await f.engine.saveState(); f.restartWorker(); await f.engine.reconcile();
  assert.equal(f.record().id, 'orphan'); assert.equal(Object.keys(f.engine.state.records).length, 1);
});

test('a browser restart rolls back an unfinished transaction even if the group was never restored', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); const folderId = f.record().folderId;
  const record = f.record(); record.transaction = { title: record.title, entries: structuredClone(record.entries) }; await f.engine.saveState();
  await f.api.bookmarks.remove(record.entries[0].bookmarkId);
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); await f.engine.reconcile();
  assert.equal(f.children(folderId).length, 2);
  assert.equal(Object.values(f.engine.state.records)[0].transaction, undefined);
});

test('a transient storage-session read error can be retried in the same worker', async () => {
  const f = fixture(); f.group(); f.tab(10);
  const original = f.api.storage.session.get; let failed = false;
  f.api.storage.session.get = async (key) => { if (!failed) { failed = true; throw new Error('Temporary storage read failure'); } return original(key); };
  await assert.rejects(f.engine.reconcile(), /Temporary storage read failure/);
  await f.engine.reconcile(); assert.equal(f.record().entries.length, 1);
});
