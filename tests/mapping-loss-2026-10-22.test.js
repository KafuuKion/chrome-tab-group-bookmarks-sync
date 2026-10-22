import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMappingRecovery } from '../extension/mapping-guard.js';
import { markerUrl, MARKER_TITLE } from '../extension/cloud-links.js';
import { fixture } from './fake-chrome.js';
import { STATE_KEY } from '../extension/sync-engine.js';

const page = (id, parentId, url = 'https://same.test', title = 'Page') => ({ id, parentId, title, url });
const folder = (id, parentId, title, children = [], extra = {}) => ({ id, parentId, title, children, ...extra });
const marker = (id, parentId, uuid = 'old-uuid', color = 'orange') => ({ id, parentId, title: MARKER_TITLE, url: markerUrl({ id: uuid, color }) });
const tree = (...nodes) => [folder('0', undefined, '', [folder('1', '0', 'Bookmarks bar', nodes)])];

test('lost local mappings leave an unmarked managed folder visible as a confirmation candidate', () => {
  const snapshot = tree(folder('root', '1', 'Tab Group Sync', [folder('old', 'root', 'Project', [page('a', 'old'), page('b', 'old')])])); const before = structuredClone(snapshot);
  const result = inspectMappingRecovery(snapshot);
  assert.equal(result.hasEvidence, true); assert.equal(result.roots[0].folderId, 'root'); assert.equal(result.folders.length, 1);
  assert.deepEqual(result.folders[0], { folderId: 'old', parentId: 'root', rootId: 'root', title: 'Project', tabCount: 2, entries: [{ bookmarkId: 'a', url: 'https://same.test', title: 'Page' }, { bookmarkId: 'b', url: 'https://same.test', title: 'Page' }], syncing: null, source: 'managed-root', marker: null, markerConflict: false });
  assert.deepEqual(snapshot, before);
});

test('marker evidence is detectable locally even if the root was renamed and cloud publication is off', () => {
  const result = inspectMappingRecovery(tree(folder('renamed', '1', 'Archive', [folder('old', 'renamed', 'Project', [page('a', 'old'), marker('m', 'old')])])));
  assert.equal(result.hasEvidence, true); assert.equal(result.roots.length, 0); assert.equal(result.folders[0].parentId, 'renamed'); assert.equal(result.folders[0].rootId, null);
  assert.deepEqual(result.folders[0].marker, { id: 'old-uuid', color: 'orange' }); assert.equal(result.folders[0].entries.length, 1);
});

test('each remaining unmapped folder is preserved after another candidate has been confirmed', () => {
  const result = inspectMappingRecovery(tree(folder('root', '1', 'Tab Group Sync', [folder('first', 'root', 'Project', [page('a', 'first')]), folder('second', 'root', 'Project', [page('b', 'second')])])), { confirmed: { id: 'confirmed', folderId: 'first' } });
  assert.equal(result.folders.length, 1); assert.equal(result.folders[0].folderId, 'second'); assert.equal(result.folders[0].marker, null);
});

test('identical names and URLs cannot collapse candidates or select a group identity', () => {
  const result = inspectMappingRecovery(tree(folder('root', '1', 'Tab Group Sync', [folder('first', 'root', 'Project', [page('a', 'first'), marker('m1', 'first', 'first-uuid')]), folder('second', 'root', 'Project', [page('b', 'second'), marker('m2', 'second', 'second-uuid')])])));
  assert.equal(result.folders.length, 2); assert.deepEqual(result.folders.map((item) => item.marker.id), ['first-uuid', 'second-uuid']); assert.ok(result.folders.every((item) => item.markerConflict === false));
});

test('the same marker UUID in two folders is surfaced as a conflict instead of an adoptable identity', () => {
  const result = inspectMappingRecovery(tree(folder('first', '1', 'One', [marker('m1', 'first')]), folder('second', '1', 'Two', [marker('m2', 'second')])));
  assert.equal(result.folders.length, 2); assert.ok(result.folders.every((item) => item.markerConflict));
});

test('a known folder still participates in UUID conflict detection for an unknown duplicate', () => {
  const result = inspectMappingRecovery(tree(folder('first', '1', 'One', [marker('m1', 'first')]), folder('second', '1', 'Two', [marker('m2', 'second')])), { saved: { folderId: 'first' } });
  assert.equal(result.folders.length, 1); assert.equal(result.folders[0].folderId, 'second'); assert.equal(result.folders[0].markerConflict, true);
});

test('an empty managed root is evidence of prior setup, without guessing its group folders', () => {
  const result = inspectMappingRecovery(tree(folder('root', '1', 'Tab Group Sync')));
  assert.equal(result.hasEvidence, true); assert.equal(result.folders.length, 0); assert.equal(result.roots[0].folderId, 'root');
});

