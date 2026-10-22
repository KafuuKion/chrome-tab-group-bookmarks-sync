import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { isMarker, parseMarker, markerUrl, MARKER_PREFIX, MARKER_TITLE } from '../extension/cloud-links.js';
import { SyncController, SETTINGS_KEY } from '../extension/sync-controller.js';

async function origin() { const f = fixture(); f.group(); f.tab(10, 1, 'https://same.test'); f.tab(11, 1, 'https://same.test'); await f.engine.reconcile(); return f; }
async function imported(f, id = 'remote-uuid', color = 'purple') {
  const folder = await f.api.bookmarks.create({ parentId: '1', title: 'Research' });
  await f.api.bookmarks.create({ parentId: folder.id, title: 'Remote first', url: 'https://same.test' });
  await f.api.bookmarks.create({ parentId: folder.id, title: 'Remote second', url: 'https://same.test' });
  await f.api.bookmarks.create({ parentId: folder.id, title: MARKER_TITLE, url: markerUrl({ id, color }) });
  return folder;
}

test('cloud defaults off and enabling adds one local marker without adding ordinary bookmarks', async () => {
  const f = await origin(); const old = structuredClone(f.record()); assert.equal(f.children(old.folderId).length, 2);
  await f.engine.setCloudEnabled(true); const markers = f.children(old.folderId).filter(isMarker);
  assert.equal(markers.length, 1); assert.deepEqual(parseMarker(markers[0]), { id: old.id, color: 'blue', dated: true });
  await f.engine.setCloudEnabled(true); assert.equal(f.children(old.folderId).length, 3);
  assert.deepEqual(f.children(old.folderId).filter((node) => !isMarker(node)).map((node) => node.id), old.entries.map((entry) => entry.bookmarkId));
});

test('different local IDs import one logical identity, duplicate URLs and original color, restoring only real bookmarks', async () => {
  const source = await origin(); source.groups.get(1).color = 'orange'; await source.engine.captureGroup(source.groups.get(1)); await source.engine.setCloudEnabled(true); const old = source.record();
  const target = fixture(); await target.api.bookmarks.create({ parentId: '1', title: 'Unrelated node' }); await target.api.bookmarks.create({ parentId: '1', title: 'Another node' }); const folder = await imported(target, old.id, 'orange');
  assert.notEqual(folder.id, old.folderId); target.calls.length = 0;
  await target.engine.getStatus(); assert.equal(Object.keys(target.engine.state.records).length, 1); assert.equal(target.engine.state.records[old.id].requiresConfirmation, true); assert.equal(target.calls.length, 0);
  await target.engine.setCloudEnabled(true); const status = await target.engine.getStatus(); assert.equal(status.folders.length, 1); assert.equal(status.folders[0].id, old.id); assert.equal(status.folders[0].folderId, folder.id);
  const result = await target.engine.restore(old.id); assert.equal(target.groups.get(result.groupId).color, 'orange'); assert.equal(target.tabs.size, 2); assert.ok([...target.tabs.values()].every((tab) => tab.url === 'https://same.test'));
  await target.engine.reconcile(); assert.equal(target.children(folder.id).filter(isMarker).length, 1); assert.equal(target.children(folder.id).filter((node) => !isMarker(node)).length, 2);
});

test('new syncing bookmark root is preferred only with cloud enabled; local state reports unsynced folders', async () => {
  const f = fixture(); f.nodes.get('1').folderType = 'bookmarks-bar'; f.nodes.get('1').syncing = false;
  f.nodes.set('account', { id: 'account', parentId: '0', title: 'Account bar', folderType: 'bookmarks-bar', syncing: true, index: 2 });
  await f.engine.setCloudEnabled(true); f.group(); f.tab(10); await f.engine.reconcile();
  assert.equal(f.nodes.get(f.engine.state.rootId).parentId, 'account');
  // The mock does not propagate syncing; real Chrome exposes that property on each node.
  f.nodes.get(f.record().folderId).syncing = false; assert.equal((await f.engine.getStatus()).cloud.folders[0].syncing, false);
});

test('marker survives disabled cloud while read-only orphan discovery leaves remote candidates unconfirmed', async () => {
  const f = await origin(); await f.engine.setCloudEnabled(true); const original = f.children(f.record().folderId).find(isMarker);
  await f.engine.setCloudEnabled(false); f.groups.get(1).color = 'red'; await f.engine.captureGroup(f.groups.get(1)); await f.engine.reconcile();
  assert.equal(f.nodes.get(original.id).url, original.url); await imported(f, 'remote-only'); f.calls.length = 0; await f.engine.getStatus(); assert.equal(f.engine.state.records['remote-only'].requiresConfirmation, true); assert.equal(f.calls.length, 0);
  f.closeGroup(); await f.engine.reconcile(); const result = await f.engine.restore(f.engine.status().folders[0].id); assert.equal((await f.api.tabs.query({ groupId: result.groupId })).length, 2);
});

