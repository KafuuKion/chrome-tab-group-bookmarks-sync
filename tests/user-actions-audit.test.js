import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { isMarker, markerUrl, MARKER_TITLE } from '../extension/cloud-links.js';
function removeTree(f, id) { for (const child of f.children(id)) removeTree(f, child.id); f.nodes.delete(id); }
async function saved() { const f = fixture(); f.group(1, 'Project'); f.tab(10, 1, 'https://one.test', 'Local one', 0); f.tab(11, 1, 'https://two.test', 'Local two', 1); await f.engine.reconcile(); return f; }
async function returnedFolder(f, old, { color = 'orange', title = 'Project', parentId = '1' } = {}) {
  const folder = await f.api.bookmarks.create({ parentId, title });
  for (const entry of old.entries) await f.api.bookmarks.create({ parentId: folder.id, url: entry.url, title: 'Returned ' + entry.title });
  await f.api.bookmarks.create({ parentId: folder.id, title: MARKER_TITLE, url: markerUrl({ id: old.id, color }) });
  return folder;
}

test('Chrome restart and first cloud scan preserve remote titles, bookmark order and marker color when local group is unchanged', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record());
  await f.api.bookmarks.update(old.entries[0].bookmarkId, { title: 'Remote title' }); await f.api.bookmarks.move(old.entries[1].bookmarkId, { index: 0 });
  const marker = f.children(old.folderId).find(isMarker); await f.api.bookmarks.update(marker.id, { url: markerUrl({ ...old, color: 'orange' }) }); const remote = structuredClone(f.children(old.folderId));
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50, 'https://one.test', 'Local one', 0); f.tab(501, 50, 'https://two.test', 'Local two', 1); f.calls.length = 0;
  await f.engine.setCloudEnabled(true); await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.record(50).id, old.id); assert.deepEqual(f.children(old.folderId), remote); assert.equal(f.calls.length, 0);
  f.tabs.get(500).title = 'Local changed later'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(old.entries[0].bookmarkId).title, 'Local changed later');
  assert.equal(f.children(old.folderId).find(isMarker).url, markerUrl({ ...old, color: 'orange' }));
  await f.engine.reconcile(); assert.equal(f.children(old.folderId).find(isMarker).url, markerUrl({ ...old, color: 'blue' }));
});

test('Chrome storage key ordering after restart cannot make an unchanged local baseline overwrite remote content', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record());
  await f.api.bookmarks.update(old.entries[0].bookmarkId, { title: 'Remote title survives storage sorting' }); await f.api.bookmarks.move(old.entries[1].bookmarkId, { index: 0 });
  const marker = f.children(old.folderId).find(isMarker); await f.api.bookmarks.update(marker.id, { url: markerUrl({ ...old, color: 'orange' }) }); const remote = structuredClone(f.children(old.folderId));
  const sortKeys = (value) => Array.isArray(value) ? value.map(sortKeys) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])])) : value;
  for (const area of [f.api.storage.local, f.api.storage.session]) { const get = area.get; area.get = async (key) => sortKeys(await get(key)); }
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50, 'https://one.test', 'Local one', 0); f.tab(501, 50, 'https://two.test', 'Local two', 1); f.calls.length = 0;
  await f.engine.setCloudEnabled(true); assert.deepEqual(Object.keys(f.engine.state.records[old.id].localSnapshot), ['entries', 'title']); assert.deepEqual(Object.keys(f.engine.state.records[old.id].localSnapshot.entries[0]), ['title', 'url']);
  await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false }); await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.record(50).id, old.id); assert.deepEqual(f.children(old.folderId), remote); assert.equal(f.calls.length, 0);
  f.tabs.get(500).title = 'An actual later native title change'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(old.entries[0].bookmarkId).title, 'An actual later native title change');
  assert.equal(f.children(old.folderId).find(isMarker).url, markerUrl({ ...old, color: 'orange' }));
});

test('explicitly confirming an imported folder establishes a local baseline without rewriting remote custom titles', async () => {
  const f = fixture(); const folder = await returnedFolder(f, { id: 'cloud-project', entries: [{ url: 'https://one.test', title: 'Custom' }] }); const before = structuredClone(f.children(folder.id));
  f.group(1, 'Project'); f.tab(10, 1, 'https://one.test', 'Actual page title'); await f.engine.setCloudEnabled(true); f.calls.length = 0;
  await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.engine.session.bindings[1], undefined); await f.engine.resolve(1, 'cloud-project'); await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.record().folderId, folder.id); assert.deepEqual(f.children(folder.id), before); assert.equal(f.calls.length, 0);
  f.tabs.get(10).title = 'Changed page title'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.children(folder.id)[0].title, 'Changed page title');
});

