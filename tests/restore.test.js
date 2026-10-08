import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';

test('restore reads current bookmarks, keeps duplicate URLs, color and original folder/bookmark mapping', async () => {
  const f = fixture(); f.group(); f.tab(10, 1, 'https://example.test/same'); f.tab(11, 1, 'https://example.test/same'); await f.engine.reconcile();
  const record = f.record(); const recordId = record.id; const folderId = record.folderId;
  f.groups.get(1).color = 'purple'; await f.engine.captureGroup(f.groups.get(1)); f.closeGroup(); await f.engine.reconcile();
  await f.api.bookmarks.update(record.entries[0].bookmarkId, { title: 'Offline edit' });
  const before = structuredClone(f.children(folderId));
  const restored = await f.engine.restore(recordId);
  assert.equal(restored.folderId, folderId); assert.equal(f.groups.get(restored.groupId).color, 'purple');
  assert.equal(f.record(restored.groupId).id, recordId); assert.equal(f.record(restored.groupId).entries[0].title, 'Offline edit');
  assert.deepEqual(f.record(restored.groupId).entries.map((entry) => entry.bookmarkId), before.map((node) => node.id));
  assert.deepEqual(f.children(folderId), before); assert.equal((await f.api.tabs.query({ groupId: restored.groupId })).length, 2);
  await assert.rejects(f.engine.restore(recordId), /已经关联/);
  const tab = [...f.tabs.values()][0]; tab.url = 'https://example.test/after-restore'; await f.engine.reconcile();
  assert.equal(f.record(restored.groupId).folderId, folderId); assert.equal(f.children(folderId)[0].url, tab.url);
});

test('restore works after ungroup while automatic sync is paused and existing binding is stale', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const record = f.record();
  f.groups.delete(1); f.tabs.get(10).groupId = -1;
  assert.equal((await f.engine.getStatus()).folders[0].active, false);
  const restored = await f.engine.restore(record.id); assert.equal(f.record(restored.groupId).folderId, record.folderId);
  assert.equal(f.engine.session.bindings[1], undefined); assert.equal(f.tabs.get(10).groupId, -1);
});

test('legacy color is explicitly unavailable and restore uses grey', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); const record = f.record(); delete record.color;
  f.closeGroup(); await f.engine.reconcile(); assert.equal((await f.engine.getStatus()).folders[0].color, null);
  const restored = await f.engine.restore(record.id); assert.equal(f.groups.get(restored.groupId).color, 'grey');
});

test('failed restore removes only newly created tabs and preserves bookmarks and original snapshot', async () => {
  const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); const record = f.record();
  f.closeGroup(); await f.engine.reconcile(); f.tab(50, -1);
  const before = structuredClone(f.children(record.folderId)); f.api.tabs.group = async () => { throw new Error('Group creation failed'); };
  await assert.rejects(f.engine.restore(record.id), /Group creation failed/);
  assert.deepEqual([...f.tabs.keys()], [50]); assert.deepEqual(f.children(record.folderId), before); assert.equal(f.engine.state.records[record.id].status, 'snapshot');
});
