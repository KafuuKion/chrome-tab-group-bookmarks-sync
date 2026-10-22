import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { formatFolderTitle, localDate } from '../extension/folder-titles.js';
import { markerUrl, MARKER_TITLE } from '../extension/cloud-links.js';

async function saved() {
  const f = fixture(); f.advance(new Date(2026, 9, 21, 12).getTime() - f.engine.now());
  f.group(1, 'Research'); f.tab(10, 1, 'https://one.test', 'One', 0); f.tab(11, 1, 'https://one.test', 'One', 1);
  await f.engine.reconcile(); return f;
}

test('a native group with an absent optional title receives a dated folder and restores as unnamed', async () => {
  const f = fixture(); f.group(); delete f.groups.get(1).title; f.tab(10);
  await f.engine.reconcile(); const old = structuredClone(f.record());
  assert.equal(f.nodes.get(old.folderId).title, formatFolderTitle('', localDate(f.engine.now())));
  assert.equal(old.title, ''); f.closeGroup(); await f.engine.getStatus();
  const result = await f.engine.restore(old.id); assert.equal(f.groups.get(result.groupId).title, '');
});

test('successful sync dates the same folder, renames cleanly, and advances only after the local day changes', async () => {
  const f = await saved(); const original = structuredClone(f.record()); const oldDate = localDate(f.engine.now());
  assert.equal(f.nodes.get(original.folderId).title, formatFolderTitle('Research', oldDate));
  assert.equal(f.record().title, 'Research'); f.calls.length = 0;
  await f.engine.reconcile(); assert.equal(f.calls.length, 0);
  f.advance(86400000); f.calls.length = 0; await f.engine.getStatus(); assert.equal(f.calls.length, 0);
  await f.engine.reconcile(); assert.equal(f.record().folderId, original.folderId); assert.equal(f.record().id, original.id);
  assert.deepEqual(f.record().entries.map((item) => item.bookmarkId), original.entries.map((item) => item.bookmarkId));
  assert.equal(f.nodes.get(original.folderId).title, formatFolderTitle('Research', localDate(f.engine.now())));
  assert.equal(f.calls.filter((call) => call.name === 'update' && call.args[0] === original.folderId).length, 1);
  f.groups.get(1).title = 'Renamed'; await f.engine.reconcile(); assert.equal(f.nodes.get(original.folderId).title, formatFolderTitle('Renamed', localDate(f.engine.now())));
});

test('closed snapshots and paused deleted folders never receive a fresh sync date', async () => {
  const f = await saved(); const old = structuredClone(f.record()); const label = f.nodes.get(old.folderId).title;
  f.closeGroup(); f.advance(86400000); f.calls.length = 0; await f.engine.reconcile(); await f.engine.getStatus();
  assert.equal(f.nodes.get(old.folderId).title, label); assert.equal(f.calls.length, 0);
  assert.equal(f.engine.status().folders[0].lastSyncedDate, old.lastSyncedDate);
});

test('a group closing during a write rolls back its original date and complete snapshot', async () => {
  const f = await saved(); const old = structuredClone(f.record()); const name = f.nodes.get(old.folderId).title;
  f.advance(86400000); f.tab(12, 1, 'https://new.test', 'New', 2); let closed = false;
  f.setHook((method, details) => { if (method === 'create' && details.url && !closed) { closed = true; f.closeGroup(); } });
  await f.engine.reconcile(); assert.equal(f.nodes.get(old.folderId).title, name);
  assert.equal(f.engine.state.records[old.id].lastSyncedDate, old.lastSyncedDate);
  assert.deepEqual(f.children(old.folderId).map((item) => item.url), old.entries.map((item) => item.url));
});