test('worker restart and routine scans keep a remote marker color while local color is unchanged', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); const marker = f.children(old.folderId).find(isMarker);
  await f.api.bookmarks.update(marker.id, { url: markerUrl({ ...old, color: 'pink' }) }); f.restartWorker(); f.calls.length = 0;
  await f.engine.setCloudEnabled(true); await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(marker.id).url, markerUrl({ ...old, color: 'pink' })); assert.equal(f.calls.length, 0);
  f.groups.get(1).color = 'green'; await f.engine.captureGroup(f.groups.get(1)); assert.equal(f.nodes.get(marker.id).url, markerUrl({ ...old, color: 'green' }));
});

test('a returned UUID with changed folder and bookmark IDs is offered but stays paused until confirmed', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); removeTree(f, old.folderId); await f.engine.getStatus(); const folder = await returnedFolder(f, old); const returned = structuredClone(f.children(folder.id)); f.calls.length = 0;
  let status = await f.engine.getStatus(); assert.equal(status.deletedFolders[0].recoveryFolders[0].folderId, folder.id); assert.equal(status.detectedGroups[0].paused, true);
  await f.engine.reconcile({ repairBookmarks: false }); assert.deepEqual(f.children(folder.id), returned); assert.equal(f.calls.length, 0);
  await f.engine.recoverFolder(old.id, folder.id); status = await f.engine.getStatus(); assert.equal(status.deletedFolders.length, 0); assert.equal(f.record().id, old.id); assert.equal(f.record().folderId, folder.id);
  await f.engine.reconcile({ repairBookmarks: false }); assert.deepEqual(f.children(folder.id), returned); assert.equal(f.calls.length, 0); assert.ok(f.record().entries.every((entry) => !old.entries.some((previous) => previous.bookmarkId === entry.bookmarkId)));
});

test('duplicate returned markers and stale confirmation cannot select a folder arbitrarily', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); removeTree(f, old.folderId); const first = await returnedFolder(f, old); const second = await returnedFolder(f, old); f.calls.length = 0;
  const status = await f.engine.getStatus(); assert.equal(status.cloud.conflicts.length, 2); assert.equal(status.deletedFolders[0].recoveryFolders.length, 0);
  await assert.rejects(f.engine.recoverFolder(old.id, first.id), /唯一找回|冲突/); removeTree(f, second.id); await f.engine.getStatus(); removeTree(f, first.id);
  await assert.rejects(f.engine.recoverFolder(old.id, first.id), /唯一找回/); assert.equal(f.calls.length, 0);
});

test('account root absence is reported as temporarily unavailable, preserving the local snapshot', async () => {
  const f = await saved(); f.nodes.get('1').syncing = true; f.nodes.get(f.record().folderId).syncing = true; await f.engine.setCloudEnabled(true); await f.engine.getStatus(); const old = structuredClone(f.record());
  removeTree(f, '1'); f.nodes.set('local-bar', { id: 'local-bar', parentId: '0', title: 'Local', folderType: 'bookmarks-bar', syncing: false }); f.calls.length = 0;
  const status = await f.engine.getStatus(); assert.equal(status.deletedFolders[0].missingReason, 'account-unavailable'); assert.equal(status.detectedGroups[0].paused, true); assert.deepEqual(f.engine.state.records[old.id].entries, old.entries); assert.equal(f.calls.length, 0);
});

test('deleting the managed root and Undo recover the original root ID without creating a second root', async () => {
  const f = await saved(); const rootId = f.engine.state.rootId; const oldNodes = structuredClone([...f.nodes]); removeTree(f, rootId); await f.engine.getStatus(); assert.equal(f.engine.state.rootId, null);
  for (const [id, node] of oldNodes) f.nodes.set(id, node); f.calls.length = 0; await f.engine.getStatus(); assert.equal(f.engine.state.rootId, rootId);
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile(); assert.equal(f.engine.state.rootId, rootId); assert.equal(f.children('1').filter((node) => !node.url).length, 1);
});

