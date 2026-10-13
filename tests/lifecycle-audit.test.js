import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { STATE_KEY, SESSION_KEY } from '../extension/sync-engine.js';

function removeTree(f, id) { for (const child of f.children(id)) removeTree(f, child.id); f.nodes.delete(id); }
async function pausedFixture() {
  const f = fixture(); f.group(1, 'Old project'); f.tab(10); await f.engine.reconcile();
  const original = structuredClone(f.record()); removeTree(f, original.folderId); await f.engine.clearDeleted([original.id]);
  const pauseId = (await f.engine.getStatus()).pausedGroups[0].id;
  return { f, original, pauseId };
}

test('a first session checkpoint failure can recover in the same worker without a partial loaded state', async () => {
  const f = fixture(); f.group(); f.tab(10);
  const save = f.api.storage.session.set; let fail = true;
  f.api.storage.session.set = async (value) => { if (fail) { fail = false; throw new Error('Temporary first session checkpoint failure'); } return save(value); };
  await assert.rejects(f.engine.reconcile(), /Temporary first session checkpoint/);
  assert.equal(f.engine.state, undefined); assert.equal(f.engine.session, undefined); assert.equal(f.calls.length, 0);
  await f.engine.reconcile();
  assert.equal(f.record().entries.length, 1); assert.equal(f.local[STATE_KEY].records[f.record().id].folderId, f.record().folderId);
  assert.ok(f.session[SESSION_KEY].paused); assert.ok(f.engine.state.pausedGroups);
});

test('a first local checkpoint failure remains retryable and does not publish a half-loaded session', async () => {
  const f = fixture(); f.group(); f.tab(10);
  const save = f.api.storage.local.set; let fail = true;
  f.api.storage.local.set = async (value) => { if (fail) { fail = false; throw new Error('Temporary first local checkpoint failure'); } return save(value); };
  await assert.rejects(f.engine.reconcile(), /Temporary first local checkpoint/);
  assert.equal(f.engine.state, undefined); assert.equal(f.engine.session, undefined); assert.equal(f.session[SESSION_KEY], undefined);
  await f.engine.reconcile(); assert.equal(f.record().entries.length, 1);
});

test('legacy saved records wait for a native baseline without overwriting explicit baselines or null', async () => {
  const f = fixture(); f.group(); f.group(2, 'Other'); f.group(3, 'Imported'); f.tab(10); f.tab(20, 2); f.tab(30, 3); await f.engine.reconcile();
  const legacy = structuredClone(f.record(1)); const explicit = structuredClone(f.record(2)); const imported = structuredClone(f.record(3));
  delete legacy.localSnapshot; delete legacy.localColor;
  explicit.localSnapshot = { title: 'Earlier local name', entries: [{ url: 'https://earlier-local.test', title: 'Earlier title' }] }; explicit.localColor = 'pink';
  imported.localSnapshot = null; imported.localColor = 'red';
  f.local[STATE_KEY].records[legacy.id] = legacy; f.local[STATE_KEY].records[explicit.id] = explicit; f.local[STATE_KEY].records[imported.id] = imported;
  f.restartWorker(); await f.engine.load();
  assert.equal(f.engine.state.records[legacy.id].localSnapshot, null);
  assert.equal(f.local[STATE_KEY].records[legacy.id].localColor, undefined);
  assert.deepEqual(f.local[STATE_KEY].records[explicit.id].localSnapshot, explicit.localSnapshot); assert.equal(f.local[STATE_KEY].records[explicit.id].localColor, 'pink');
  assert.equal(f.local[STATE_KEY].records[imported.id].localSnapshot, null); assert.equal(f.local[STATE_KEY].records[imported.id].localColor, 'red');
});

