import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { STATE_KEY } from '../extension/sync-engine.js';

export function removeTree(f, id) { for (const child of f.children(id)) removeTree(f, child.id); f.nodes.delete(id); }
async function saved() { const f = fixture(); f.group(); f.tab(10); f.tab(11); await f.engine.reconcile(); return { f, original: structuredClone(f.record()) }; }

test('deleted live folder moves to deleted list without recreation even on repeated manual sync', async () => {
  const { f, original } = await saved(); removeTree(f, original.folderId); f.calls.length = 0;
  const status = await f.engine.getStatus();
  assert.equal(status.deletedFolders[0].id, original.id); assert.equal(status.folders.length, 0); assert.equal(status.detectedGroups[0].paused, true);
  f.tab(12); await f.engine.reconcile(); await f.engine.reconcile();
  assert.equal(f.calls.length, 0); assert.equal(f.children(f.engine.state.rootId).length, 0);
  assert.equal(f.local[STATE_KEY].records[original.id].status, 'deleted');
});

test('closed snapshot deletion and parent deletion are detected without writes', async () => {
  const { f, original } = await saved(); f.closeGroup(); await f.engine.reconcile();
  f.group(2, 'Other'); f.tab(20, 2); await f.engine.reconcile(); removeTree(f, f.engine.state.rootId); f.calls.length = 0;
  const status = await f.engine.getStatus();
  assert.equal(status.deletedFolders.length, 2); assert.equal(status.rootId, null); assert.equal(status.snapshotCount, 0);
  assert.equal(status.deletedFolders.find((record) => record.id === original.id).paused, false); assert.equal(f.calls.length, 0);
});

test('transient read failure changes no record and moved folders remain associated', async () => {
  const { f, original } = await saved(); const get = f.api.bookmarks.get;
  f.api.bookmarks.get = async () => { throw new Error('Temporary read failure'); };
  await assert.rejects(f.engine.getStatus(), /Temporary/); assert.equal(f.engine.state.records[original.id].status, 'active');
  f.api.bookmarks.get = get;
  await f.api.bookmarks.move(original.folderId, { parentId: '1' }); const status = await f.engine.getStatus();
  assert.equal(status.deletedFolders.length, 0); assert.equal(status.folders[0].folderId, original.folderId);
});

test('folder deleted during an update abandons its journal and never restores a new folder', async () => {
  const { f, original } = await saved(); f.tab(12); let removed = false;
  f.setHook((name, details) => { if (!removed && name === 'create' && details.url) { removed = true; removeTree(f, original.folderId); throw new Error('No node found'); } });
  await f.engine.reconcile(); assert.equal(f.engine.state.records[original.id].status, 'deleted'); assert.equal(f.engine.state.records[original.id].transaction, undefined);
  f.setHook(null); f.calls.length = 0; f.restartWorker(); await f.engine.reconcile(); assert.equal(f.calls.length, 0);
});

test('clearing one or all removes cached IDs but persists pause and leaves other folders intact', async () => {
  const { f, original } = await saved(); f.group(2, 'Other'); f.tab(20, 2); await f.engine.reconcile(); const other = structuredClone(f.record(2));
  f.group(3, 'Keep'); f.tab(30, 3); await f.engine.reconcile(); const keep = structuredClone(f.record(3));
  removeTree(f, original.folderId); removeTree(f, other.folderId); f.calls.length = 0;
  await f.engine.clearDeleted([original.id]); let status = await f.engine.getStatus();
  assert.equal(status.deletedFolders.length, 1); assert.equal(status.pausedGroups.length, 1);
  assert.equal(f.engine.state.records[original.id], undefined);
  assert.ok(!JSON.stringify(f.engine.state.pausedGroups).includes('folderId')); assert.ok(!JSON.stringify(f.engine.state.pausedGroups).includes('bookmarkId'));
  await f.engine.clearDeleted([other.id]); status = await f.engine.getStatus();
  assert.equal(status.deletedFolders.length, 0); assert.equal(status.pausedGroups.length, 2); assert.equal(f.record(3).folderId, keep.folderId);
  f.calls.length = 0; f.tab(12); await f.engine.reconcile(); assert.ok(f.nodes.has(keep.folderId)); assert.equal(f.children(f.engine.state.rootId).length, 1); assert.equal(f.calls.length, 0);
});