test('changing titles does not indefinitely postpone removing a closed member bookmark', async () => {
  const f = await saved(); const folderId = f.record().folderId; f.tabs.delete(11);
  for (let i = 0; i < 6; i += 1) { f.tabs.get(10).title = 'Live counter ' + i; f.advance(1000); await f.engine.reconcile(); }
  assert.equal(f.children(folderId).length, 1); assert.equal(f.children(folderId)[0].title, 'Live counter 5'); assert.equal(f.engine.status().pending, 0);
});

test('paused auto sync after Chrome restart still identifies open groups and rejects duplicate restore', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(70, 'Project'); f.tab(700, 70, 'https://one.test', 'Local one', 0); f.tab(701, 70, 'https://two.test', 'Local two', 1); f.calls.length = 0;
  const status = await f.engine.getStatus(); assert.equal(status.activeCount, 1); assert.equal(status.folders[0].active, true); assert.equal(status.detectedGroups[0].recordId, old.id);
  await assert.rejects(f.engine.restore(old.id), /已经关联/); assert.equal(f.groups.size, 1); assert.equal(f.tabs.size, 2); assert.equal(f.calls.length, 0);
});

test('ambiguous open groups keep the saved folder non-restorable until its association is confirmed', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.groups.clear(); f.tabs.clear(); f.restartBrowser();
  for (const id of [70, 80]) { f.group(id, 'Project'); f.tab(id * 10, id, 'https://one.test', 'Local one', 0); f.tab(id * 10 + 1, id, 'https://two.test', 'Local two', 1); }
  const status = await f.engine.getStatus(); assert.equal(status.issues.length, 2); assert.equal(status.folders[0].uncertain, true); await assert.rejects(f.engine.restore(old.id), /可能已对应/); assert.equal(f.groups.size, 2);
});

test('a cloud write interrupted by group closure restores the real remote folder instead of an outdated local snapshot', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); await f.api.bookmarks.update(old.entries[1].bookmarkId, { title: 'Remote title before write' }); f.tab(12, 1, 'https://new.test', 'New title', 2); let closed = false;
  f.setHook((name) => { if (name === 'create' && !closed) { closed = true; f.closeGroup(); } });
  await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.children(old.folderId).filter((node) => !isMarker(node)).length, 2); assert.equal(f.nodes.get(old.entries[1].bookmarkId).title, 'Remote title before write');
});

test('transient loading titles during first cloud recovery do not replace remote bookmark titles', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); await f.api.bookmarks.update(old.entries[0].bookmarkId, { title: 'Remote kept title' });
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(90, 'Project'); f.tab(900, 90, 'https://one.test', 'Loading...', 0); f.tab(901, 90, 'https://two.test', 'Loading...', 1); f.tabs.get(900).status = 'loading'; f.tabs.get(901).status = 'loading';
  await f.engine.setCloudEnabled(true); f.calls.length = 0; await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(old.entries[0].bookmarkId).title, 'Remote kept title'); assert.equal(f.calls.length, 0);
  f.tabs.get(900).status = 'complete'; f.tabs.get(900).title = 'Local one'; f.tabs.get(901).status = 'complete'; f.tabs.get(901).title = 'Local two'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.calls.length, 0);
});

test('first color observation of an imported native group is a baseline, not a local color edit', async () => {
  const f = fixture(); const folder = await returnedFolder(f, { id: 'cloud-project', entries: [{ url: 'https://one.test', title: 'Custom' }] }); f.group(1, 'Project'); f.tab(10, 1, 'https://one.test', 'Actual title');
  await f.engine.setCloudEnabled(true); f.restartWorker(); await f.engine.setCloudEnabled(true); await f.engine.getStatus(); await f.engine.resolve(1, 'cloud-project'); const marker = f.children(folder.id).find(isMarker); const original = marker.url; f.calls.length = 0;
  await f.engine.captureGroup({ ...f.groups.get(1), title: 'Renamed' }); assert.equal(f.nodes.get(marker.id).url, original); assert.equal(f.calls.length, 0);
  f.groups.get(1).color = 'green'; await f.engine.captureGroup(f.groups.get(1)); assert.equal(f.nodes.get(marker.id).url, markerUrl({ id: 'cloud-project', color: 'green' }));
});

