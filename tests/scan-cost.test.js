import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { markerUrl, MARKER_TITLE } from '../extension/cloud-links.js';
import { formatFolderTitle, localDate } from '../extension/folder-titles.js';

async function populated(groupCount = 1, tabsPerGroup = 3) {
  const f = fixture();
  for (let groupId = 1; groupId <= groupCount; groupId += 1) {
    f.group(groupId, `Group ${groupId}`);
    for (let index = 0; index < tabsPerGroup; index += 1) f.tab(groupId * 100 + index, groupId, `https://scan.test/${groupId}/${index}`, `Tab ${index}`, index);
  }
  await f.engine.reconcile();
  return f;
}

test('unchanged twenty-group scanning checkpoints once and reads each folder once without bookmark mutations', async () => {
  const f = await populated(20, 5); let localWrites = 0; let childReads = 0;
  const set = f.api.storage.local.set; const getChildren = f.api.bookmarks.getChildren;
  f.api.storage.local.set = async (value) => { localWrites += 1; return set(value); };
  f.api.bookmarks.getChildren = async (id) => { childReads += 1; return getChildren(id); };
  f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: true });
  assert.equal(localWrites, 1); assert.equal(childReads, 20); assert.equal(f.calls.length, 0);
  assert.equal((await f.engine.getStatus()).activeCount, 20);
});

test('unchanged scanning skips markers and user subfolders while still recording native color changes', async () => {
  const f = await populated(); const record = structuredClone(f.record());
  const nested = await f.api.bookmarks.create({ parentId: record.folderId, index: 1, title: 'User nested folder' });
  const marker = await f.api.bookmarks.create({ parentId: record.folderId, index: 0, title: MARKER_TITLE, url: markerUrl(record) });
  f.groups.get(1).color = 'purple'; f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: true });
  assert.equal(f.calls.length, 0); assert.equal(f.record().color, 'purple'); assert.equal(f.record().localColor, 'purple');
  assert.ok(f.nodes.has(nested.id)); assert.ok(f.nodes.has(marker.id)); assert.equal(f.nodes.get(marker.id).url, markerUrl(record));
});

for (const change of ['title', 'url', 'order', 'replace-id', 'add', 'remove', 'folder-title']) test(`user bookmark ${change} change still repairs to the native group`, async () => {
  const f = await populated(); const record = structuredClone(f.record()); const first = record.entries[0];
  if (change === 'title') await f.api.bookmarks.update(first.bookmarkId, { title: 'User edited title' });
  if (change === 'url') await f.api.bookmarks.update(first.bookmarkId, { url: 'https://user-edited.test' });
  if (change === 'order') await f.api.bookmarks.move(first.bookmarkId, { parentId: record.folderId, index: 2 });
  if (change === 'replace-id') { await f.api.bookmarks.remove(first.bookmarkId); await f.api.bookmarks.create({ parentId: record.folderId, index: 0, title: first.title, url: first.url }); }
  if (change === 'add') await f.api.bookmarks.create({ parentId: record.folderId, title: 'User added', url: 'https://user-added.test' });
  if (change === 'remove') await f.api.bookmarks.remove(first.bookmarkId);
  if (change === 'folder-title') await f.api.bookmarks.update(record.folderId, { title: 'User renamed folder' });
  let checkpoints = 0; const set = f.api.storage.local.set; f.api.storage.local.set = async (value) => { checkpoints += 1; return set(value); };
  await f.engine.reconcile({ repairBookmarks: true });
  assert.ok(checkpoints > 1, 'changed bookmarks must pass through a persisted write transaction');
  assert.equal(f.nodes.get(record.folderId).title, formatFolderTitle(record.title, localDate(f.engine.now())));
  assert.deepEqual(f.children(record.folderId).filter((node) => node.url).map(({ url, title }) => ({ url, title })), record.entries.map(({ url, title }) => ({ url, title })));
  assert.deepEqual(f.record().entries.map((entry) => entry.bookmarkId), f.children(record.folderId).filter((node) => node.url).map((node) => node.id));
});