test('color changes publish marker while ordinary titles and URLs stay untouched', async () => {
  const f = await origin(); await f.engine.setCloudEnabled(true); const ordinary = structuredClone(f.children(f.record().folderId).filter((node) => !isMarker(node)));
  f.groups.get(1).color = 'green'; await f.engine.captureGroup(f.groups.get(1));
  assert.equal(parseMarker(f.children(f.record().folderId).find(isMarker)).color, 'green'); assert.deepEqual(f.children(f.record().folderId).filter((node) => !isMarker(node)), ordinary);
});

test('automatic scan with unchanged local group preserves remote edits; local changes and manual sync update folder', async () => {
  const f = await origin(); await f.engine.setCloudEnabled(true); const record = f.record(); await f.api.bookmarks.update(record.entries[0].bookmarkId, { title: 'Remote edit', url: 'https://remote.test' }); f.calls.length = 0;
  await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(record.entries[0].bookmarkId).url, 'https://remote.test'); assert.equal(f.calls.length, 0);
  f.tabs.get(10).url = 'https://local.test'; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.nodes.get(record.entries[0].bookmarkId).url, 'https://local.test');
  await f.api.bookmarks.update(record.entries[0].bookmarkId, { url: 'https://another.test' }); await f.engine.reconcile(); assert.equal(f.nodes.get(record.entries[0].bookmarkId).url, 'https://local.test');
});

test('duplicate UUID folders and invalid markers block sync and never create another folder', async () => {
  const f = fixture(); await imported(f); await imported(f); f.group(); f.tab(10, 1, 'https://same.test'); f.calls.length = 0; await f.engine.setCloudEnabled(true);
  assert.equal((await f.engine.getStatus()).cloud.conflicts.length, 2); await assert.rejects(f.engine.reconcile(), /冲突/); assert.equal(f.calls.length, 0); assert.equal(Object.keys(f.engine.state.records).length, 0);
  const g = fixture(); const folder = await imported(g); const marker = g.children(folder.id).find(isMarker); await g.api.bookmarks.update(marker.id, { url: MARKER_PREFIX + 'bad-json' });
  await g.engine.setCloudEnabled(true); assert.equal((await g.engine.getStatus()).cloud.conflicts[0].reason, '关联标记无效或含多个身份'); assert.equal(parseMarker({ url: MARKER_PREFIX + encodeURIComponent(JSON.stringify({ version: 1, id: '__proto__', color: 'red' })) }), null);
});

test('same names with distinct UUIDs import separately and never identify by name', async () => {
  const f = fixture(); await imported(f, 'first'); await imported(f, 'second'); await f.engine.setCloudEnabled(true); const status = await f.engine.getStatus();
  assert.equal(status.folders.length, 2); assert.equal(status.cloud.conflicts.length, 0); assert.notEqual(status.folders[0].folderId, status.folders[1].folderId);
});

test('deleted and cleared cloud identity cannot be resurrected by a late cloud copy', async () => {
  const f = await origin(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); for (const child of f.children(old.folderId)) f.nodes.delete(child.id); f.nodes.delete(old.folderId);
  await f.engine.getStatus(); await imported(f, old.id); await f.engine.getStatus(); assert.equal(f.engine.state.records[old.id].status, 'deleted');
  await f.engine.clearDeleted([old.id]); await f.engine.getStatus(); assert.equal(f.engine.state.records[old.id], undefined); assert.equal(f.engine.status().folders.length, 0); assert.equal(f.engine.status().pausedGroups.length, 1);
  f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.calls.length, 0);
});

test('cloud toggle persists across controller restart and rejects invalid values', async () => {
  const f = await origin(); f.api.alarms = { get: async () => null, clear: async () => {}, create: async () => {} }; f.api.action = { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} };
  const controller = new SyncController(f.api, f.engine); await controller.initialize(); assert.equal((await controller.getStatus()).settings.cloudSync, false);
  await controller.saveSettings({ cloudSync: true }); assert.equal(f.local[SETTINGS_KEY].cloudSync, true); await assert.rejects(controller.saveSettings({ cloudSync: 'true' }), /开关/);
  f.restartWorker(); const restarted = new SyncController(f.api, f.engine); await restarted.initialize(); assert.equal((await restarted.getStatus()).cloud.enabled, true);
  await restarted.saveSettings({ cloudSync: false }); assert.equal((await restarted.getStatus()).cloud.enabled, false);
});

test('a failed settings checkpoint cannot leave cloud enabled when the saved switch is still off', async () => {
  const f = await origin(); f.api.alarms = { get: async () => null, clear: async () => {}, create: async () => {} };
  const controller = new SyncController(f.api, f.engine); await controller.initialize(); const set = f.api.storage.local.set;
  f.api.storage.local.set = async (values) => { if (SETTINGS_KEY in values) throw new Error('Settings storage failed'); return set(values); };
  await assert.rejects(controller.saveSettings({ cloudSync: true }), /Settings storage failed/);
  assert.equal((await controller.getStatus()).settings.cloudSync, false); assert.equal((await controller.getStatus()).cloud.enabled, false);
  // The user-authorized marker stays harmless; disabling does not erase it.
  assert.equal(f.children(f.record().folderId).filter(isMarker).length, 1);
});
