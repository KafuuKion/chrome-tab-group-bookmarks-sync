import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { STATE_KEY } from '../extension/sync-engine.js';

async function divergedSnapshot() {
  const f = fixture(); f.group(1, 'Project'); f.tab(10, 1, 'https://local.test/a'); f.tab(11, 1, 'https://local.test/b');
  await f.engine.reconcile(); await f.engine.setCloudEnabled(true); const original = structuredClone(f.record());
  await f.api.bookmarks.update(original.folderId, { title: 'Remote renamed' });
  await f.api.bookmarks.update(original.entries[0].bookmarkId, { url: 'https://remote.test/x' });
  await f.api.bookmarks.update(original.entries[1].bookmarkId, { url: 'https://remote.test/y' });
  f.closeGroup(); await f.engine.getStatus(); f.restartBrowser();
  return { f, original };
}

for (const mode of ['status', 'direct-sync']) {
  for (const clue of ['native-title', 'local-url-overlap']) test(`${mode} retains the original folder when only ${clue} survives remote cache changes and restart`, async () => {
    const { f, original } = await divergedSnapshot();
    f.group(70, clue === 'native-title' ? 'Project' : 'Native renamed');
    f.tab(700, 70, clue === 'native-title' ? 'https://new-native.test/one' : 'https://local.test/a'); f.tab(701, 70, 'https://new-native.test/two');
    await f.engine.setCloudEnabled(true); const before = structuredClone(f.children(original.folderId)); f.calls.length = 0;
    const status = mode === 'status' ? await f.engine.getStatus() : await f.engine.reconcile({ repairBookmarks: false });
    assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1, 'partial recovery cannot create another identity');
    assert.equal(status.folders.length, 1); assert.equal(status.folders[0].folderId, original.folderId); assert.equal(status.issues.length, 1);
    assert.equal(f.calls.length, 0); assert.deepEqual(f.children(original.folderId), before);
    await f.engine.reconcile({ repairBookmarks: false }); assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1);
    await f.engine.resolve(70, original.id); await f.engine.reconcile();
    assert.equal(f.record(70).id, original.id); assert.equal(f.record(70).folderId, original.folderId); assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1);
  });
}

test('partial local recovery keeps the original folder non-restorable until its open group is identified', async () => {
  const { f, original } = await divergedSnapshot(); f.group(70, 'Native renamed'); f.tab(700, 70, 'https://local.test/a'); f.tab(701, 70, 'https://new-native.test/two');
  await f.engine.setCloudEnabled(true); const status = await f.engine.getStatus();
  assert.equal(status.folders[0].uncertain, true); await assert.rejects(f.engine.restore(original.id), /可能已对应/); assert.equal(f.groups.size, 1); assert.equal(f.tabs.size, 2);
});

test('a closed snapshot with no matching local or remote clues does not block an unrelated new group', async () => {
  const { f, original } = await divergedSnapshot(); f.group(70, 'Independent project'); f.tab(700, 70, 'https://independent.test/one');
  await f.engine.setCloudEnabled(true); const status = await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(status.issues.length, 0); assert.equal(Object.keys(f.local[STATE_KEY].records).length, 2); assert.notEqual(f.record(70).id, original.id); assert.notEqual(f.record(70).folderId, original.folderId);
});

test('missing original folders stay paused even when their last local title and URL clues match', async () => {
  const { f, original } = await divergedSnapshot();
  f.group(70, 'Project'); f.tab(700, 70, 'https://local.test/a'); f.tab(701, 70, 'https://local.test/b');
  await f.engine.setCloudEnabled(true); await f.engine.getStatus(); assert.equal(f.record(70).id, original.id);
  for (const child of f.children(original.folderId)) f.nodes.delete(child.id); f.nodes.delete(original.folderId);
  f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false }); const status = await f.engine.getStatus();
  assert.equal(status.deletedFolders.length, 1); assert.equal(status.folders.length, 0); assert.equal(f.calls.length, 0);
});