test('confirming an independent group keeps the original deletion pause through reopening', async () => {
  const { f, pauseId } = await pausedFixture(); f.closeGroup(1); await f.engine.getStatus();
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile();
  assert.equal((await f.engine.getStatus()).detectedGroups[0].paused, true);
  await f.engine.createIndependent(2); await f.engine.reconcile(); const independent = structuredClone(f.record(2));
  assert.deepEqual(independent.independentPauseIds, [pauseId]); assert.equal((await f.engine.getStatus()).pausedGroups[0].id, pauseId);
  f.group(3, 'Old project'); f.tab(30, 3, 'https://example.test/10'); await f.engine.reconcile();
  const status = await f.engine.getStatus(); assert.equal(status.detectedGroups.find((group) => group.groupId === 3).paused, true);
  assert.equal(status.folders.length, 1); assert.equal(status.folders[0].id, independent.id); assert.equal(f.engine.session.paused[3], pauseId);
});

test('independent confirmation cannot bypass a known paused identity or an already linked group', async () => {
  const { f, pauseId } = await pausedFixture();
  await assert.rejects(f.engine.createIndependent(1), /明确的暂停身份/); assert.equal(f.engine.session.paused[1], pauseId);
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile();
  // With the old paused group still open, no conservative uncertainty exists for this unrelated group.
  await assert.rejects(f.engine.createIndependent(2), /已经关联/); assert.equal((await f.engine.getStatus()).pausedGroups[0].id, pauseId);
});

test('an independent creation interrupted before session binding resumes by its persisted same-session identity', async () => {
  const { f, pauseId } = await pausedFixture(); f.closeGroup(1); await f.engine.getStatus();
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile();
  const bind = f.engine.bind; f.engine.bind = async () => { throw new Error('Worker stopped before binding'); };
  await assert.rejects(f.engine.createIndependent(2), /Worker stopped/); f.engine.bind = bind;
  const independentId = Object.values(f.local[STATE_KEY].records).find((record) => record.independentPauseIds?.includes(pauseId)).id;
  f.tab(20, 2, 'https://new-project.test/changed-before-retry'); f.restartWorker(); await f.engine.reconcile();
  assert.equal(f.record(2).id, independentId); assert.equal((await f.engine.getStatus()).folders.length, 1); assert.equal((await f.engine.getStatus()).pausedGroups[0].id, pauseId);
});

test('retrying an independent confirmation after a saved creation intent reuses one record', async () => {
  const { f, pauseId } = await pausedFixture(); f.closeGroup(1); await f.engine.getStatus();
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile();
  const bind = f.engine.bind; f.engine.bind = async () => { throw new Error('Stopped before binding'); };
  await assert.rejects(f.engine.createIndependent(2), /Stopped before binding/); f.engine.bind = bind;
  const firstId = Object.keys(f.local[STATE_KEY].records)[0];
  await f.engine.createIndependent(2); await f.engine.reconcile();
  assert.equal(f.record(2).id, firstId); assert.equal(Object.keys(f.local[STATE_KEY].records).length, 1); assert.equal((await f.engine.getStatus()).pausedGroups[0].id, pauseId);
});

test('an independent group survives browser restart while an unclaimed old pause remains protected', async () => {
  const { f, pauseId } = await pausedFixture(); f.closeGroup(1); await f.engine.getStatus();
  f.group(2, 'New project'); f.tab(20, 2, 'https://new-project.test'); await f.engine.reconcile();
  await f.engine.createIndependent(2); await f.engine.reconcile(); const independent = structuredClone(f.record(2));
  // A browser can close before the metadata observer sees the old group disappear.
  f.engine.state.pausedGroups[pauseId].wasOpen = true; await f.engine.saveState();
  f.groups.clear(); f.tabs.clear(); f.restartBrowser(); f.group(50, 'New project'); f.tab(500, 50, 'https://new-project.test');
  await f.engine.reconcile(); const status = await f.engine.getStatus();
  assert.equal(f.record(50).id, independent.id); assert.equal(f.record(50).folderId, independent.folderId); assert.equal(status.detectedGroups[0].paused, false); assert.equal(status.pausedGroups[0].id, pauseId);
});