test('ordinary similarly named folders and malformed marker URLs do not establish ownership', () => {
  const result = inspectMappingRecovery(tree(folder('nearly', '1', 'Tab Group Sync archives', [folder('child', 'nearly', 'Project', [page('a', 'child')])]), folder('invalid', '1', 'User folder', [{ id: 'm', parentId: 'invalid', url: 'about:blank#tab-group-bookmarks-sync=bad-json', title: MARKER_TITLE }])));
  assert.equal(result.hasEvidence, false); assert.equal(result.folders.length, 0);
});

test('managed bookmarks and all descendants are excluded from editable recovery candidates', () => {
  const result = inspectMappingRecovery(tree(folder('root', '1', 'Tab Group Sync', [folder('child', 'root', 'Project', [marker('m', 'child')])], { unmodifiable: 'managed' })));
  assert.equal(result.hasEvidence, false); assert.equal(result.folders.length, 0);
});

test('a marker is metadata and nested user folders are not recursively flattened into a tab group', () => {
  const result = inspectMappingRecovery(tree(folder('root', '1', 'Tab Group Sync', [folder('child', 'root', 'Project', [page('a', 'child'), marker('m', 'child'), folder('nested', 'child', 'User notes', [page('b', 'nested')])], { syncing: true })])));
  assert.equal(result.folders[0].tabCount, 1); assert.equal(result.folders[0].syncing, true); assert.deepEqual(result.folders[0].entries.map((entry) => entry.bookmarkId), ['a']);
});

async function savedFixture({ cloud = false, second = false } = {}) {
  const f = fixture(); f.group(1, 'Project'); f.tab(10, 1, 'https://one.test', 'Page one', 0);
  if (second) { f.group(2, 'Another'); f.tab(20, 2, 'https://two.test', 'Page two', 0); }
  await f.engine.reconcile(); if (cloud) await f.engine.setCloudEnabled(true); return f;
}
function loseMapping(f) { delete f.local[STATE_KEY]; f.restartBrowser(); f.calls.length = 0; }
const managedRoots = (f) => f.children('1').filter((node) => !node.url && node.title === 'Tab Group Sync').map((node) => node.id);

test('missing mappings with an existing unmarked root never create duplicate folders before an explicit choice', async () => {
  const f = await savedFixture(); const old = structuredClone(f.record()); const roots = managedRoots(f); const books = structuredClone(f.children(old.folderId)); loseMapping(f);
  let status = await f.engine.getStatus(); assert.equal(status.folders.length, 1); assert.equal(status.folders[0].requiresConfirmation, true); assert.equal(status.issues.length, 1); assert.equal(status.activeCount, 0);
  await f.engine.reconcile(); assert.deepEqual(managedRoots(f), roots); assert.deepEqual(f.children(old.folderId), books); assert.equal(f.calls.length, 0);
  const candidate = status.folders[0]; await f.engine.resolve(1, candidate.id); assert.equal(f.record().folderId, old.folderId); assert.equal(f.engine.state.rootId, roots[0]); assert.equal(f.record().requiresConfirmation, undefined);
  await f.engine.reconcile(); status = await f.engine.getStatus(); assert.equal(status.issues.length, 0); assert.deepEqual(managedRoots(f), roots); assert.equal(f.children(roots[0]).filter((node) => !node.url).length, 1);
});

test('confirming one recovered folder cannot bypass confirmation for another lost mapping', async () => {
  const f = await savedFixture({ second: true }); const old = [structuredClone(f.record(1)), structuredClone(f.record(2))]; loseMapping(f);
  const status = await f.engine.getStatus(); assert.equal(status.issues.length, 2); const first = status.folders.find((item) => item.folderId === old[0].folderId); await f.engine.resolve(1, first.id); await f.engine.reconcile();
  assert.equal(f.engine.session.bindings[2], undefined); assert.equal(f.engine.state.records[Object.keys(f.engine.state.records).find((id) => f.engine.state.records[id].folderId === old[1].folderId)].requiresConfirmation, true);
  assert.equal((await f.engine.getStatus()).issues.length, 1); assert.equal(managedRoots(f).length, 1);
});

test('known UUID markers are discoverable with cloud disabled without automatic publication or binding', async () => {
  const f = await savedFixture({ cloud: true }); const old = structuredClone(f.record()); loseMapping(f);
  const status = await f.engine.getStatus(); assert.equal(status.folders[0].id, old.id); assert.equal(status.folders[0].requiresConfirmation, true); await f.engine.reconcile();
  assert.equal(f.engine.session.bindings[1], undefined); assert.equal(f.calls.length, 0); assert.equal(managedRoots(f).length, 1);
});