test('clear rejects an existing or restored folder atomically', async () => {
  const { f, original } = await saved(); const node = structuredClone(f.nodes.get(original.folderId)); removeTree(f, original.folderId); await f.engine.getStatus();
  f.nodes.set(node.id, node); await assert.rejects(f.engine.clearDeleted([original.id]), /已恢复/);
  assert.ok(f.engine.state.records[original.id]); assert.equal((await f.engine.getStatus()).deletedFolders.length, 0);
});

test('pause survives worker and browser restart even after live group changes', async () => {
  const { f, original } = await saved(); removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]);
  f.tab(10, 1, 'https://changed.test'); f.groups.get(1).title = 'Changed'; await f.engine.getStatus(); f.calls.length = 0;
  f.restartWorker(); await f.engine.reconcile(); assert.equal(f.calls.length, 0);
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50, 'Changed'); f.tab(500, 50, 'https://changed.test'); f.tab(501, 50, 'https://example.test/11');
  const status = await f.engine.getStatus(); assert.equal(status.detectedGroups[0].paused, true); await f.engine.reconcile(); assert.equal(f.calls.length, 0);
});

test('ambiguous pause keeps groups blocked until user selects group and a new folder explicitly', async () => {
  const { f, original } = await saved(); removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]);
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50); f.group(60); f.tab(500, 50, 'https://example.test/10'); f.tab(501, 50, 'https://example.test/11'); f.tab(600, 60, 'https://example.test/10'); f.tab(601, 60, 'https://example.test/11');
  f.calls.length = 0; await f.engine.reconcile(); let status = await f.engine.getStatus(); assert.equal(f.calls.length, 0); assert.deepEqual(status.pausedGroups[0].candidateGroupIds, [50, 60]);
  await f.engine.beginResume(status.pausedGroups[0].id, 50); await f.engine.reconcile(); assert.equal(f.calls.length, 0);
  f.restartWorker(); status = await f.engine.getStatus(); assert.equal(status.issues[0].forceChoice, true);
  await f.engine.resolve(50, ''); await f.engine.reconcile(); assert.equal(f.record(50).entries.length, 2); assert.equal((await f.engine.getStatus()).pausedGroups.length, 0);
});

test('explicit resume can reuse an existing snapshot with no resurrected deleted folder', async () => {
  const { f, original } = await saved(); f.group(2, 'Saved'); f.tab(20, 2); await f.engine.reconcile(); const other = structuredClone(f.record(2)); f.closeGroup(2); await f.engine.reconcile();
  removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]); const pause = (await f.engine.getStatus()).pausedGroups[0];
  await f.engine.beginResume(pause.id, 1); await f.engine.resolve(1, other.id); await f.settle();
  assert.equal(f.record(1).folderId, other.folderId); assert.equal(f.nodes.has(original.folderId), false); assert.equal(f.children(f.engine.state.rootId).length, 1);
});

test('closed paused group with changed name and every URL requires explicit resume instead of creating a folder', async () => {
  const { f, original } = await saved(); removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]);
  f.closeGroup(); await f.engine.getStatus(); f.restartBrowser(); f.group(40, 'Entirely changed'); f.tab(400, 40, 'https://entirely-new.test'); f.calls.length = 0;
  await f.engine.reconcile(); const status = await f.engine.getStatus(); assert.equal(f.calls.length, 0); assert.equal(status.detectedGroups[0].paused, true); assert.deepEqual(status.pausedGroups[0].candidateGroupIds, [40]);
});

test('a reused native group ID cannot overwrite the closed paused group identity', async () => {
  const { f, original } = await saved(); removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]);
  f.closeGroup(); f.group(1, 'Different'); f.tab(100, 1, 'https://different.test'); f.calls.length = 0;
  await f.engine.reconcile(); const status = await f.engine.getStatus(); assert.equal(f.calls.length, 0); assert.equal(status.pausedGroups[0].title, 'Research'); assert.deepEqual(status.pausedGroups[0].candidateGroupIds, [1]);
});
