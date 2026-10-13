import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { isMarker, markerUrl } from '../extension/cloud-links.js';

async function saved() {
  const f = fixture(); f.group(); f.tab(10); await f.engine.reconcile(); await f.engine.setCloudEnabled(true);
  return { f, original: structuredClone(f.record()) };
}

test('a cold worker uses the persisted same-session binding to retain the final removed-group color', async () => {
  const { f, original } = await saved(); f.groups.get(1).color = 'green'; const closing = structuredClone(f.groups.get(1));
  f.restartWorker(); f.engine.cloudEnabled = true; f.closeGroup(); f.calls.length = 0;
  await f.engine.captureGroup(closing, { removed: true });
  assert.equal(f.engine.state.records[original.id].color, 'green'); assert.equal(f.engine.state.records[original.id].localColor, 'green');
  assert.equal(f.children(original.folderId).find(isMarker).url, markerUrl({ id: original.id, color: 'green' }));
  assert.equal(f.children(original.folderId).filter((node) => !isMarker(node)).length, 1);
});

test('a cold removed-group event cannot publish a stale color after its native ID has been reused', async () => {
  const { f, original } = await saved(); f.groups.get(1).color = 'green'; const closing = structuredClone(f.groups.get(1));
  const before = f.children(original.folderId).find(isMarker).url;
  f.restartWorker(); f.engine.cloudEnabled = true; f.closeGroup(); f.group(1, 'Independent'); f.tab(100, 1, 'https://independent.test'); f.calls.length = 0;
  await f.engine.captureGroup(closing, { removed: true });
  assert.equal(f.engine.state.records[original.id].color, 'blue'); assert.equal(f.children(original.folderId).find(isMarker).url, before); assert.equal(f.calls.length, 0);
});

test('a removed-group event with a cleared or unknown binding cannot infer a previous folder identity', async () => {
  const { f, original } = await saved(); f.groups.get(1).color = 'green'; const closing = structuredClone(f.groups.get(1));
  const before = f.children(original.folderId).find(isMarker).url;
  f.restartWorker(); f.engine.cloudEnabled = true; f.closeGroup(); await f.engine.getStatus(); f.calls.length = 0;
  await f.engine.captureGroup(closing, { removed: true }); await f.engine.captureGroup({ ...closing, id: 999 }, { removed: true });
  assert.equal(f.engine.state.records[original.id].color, 'blue'); assert.equal(f.children(original.folderId).find(isMarker).url, before); assert.equal(f.calls.length, 0);
});