test('an old folder without shared name or URLs still blocks automatic duplicate creation until a choice', async () => {
  const f = await savedFixture(); const old = structuredClone(f.record()); loseMapping(f); f.groups.get(1).title = 'Renamed after restart'; f.tabs.get(10).url = 'https://completely-changed.test'; f.tabs.get(10).title = 'Changed';
  await f.engine.reconcile(); const status = await f.engine.getStatus(); assert.equal(status.issues.length, 1); assert.equal(status.activeCount, 0); assert.equal(status.folders[0].folderId, old.folderId); assert.equal(f.calls.length, 0);
});

test('an empty old managed root requires an explicit new target instead of silently making a second root', async () => {
  const f = fixture(); await f.api.bookmarks.create({ parentId: '1', title: 'Tab Group Sync' }); f.group(); f.tab(10); f.calls.length = 0;
  await f.engine.reconcile(); const status = await f.engine.getStatus(); assert.equal(status.activeCount, 0); assert.equal(status.issues.length, 1); assert.equal(status.issues[0].forceChoice, true); assert.equal(f.calls.length, 0); assert.equal(managedRoots(f).length, 1);
});

test('automatic first creation in cloud mode waits for an explicit choice while an old tree is absent', async () => {
  const f = await savedFixture({ cloud: true }); const old = structuredClone(f.record()); const hidden = [...f.nodes].filter(([id]) => id !== '0' && id !== '1'); for (const [id] of hidden) f.nodes.delete(id); loseMapping(f); f.engine.cloudEnabled = true;
  await f.engine.getStatus(); await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.engine.status().issues.length, 1); assert.equal(f.engine.status().issues[0].forceChoice, true); assert.equal(f.calls.length, 0);
  f.restartWorker(); f.engine.cloudEnabled = true; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.calls.length, 0);
  for (const [id, node] of hidden) f.nodes.set(id, node); let status = await f.engine.getStatus(); assert.equal(status.folders.length, 1); assert.equal(status.folders[0].id, old.id); assert.equal(status.activeCount, 0);
  await f.engine.resolve(1, old.id); await f.engine.reconcile({ repairBookmarks: false }); status = await f.engine.getStatus(); assert.equal(status.folders.length, 1); assert.equal(status.activeCount, 1); assert.equal(managedRoots(f).length, 1);
});

test('an explicit new choice can initialize cloud mode without waiting for an arbitrary timer', async () => {
  const f = fixture(); f.group(); f.tab(10); await f.engine.setCloudEnabled(true); await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.engine.status().activeCount, 0);
  await f.engine.resolve(1, null); await f.engine.reconcile({ repairBookmarks: false }); assert.ok(f.record().folderId); assert.equal(f.engine.status().issues.length, 0);
});

test('a recovered candidate with no possible open native group can be explicitly restored and confirmed', async () => {
  const f = await savedFixture(); const old = structuredClone(f.record()); f.closeGroup(); loseMapping(f); const status = await f.engine.getStatus(); assert.equal(status.folders[0].requiresConfirmation, true);
  const restored = await f.engine.restore(status.folders[0].id); assert.equal(restored.folderId, old.folderId); assert.equal(restored.title, 'Project'); assert.equal(f.groups.get(restored.groupId).title, 'Project'); assert.equal(f.record(restored.groupId).requiresConfirmation, undefined); assert.equal(managedRoots(f).length, 1);
  await f.engine.reconcile(); assert.equal(f.nodes.get(old.folderId).title.match(/（最后同步：/g).length, 1);
});

test('a recovered candidate cannot be restored again while a possibly corresponding native group is open', async () => {
  const f = await savedFixture(); loseMapping(f); const status = await f.engine.getStatus(); await assert.rejects(f.engine.restore(status.folders[0].id), /可能已对应/); assert.equal(f.groups.size, 1); assert.equal(f.tabs.size, 1);
});

test('duplicate UUID marker folders block first creation even when cloud publication is disabled', async () => {
  const f = fixture(); for (const title of ['One', 'Two']) { const node = await f.api.bookmarks.create({ parentId: '1', title }); await f.api.bookmarks.create({ parentId: node.id, title: MARKER_TITLE, url: markerUrl({ id: 'duplicate-uuid', color: 'orange' }) }); }
  f.group(); f.tab(10); f.calls.length = 0; const status = await f.engine.getStatus(); assert.equal(status.cloud.conflicts.length, 2); assert.equal(status.folders.length, 0);
  await assert.rejects(f.engine.reconcile(), /冲突/); assert.equal(f.calls.length, 0);
});

