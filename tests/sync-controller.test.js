import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-chrome.js';
import { SyncController, SETTINGS_KEY, ALARM } from '../extension/sync-controller.js';

function setup() {
  const f = fixture();
  const alarms = new Map();
  const timers = new Map();
  let nextTimer = 0;
  f.api.alarms = {
    get: async (name) => alarms.get(name),
    create: async (name, info) => { alarms.set(name, { name, ...info }); },
    clear: async (name) => alarms.delete(name)
  };
  f.api.action = { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} };
  const options = { setTimer: (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; }, clearTimer: (id) => timers.delete(id) };
  let controller = new SyncController(f.api, f.engine, options);
  return { f, alarms, timers, get controller() { return controller; }, restart: () => { f.restartWorker(); controller = new SyncController(f.api, f.engine, options); }, fire: async (delay) => {
    const pair = [...timers].find(([, timer]) => timer.delay === delay);
    assert.ok(pair, `Expected ${delay}ms timer`);
    timers.delete(pair[0]); f.advance(delay); pair[1].callback(); await controller.queue;
  } };
}

test('automatic sync defaults off, clears old alarm, detects all windows without writing bookmarks', async () => {
  const h = setup(); h.f.group(); h.f.group(2, '', 2); h.f.tab(10); h.f.tab(20, 2);
  h.alarms.set(ALARM, { periodInMinutes: 1 });
  await h.controller.initialize(); h.controller.schedule();
  const status = await h.controller.getStatus();
  assert.deepEqual(status.settings, { autoSync: false, scanSeconds: 60, cloudSync: false });
  assert.equal(h.alarms.has(ALARM), false); assert.equal(h.timers.size, 0);
  assert.deepEqual(status.detectedGroups.map((group) => group.title), ['Research', '未命名标签组']);
  assert.equal(status.detectedGroups[1].windowNumber, 2); assert.equal(status.activeCount, 0);
  assert.equal(h.f.calls.length, 0); assert.equal(h.f.nodes.size, 2);
});

test('disabled automatic alarm and queued tasks cannot write bookmarks', async () => {
  const h = setup(); h.f.group(); h.f.tab(10); await h.controller.initialize();
  await h.controller.sync({ automatic: true });
  assert.equal(h.f.calls.length, 0); assert.equal(h.f.nodes.size, 2);
});

test('manual sync works while off and completes deferred tab deletion without enabling automatic sync', async () => {
  const h = setup(); h.f.group(); h.f.tab(10); h.f.tab(11); await h.controller.initialize();
  await h.controller.sync(); const folderId = h.f.record().folderId;
  h.f.tabs.delete(10); h.controller.schedule(); await h.controller.sync();
  assert.equal(h.f.children(folderId).length, 2); await h.fire(1500);
  assert.equal(h.f.children(folderId).length, 1);
  assert.equal((await h.controller.getStatus()).settings.autoSync, false);
  h.f.tab(12); h.controller.schedule(); await h.controller.getStatus();
  assert.equal(h.timers.size, 0); assert.equal(h.f.children(folderId).length, 1);
});

test('enabling automatic sync schedules event sync, sets default alarm, persists numeric period and rebuilds alarm', async () => {
  const h = setup(); h.f.group(); h.f.tab(10); await h.controller.initialize();
  await h.controller.saveSettings({ autoSync: true });
  assert.equal(h.alarms.get(ALARM).periodInMinutes, 1); await h.fire(800);
  assert.equal(h.f.record().entries.length, 1);
  await h.controller.saveSettings({ scanSeconds: 45, cloudSync: false });
  assert.deepEqual(h.f.local[SETTINGS_KEY], { autoSync: true, scanSeconds: 45, cloudSync: false });
  assert.equal(h.alarms.get(ALARM).periodInMinutes, .75);
});

test('disabling cancels pending auto tasks and clears the periodic alarm while preserving existing folders', async () => {
  const h = setup(); h.f.group(); h.f.tab(10); await h.controller.saveSettings({ autoSync: true }); await h.fire(800);
  const folderId = h.f.record().folderId; h.f.calls.length = 0;
  h.f.tab(11); h.controller.schedule(); await h.controller.saveSettings({ autoSync: false });
  assert.equal(h.timers.size, 0); assert.equal(h.alarms.size, 0);
  await h.controller.sync({ automatic: true });
  assert.equal(h.f.calls.length, 0); assert.equal(h.f.children(folderId).length, 1);
});

test('configured settings and alarm survive worker restart', async () => {
  const h = setup(); await h.controller.saveSettings({ autoSync: true, scanSeconds: 90, cloudSync: false });
  h.timers.clear(); h.alarms.clear(); h.restart(); await h.controller.initialize();
  assert.deepEqual((await h.controller.getStatus()).settings, { autoSync: true, scanSeconds: 90, cloudSync: false });
  assert.equal(h.alarms.get(ALARM).periodInMinutes, 1.5);
});

test('invalid scan periods and non-boolean switches leave the saved configuration unchanged', async () => {
  const h = setup(); await h.controller.saveSettings({ scanSeconds: 60, cloudSync: false });
  for (const scanSeconds of [0, 29, 30.5, NaN, Infinity, '60', null]) await assert.rejects(h.controller.saveSettings({ scanSeconds }), /扫描周期/);
  await assert.rejects(h.controller.saveSettings({ autoSync: 'yes' }), /开关/);
  assert.deepEqual(h.f.local[SETTINGS_KEY], { autoSync: false, scanSeconds: 60, cloudSync: false });
});

test('tab group detection failures are shown as unavailable, never as zero groups', async () => {
  const h = setup(); h.f.api.tabGroups.query = async () => { throw new Error('Detection failed'); };
  const status = await h.controller.getStatus();
  assert.equal(status.detectedGroups, null); assert.equal(status.detectionError, 'Detection failed'); assert.equal(h.f.calls.length, 0);
});

test('read-only detection preserves duplicates, collapsed groups and existing synced snapshots', async () => {
  const h = setup(); h.f.group(); h.f.group(2, 'Research', 2); h.f.groups.get(2).collapsed = true; h.f.tab(10); h.f.tab(20, 2);
  await h.controller.sync(); const before = structuredClone(h.f.children(h.f.record(1).folderId));
  h.f.tabs.get(10).title = 'Pending title'; h.f.calls.length = 0;
  const status = await h.controller.getStatus();
  assert.equal(status.detectedGroups.length, 2); assert.deepEqual(status.detectedGroups.map((group) => group.title), ['Research', 'Research']);
  assert.deepEqual(h.f.children(h.f.record(1).folderId), before); assert.equal(h.f.calls.length, 0);
});