test('a failed folder rename does not advance the recorded sync date and remains retryable', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.advance(86400000); f.groups.get(1).title = 'New name';
  f.setHook((method, id) => { if (method === 'update' && id === old.folderId) throw new Error('Rename failed'); });
  await assert.rejects(f.engine.reconcile(), /Rename failed/); assert.equal(f.record().lastSyncedDate, old.lastSyncedDate); assert.ok(f.record().transaction);
  f.setHook(null); f.restartWorker(); await f.engine.reconcile(); assert.equal(f.record().id, old.id); assert.equal(f.record().lastSyncedDate, localDate(f.engine.now()));
});

for (const mode of ['changed', 'unchanged', 'cloud']) test(`closing during the date rename preserves the previous date and snapshot (${mode})`, async () => {
  const f = await saved(); if (mode === 'cloud') await f.engine.setCloudEnabled(true);
  const old = structuredClone(f.record()); const name = f.nodes.get(old.folderId).title;
  f.advance(86400000); if (mode === 'changed') f.tab(12, 1, 'https://new.test', 'New', 2);
  let closed = false;
  f.setHook((method, id) => { if (method === 'update' && id === old.folderId && !closed) { closed = true; f.closeGroup(); } });
  await f.engine.reconcile({ repairBookmarks: mode !== 'cloud' }); await f.engine.getStatus();
  assert.equal(closed, true); assert.equal(f.nodes.get(old.folderId).title, name);
  assert.equal(f.engine.state.records[old.id].lastSyncedDate, old.lastSyncedDate);
  assert.deepEqual(f.children(old.folderId).filter((item) => item.url && !item.url.startsWith('about:blank#')).map((item) => item.url), old.entries.map((item) => item.url));
});

test('restoring a group strips only the extension-added date, preserves duplicate URLs and the original folder', async () => {
  const f = await saved(); const old = structuredClone(f.record()); f.closeGroup(); await f.engine.getStatus();
  const result = await f.engine.restore(old.id); assert.equal(f.groups.get(result.groupId).title, 'Research'); assert.equal(result.folderId, old.folderId);
  assert.equal(f.tabs.size, 2); assert.equal(f.engine.state.records[old.id].lastSyncedDate, old.lastSyncedDate);
});

test('dated cloud folders import the original group name and date without updating a closed snapshot', async () => {
  const f = fixture(); const title = 'Research（最后同步：2026-10-01）'; const folder = await f.api.bookmarks.create({ parentId: '1', title: formatFolderTitle(title, '2026-10-21') });
  await f.api.bookmarks.create({ parentId: folder.id, url: 'https://one.test', title: 'One' });
  await f.api.bookmarks.create({ parentId: folder.id, title: MARKER_TITLE, url: markerUrl({ id: 'dated-cloud', color: 'purple', datedTitle: true }) });
  await f.engine.setCloudEnabled(true); const record = f.engine.state.records['dated-cloud'];
  assert.equal(record.title, title); assert.equal(record.lastSyncedDate, '2026-10-21');
  const result = await f.engine.restore(record.id); assert.equal(f.groups.get(result.groupId).title, title); assert.equal(f.nodes.get(folder.id).title, formatFolderTitle(title, '2026-10-21'));
});

test('unchanged cloud native groups cannot stamp today onto remotely edited bookmarks', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record());
  await f.api.bookmarks.update(old.entries[0].bookmarkId, { title: 'Remote title' }); const before = structuredClone(f.children(old.folderId)); const label = f.nodes.get(old.folderId).title;
  f.advance(86400000); f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.nodes.get(old.folderId).title, label); assert.deepEqual(f.children(old.folderId), before); assert.equal(f.calls.length, 0);
});

test('verified unchanged cloud native content can advance the date without changing ordinary bookmarks', async () => {
  const f = await saved(); await f.engine.setCloudEnabled(true); const old = structuredClone(f.record()); const before = structuredClone(f.children(old.folderId));
  f.advance(86400000); f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.nodes.get(old.folderId).title, formatFolderTitle('Research', localDate(f.engine.now()))); assert.deepEqual(f.children(old.folderId), before);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].args[0], old.folderId);
});