test('read-only orphan inventory cannot reintroduce an identity the user already cleared', async () => {
  for (const cloud of [false, true]) {
    const f = await savedFixture({ cloud: true }); const old = structuredClone(f.record()); for (const child of f.children(old.folderId)) f.nodes.delete(child.id); f.nodes.delete(old.folderId); await f.engine.clearDeleted([old.id]);
    const late = await f.api.bookmarks.create({ parentId: '1', title: 'Project' }); await f.api.bookmarks.create({ parentId: late.id, title: 'Page one', url: 'https://one.test' }); await f.api.bookmarks.create({ parentId: late.id, title: MARKER_TITLE, url: markerUrl(old) }); f.engine.cloudEnabled = cloud; f.calls.length = 0;
    const status = await f.engine.getStatus(); assert.equal(status.folders.length, 0); assert.equal(status.pausedGroups.length, 1); await f.engine.reconcile({ repairBookmarks: !cloud }); assert.equal(f.calls.length, 0);
  }
});

test('a closed snapshot temporarily absent at reopening requires its original folder instead of a second copy', async () => {
  const f = await savedFixture({ cloud: true }); const old = structuredClone(f.record()); f.closeGroup(); await f.engine.reconcile({ repairBookmarks: false }); const savedNodes = structuredClone([...f.nodes]);
  for (const [id] of [...f.nodes]) if (id !== '0' && id !== '1') f.nodes.delete(id); await f.engine.getStatus(); assert.equal(f.engine.state.records[old.id].status, 'deleted');
  f.group(2, 'Project'); f.tab(20, 2, 'https://one.test', 'Page one', 0); f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false });
  let status = await f.engine.getStatus(); assert.equal(status.activeCount, 0); assert.equal(status.issues[0].forceChoice, true); assert.deepEqual(status.issues[0].missingFolderIds, [old.id]); assert.equal(f.calls.length, 0);
  f.restartWorker(); f.engine.cloudEnabled = true; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.calls.length, 0);
  for (const [id, node] of savedNodes) f.nodes.set(id, node); status = await f.engine.getStatus(); assert.equal(status.activeCount, 0); await f.engine.resolve(2, old.id); await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.record(2).folderId, old.folderId); assert.equal(managedRoots(f).length, 1);
});

test('a missing closed snapshot retains last-local clues even when another valid group remains active', async () => {
  const f = await savedFixture({ cloud: true, second: true }); const old = structuredClone(f.record(1)); const active = structuredClone(f.record(2)); f.closeGroup(1); await f.engine.reconcile({ repairBookmarks: false });
  await f.api.bookmarks.update(old.folderId, { title: 'Cloud cache renamed' }); await f.api.bookmarks.update(old.entries[0].bookmarkId, { url: 'https://remote-cache.test', title: 'Remote cache' }); await f.engine.getStatus();
  for (const child of f.children(old.folderId)) f.nodes.delete(child.id); f.nodes.delete(old.folderId); await f.engine.getStatus();
  f.group(3, 'Native renamed'); f.tab(30, 3, 'https://one.test', 'Page one', 0); f.calls.length = 0;
  await f.engine.reconcile({ repairBookmarks: false }); const status = await f.engine.getStatus(); assert.equal(f.record(2).id, active.id); assert.equal(f.engine.session.bindings[3], undefined); assert.deepEqual(status.issues.find((issue) => issue.groupId === 3).missingFolderIds, [old.id]); assert.equal(f.calls.length, 0);
});

test('only deleted cloud snapshots cannot authorize automatic first creation, while explicit intent still resumes', async () => {
  const f = await savedFixture({ cloud: true }); const old = structuredClone(f.record()); f.closeGroup(); await f.engine.reconcile({ repairBookmarks: false });
  for (const [id] of [...f.nodes]) if (id !== '0' && id !== '1') f.nodes.delete(id); await f.engine.getStatus();
  f.group(2, 'Unrelated'); f.tab(20, 2, 'https://entirely-unrelated.test', 'New', 0); f.calls.length = 0; await f.engine.reconcile({ repairBookmarks: false }); assert.equal(f.engine.status().activeCount, 0); assert.equal(f.engine.status().issues[0].forceChoice, true); assert.equal(f.calls.length, 0);
  await f.engine.resolve(2, null); const intent = f.record(2).id; assert.equal(f.record(2).folderId, null); f.restartWorker(); f.engine.cloudEnabled = true; await f.engine.reconcile({ repairBookmarks: false });
  assert.equal(f.record(2).id, intent); assert.ok(f.record(2).folderId); assert.equal(f.engine.state.records[old.id].status, 'deleted');
});