test('recovering a returned folder after group closure and restoring it consumes only its own paused identity', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); removeTree(f, old.folderId); await f.engine.getStatus(); f.closeGroup(); await f.engine.getStatus();
  const folder = await returnedFolder(f, old); await f.engine.recoverFolder(old.id, folder.id); assert.equal((await f.engine.getStatus()).pausedGroups.length, 1);
  const restored = await f.engine.restore(old.id); const status = await f.engine.getStatus(); assert.equal(status.pausedGroups.length, 0); assert.equal(f.record(restored.groupId).folderId, folder.id); assert.equal(f.record(restored.groupId).id, old.id);
});

test('a restart with temporarily unavailable tab URLs marks old active folders uncertain instead of opening duplicates', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(90, 'Project'); f.tab(900, 90); f.tabs.get(900).url = undefined;
  const status = await f.engine.getStatus(); assert.equal(status.folders[0].uncertain, true); await assert.rejects(f.engine.restore(old.id), /可能已对应/); assert.equal(f.tabs.size, 1);
});

test('upgrading a legacy cloud import without local epoch does not turn remote titles and colors into local edits', async () => {
  const f = fixture(); const folder = await returnedFolder(f, { id: 'legacy-cloud', entries: [{ url: 'https://one.test', title: 'Custom' }] }); await f.engine.setCloudEnabled(true); const record = f.engine.state.records['legacy-cloud']; delete record.localSnapshot; delete record.localColor; delete record.requiresConfirmation; await f.engine.saveState(); const before = structuredClone(f.children(folder.id));
  f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50, 'https://one.test', 'Actual page title'); f.calls.length = 0; await f.engine.setCloudEnabled(true); await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false });
  assert.deepEqual(f.children(folder.id), before); assert.equal(f.calls.length, 0);
});

test('legacy closed cloud cache with an epoch establishes a new native baseline without rewriting remote titles', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); f.closeGroup(); await f.engine.reconcile({ repairBookmarks: false });
  await f.api.bookmarks.update(old.entries[0].bookmarkId, { title: 'Remote custom title while closed' });
  const marker = f.children(old.folderId).find(isMarker); await f.api.bookmarks.update(marker.id, { url: markerUrl({ ...old, color: 'orange' }) }); await f.engine.getStatus();
  const legacy = f.engine.state.records[old.id]; assert.ok(legacy.epoch); assert.equal(legacy.entries[0].title, 'Remote custom title while closed'); delete legacy.localSnapshot; delete legacy.localColor; await f.engine.saveState();
  const remote = structuredClone(f.children(old.folderId)); f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50, 'https://one.test', 'Actual current title', 0); f.tab(501, 50, 'https://two.test', 'Local two', 1); f.calls.length = 0;
  await f.engine.setCloudEnabled(true); await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false }); assert.deepEqual(f.children(old.folderId), remote); assert.equal(f.calls.length, 0);
  f.tabs.get(500).title = 'A later local title change'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(old.entries[0].bookmarkId).title, 'A later local title change');
  assert.equal(f.children(old.folderId).find(isMarker).url, markerUrl({ ...old, color: 'orange' }));
});

test('cloud automatic sync preserves duplicate tab bookmark identities after reorder and navigation', async () => {
  const f = fixture(); f.group(1, 'Duplicates'); f.tab(10, 1, 'https://same.test', 'Same title', 0); f.tab(11, 1, 'https://same.test', 'Same title', 1); await f.engine.reconcile(); await f.engine.setCloudEnabled(true);
  const original = new Map(f.record().entries.map((entry) => [entry.tabId, entry.bookmarkId]));
  f.tabs.get(10).index = 1; f.tabs.get(11).index = 0; await f.engine.reconcile({ repairBookmarks: false });
  assert.deepEqual(f.children(f.record().folderId).filter((node) => !isMarker(node)).map((node) => node.id), [original.get(11), original.get(10)]);
  assert.deepEqual(new Map(f.record().entries.map((entry) => [entry.tabId, entry.bookmarkId])), original);
  f.tabs.get(10).url = 'https://navigated.test'; f.tabs.get(10).title = 'Navigated'; await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.nodes.get(original.get(10)).url, 'https://navigated.test'); assert.equal(f.nodes.get(original.get(11)).url, 'https://same.test');
});

