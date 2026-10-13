import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { STATE_KEY } from '../extension/sync-engine.js';
import { markerUrl, MARKER_TITLE } from '../extension/cloud-links.js';

async function partialWrite() {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile();
  const original = structuredClone(f.record());
  f.record().transaction = { title: original.title, entries: structuredClone(original.entries) };
  await f.engine.saveState(); await f.api.bookmarks.remove(original.entries[0].bookmarkId);
  return { f, original };
}

test('restore completes an interrupted closed-group transaction before opening the full successful snapshot', async () => {
  const { f, original } = await partialWrite(); f.closeGroup(); f.restartWorker(); f.calls.length = 0;
  const status = await f.engine.getStatus();
  assert.equal(status.folders[0].pendingRecovery, true); assert.equal(f.children(original.folderId).length, 1); assert.equal(f.calls.length, 0);
  const restored = await f.engine.restore(original.id);
  assert.equal(f.tabs.size, 2); assert.equal(f.record(restored.groupId).id, original.id); assert.equal(f.record(restored.groupId).entries.length, 2);
  assert.deepEqual(f.children(original.folderId).map(({ url, title }) => ({ url, title })), original.entries.map(({ url, title }) => ({ url, title })));
  assert.equal(f.engine.state.records[original.id].transaction, undefined); assert.equal((await f.engine.getStatus()).folders[0].pendingRecovery, false);
});

test('restore refuses an already-open interrupted group and preserves its transaction without bookmark writes', async () => {
  const { f, original } = await partialWrite(); f.restartWorker(); f.calls.length = 0;
  await assert.rejects(f.engine.restore(original.id), /已经关联/);
  assert.equal(f.tabs.size, 2); assert.equal(f.groups.size, 1); assert.equal(f.children(original.folderId).length, 1); assert.equal(f.calls.length, 0);
  assert.ok(f.engine.state.records[original.id].transaction); assert.ok(f.local[STATE_KEY].records[original.id].transaction);
});

test('a failed restore rollback keeps its journal and can be retried without opening partial tabs', async () => {
  const { f, original } = await partialWrite(); f.closeGroup(); f.restartWorker(); let fail = true;
  f.setHook((name, details) => { if (fail && name === 'create' && details.url) { fail = false; throw new Error('Temporary rollback bookmark failure'); } });
  await assert.rejects(f.engine.restore(original.id), /Temporary rollback/); assert.equal(f.tabs.size, 0);
  assert.ok(f.engine.state.records[original.id].transaction); assert.ok(f.local[STATE_KEY].records[original.id].transaction);
  f.setHook(null); const restored = await f.engine.restore(original.id); assert.equal(f.record(restored.groupId).entries.length, 2); assert.equal(f.tabs.size, 2);
});

test('a failed rollback checkpoint retains the journal after bookmark recovery and permits retry', async () => {
  const { f, original } = await partialWrite(); f.closeGroup(); f.restartWorker(); await f.engine.getStatus();
  const save = f.api.storage.local.set; let fail = true;
  f.api.storage.local.set = async (value) => { if (fail && !value[STATE_KEY]?.records[original.id].transaction) { fail = false; throw new Error('Temporary rollback checkpoint failure'); } return save(value); };
  await assert.rejects(f.engine.restore(original.id), /Temporary rollback checkpoint/); assert.equal(f.tabs.size, 0); assert.equal(f.children(original.folderId).length, 2);
  assert.ok(f.engine.state.records[original.id].transaction); assert.ok(f.local[STATE_KEY].records[original.id].transaction);
  const restored = await f.engine.restore(original.id); assert.equal(f.record(restored.groupId).entries.length, 2); assert.equal(f.tabs.size, 2);
});

test('a returned folder cannot restore duplicates while its original group is awaiting pause identification', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); await f.engine.setCloudEnabled(true);
  const original = structuredClone(f.record());
  for (const child of f.children(original.folderId)) f.nodes.delete(child.id); f.nodes.delete(original.folderId);
  await f.engine.getStatus(); f.closeGroup(); await f.engine.getStatus();
  const returned = await f.api.bookmarks.create({ parentId: '1', title: original.title });
  for (const entry of original.entries) await f.api.bookmarks.create({ parentId: returned.id, url: entry.url, title: entry.title });
  await f.api.bookmarks.create({ parentId: returned.id, title: MARKER_TITLE, url: markerUrl(original) });
  await f.engine.recoverFolder(original.id, returned.id);
  f.group(50, original.title); f.tab(500, 50, original.entries[0].url, original.entries[0].title, 0); f.tab(501, 50, original.entries[1].url, original.entries[1].title, 1);
  f.calls.length = 0; const status = await f.engine.getStatus();
  assert.equal(status.detectedGroups[0].paused, true); assert.equal(status.folders[0].uncertain, true); assert.equal(status.pausedGroups.length, 1);
  await assert.rejects(f.engine.restore(original.id), /可能已对应/); assert.equal(f.groups.size, 1); assert.equal(f.tabs.size, 2); assert.equal(f.calls.length, 0);
  await f.engine.beginResume(status.pausedGroups[0].id, 50); await f.engine.resolve(50, original.id);
  assert.equal(f.record(50).folderId, returned.id); assert.equal((await f.engine.getStatus()).pausedGroups.length, 0);
});