test('a stale color event after group removal and ID reuse cannot update the previous folder marker', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); const before = f.children(old.folderId).find(isMarker).url;
  f.closeGroup(); f.group(1, 'Different'); f.tab(100, 1, 'https://different.test'); f.groups.get(1).color = 'green'; f.calls.length = 0; await f.engine.captureGroup(f.groups.get(1));
  assert.equal(f.children(old.folderId).find(isMarker).url, before); assert.equal(f.calls.length, 0);
});

test('a real removed-group observation retains the final local color even while automatic sync is off', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); f.groups.get(1).color = 'green'; const closing = structuredClone(f.groups.get(1)); f.closeGroup();
  await f.engine.captureGroup(closing, { removed: true }); assert.equal(f.children(old.folderId).find(isMarker).url, markerUrl({ ...old, color: 'green' }));
});

test('a failed local color publication retries on a later scan without a new color edit', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const record = f.record(); const marker = f.children(record.folderId).find(isMarker); f.groups.get(1).color = 'green'; let fail = true;
  f.setHook((name, id) => { if (name === 'update' && id === marker.id && fail) { fail = false; throw new Error('Temporary marker update failure'); } });
  await assert.rejects(f.engine.captureGroup(f.groups.get(1)), /Temporary marker/); assert.equal(f.engine.state.records[record.id].pendingColor, true);
  f.setHook(null); f.restartWorker(); await f.engine.setCloudEnabled(true); assert.equal(f.nodes.get(marker.id).url, markerUrl({ ...record, color: 'green' })); assert.equal(f.engine.state.records[record.id].pendingColor, undefined);
});

test('an uncommitted competitor cannot let a ready group claim the only original folder prematurely', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50); f.tabs.get(500).url = undefined; f.group(60, 'New project'); f.tab(600, 60, 'https://one.test', 'Local one', 0); f.tab(601, 60, 'https://two.test', 'Local two', 1); f.calls.length = 0;
  let status = await f.engine.getStatus(); assert.equal(status.activeCount, 0); assert.equal(status.folders[0].waitingForBrowser, true); assert.equal(status.detectedGroups.find((group) => group.groupId === 60).syncState, 'loading');
  await f.engine.reconcile(); assert.equal(f.engine.status().activeCount, 0); assert.equal(f.calls.length, 0);
  f.tab(500, 50, 'https://one.test', 'Local one', 0); f.tab(501, 50, 'https://two.test', 'Local two', 1); status = await f.engine.getStatus(); assert.equal(status.issues.length, 2); assert.equal(status.folders[0].id, old.id); assert.equal(status.folders[0].waitingForBrowser, false); assert.equal(f.calls.length, 0);
});

test('same-name partial recovery remains non-restorable until a user distinguishes the open group from the saved snapshot', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.closeGroup(); await f.engine.reconcile(); f.restartBrowser(); f.group(50, 'Project'); f.tab(500, 50, 'https://entirely-new.test');
  const status = await f.engine.getStatus(); assert.equal(status.folders[0].uncertain, true); assert.equal(status.issues.length, 1); await assert.rejects(f.engine.restore(old.id), /可能已对应/); assert.equal(f.groups.size, 1);
});

test('read-only recovery resolves all known groups before deciding an unrelated new group needs a choice', async () => {
  for (const order of [[70, 50, 60], [60, 70, 50], [50, 60, 70]]) {
    const f = await saved(); f.group(2, 'Other'); f.tab(20, 2, 'https://other.test', 'Other title'); await f.engine.reconcile(); const original = f.record(1).id; const other = f.record(2).id;
    f.groups.clear(); f.tabs.clear(); f.restartBrowser(); for (const id of order) f.group(id, id === 50 ? 'Project' : id === 60 ? 'Other' : 'New unrelated');
    f.tab(500, 50, 'https://one.test', 'Local one', 0); f.tab(501, 50, 'https://two.test', 'Local two', 1); f.tab(600, 60, 'https://other.test', 'Other title'); f.tab(700, 70, 'https://new-unrelated.test', 'New'); f.calls.length = 0;
    const status = await f.engine.getStatus(); assert.equal(status.issues.length, 0); assert.equal(f.record(50).id, original); assert.equal(f.record(60).id, other); assert.equal(f.calls.length, 0);
    await f.engine.reconcile(); assert.ok(f.record(70)); assert.equal(f.engine.status().folders.length, 3);
  }
});
