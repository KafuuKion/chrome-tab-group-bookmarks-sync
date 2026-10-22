import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isMarker, markerUrl, parseMarker, MARKER_TITLE } from '../extension/cloud-links.js';
import { formatFolderTitle, localDate } from '../extension/folder-titles.js';

const require = createRequire(import.meta.url);
const modulePath = process.env.PLAYWRIGHT_MODULE || 'playwright';
let chromium;
try { ({ chromium } = require(modulePath)); }
catch { throw new Error('请设置PLAYWRIGHT_MODULE为已有Playwright模块路径。无需为扩展安装任何依赖。'); }
const extension = fileURLToPath(new URL('../extension/', import.meta.url));
const data = fileURLToPath(new URL('../data/', import.meta.url));
mkdirSync(data, { recursive: true });
// A unique profile per run prevents an old test result from contaminating a rerun.
const profile = resolve(data, 'browser-profile', String(Date.now()));
const executable = process.env.CHROMIUM_EXECUTABLE || chromium.executablePath();
assert.ok(existsSync(executable), '请设置CHROMIUM_EXECUTABLE为Chrome for Testing/Chromium可执行文件路径。');
const evidence = { startedAt: new Date().toISOString(), executable, profile, checks: [], runtimeErrors: [], extensionSha256: {} };
for (const file of readdirSync(extension)) evidence.extensionSha256[file] = createHash('sha256').update(readFileSync(resolve(extension, file))).digest('hex');
const server = createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  const path = new URL(req.url, 'http://localhost').pathname;
  res.end(`<!doctype html><title>Test ${path}</title><h1>Local test ${path}</h1>`);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
let context;
let popup;
const options = { executablePath: executable, channel: 'chromium', headless: process.env.HEADED !== '1', ignoreDefaultArgs: ['--disable-extensions'], args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--no-first-run', '--no-default-browser-check', '--disable-background-networking'] };
async function launch(extra = []) {
  context = await chromium.launchPersistentContext(profile, { ...options, args: [...options.args, ...extra] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 20_000 });
  const extensionId = new URL(worker.url()).host;
  const management = await context.newPage();
  await management.goto('chrome://extensions');
  await management.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  await management.close();
  popup = await context.newPage();
  popup.on('pageerror', (error) => evidence.runtimeErrors.push(String(error)));
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  return worker;
}
async function show(view) { await popup.locator(`button[data-view="${view}"]`).click(); await popup.locator(`[data-panel="${view}"]`).waitFor({ state: 'visible' }); }
async function confirmAction() { await popup.locator('#action-dialog').waitFor({ state: 'visible' }); await popup.locator('#confirm-action').click(); await popup.locator('#action-dialog').waitFor({ state: 'hidden' }); }
async function status() { return popup.evaluate(async () => { const reply = await chrome.runtime.sendMessage({ type: 'status' }); if (!reply.ok) throw new Error(reply.error); return reply.status; }); }
async function waitFor(check, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`等待超时：${label}；状态=${JSON.stringify(await status())}`);
}
async function snapshot() { return popup.evaluate(async () => ({ local: await chrome.storage.local.get('tabGroupBookmarkSync'), session: await chrome.storage.session.get('tabGroupBookmarkSession'), groups: await chrome.tabGroups.query({}), tabs: await chrome.tabs.query({}), bookmarks: await chrome.bookmarks.getTree() })); }
async function entries(folderId) { return popup.evaluate((id) => chrome.bookmarks.getChildren(id), folderId); }
async function record(groupId) { return popup.evaluate(async (id) => { const local = (await chrome.storage.local.get('tabGroupBookmarkSync')).tabGroupBookmarkSync; const session = (await chrome.storage.session.get('tabGroupBookmarkSession')).tabGroupBookmarkSession; return local?.records[session?.bindings[id]]; }, groupId); }
async function makeGroup(paths, title = 'Research') {
  return popup.evaluate(async ({ urls, title }) => {
    const tabs = [];
    for (const url of urls) tabs.push(await chrome.tabs.create({ url, active: true }));
    const groupId = await chrome.tabs.group({ tabIds: tabs.map((tab) => tab.id) });
    await chrome.tabGroups.update(groupId, { title });
    return { groupId, tabIds: tabs.map((tab) => tab.id) };
  }, { urls: paths.map((path) => `${base}${path}`), title });
}
async function reloadExtension({ clearMapping = false } = {}) {
  const url = popup.url();
  await popup.evaluate(async (clearMapping) => {
    if (clearMapping) {
      await chrome.storage.local.remove('tabGroupBookmarkSync');
      await chrome.storage.session.remove('tabGroupBookmarkSession');
    }
    chrome.runtime.reload();
  }, clearMapping).catch((error) => {
    if (!/Execution context was destroyed|Target page|Extension context invalidated/.test(String(error))) throw error;
  });
  // Chrome closes extension views on reload; opening a new view wakes its lazy worker.
  if (!popup.isClosed()) await popup.close();
  popup = await context.newPage();
  popup.on('pageerror', (error) => evidence.runtimeErrors.push(String(error)));
  const deadline = Date.now() + 10_000;
  while (true) {
    try { await popup.goto(url); break; }
    catch (error) {
      if (!String(error).includes('ERR_BLOCKED_BY_CLIENT') || Date.now() >= deadline) throw error;
      await new Promise((done) => setTimeout(done, 200));
    }
  }
  await status();
}
function pass(name, detail) { evidence.checks.push({ name, result: 'passed', detail }); console.log(`PASS ${name}`); }

try {
  await launch();
  evidence.browserVersion = context.browser()?.version() || await popup.evaluate(() => navigator.userAgent);
  const first = await makeGroup(['/same', '/same']);
  const second = await makeGroup(['/other']);
  const outside = await popup.evaluate(async (url) => {
    const window = await chrome.windows.create({ url, focused: false });
    const tabs = await chrome.tabs.query({ windowId: window.id });
    const groupId = await chrome.tabs.group({ createProperties: { windowId: window.id }, tabIds: tabs.map((tab) => tab.id) });
    await chrome.tabGroups.update(groupId, { title: 'Other window', collapsed: true });
    return { windowId: window.id, groupId };
  }, `${base}/outside-window`);
  await waitFor(async () => (await status()).detectedGroups.length === 3, '检测所有普通窗口的3个group');
  await popup.waitForFunction(() => document.querySelectorAll('#group-list li').length === 3);
  assert.equal(await popup.locator('#auto-sync').isChecked(), false);
  assert.equal(await popup.locator('#cloud-sync').isChecked(), false);
  assert.equal(await popup.locator('#scan-seconds').inputValue(), '60');
  assert.deepEqual(await popup.locator('#group-list strong').allTextContents(), ['Research', 'Research', 'Other window']);
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal((await status()).rootId, null);
  assert.equal(await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile')), undefined);
  evidence.defaultOff = await snapshot();
  await show('settings');
  assert.equal(await popup.locator('#extension-version').textContent(), `版本${await popup.evaluate(() => chrome.runtime.getManifest().version)}`);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-settings-off.png') });
  await show('current');
  pass('默认关闭且60秒输入框，跨窗口含折叠组的检测列表不写书签');
  await popup.evaluate((id) => chrome.windows.remove(id), outside.windowId);
  await popup.waitForFunction(() => document.querySelectorAll('#group-list li').length === 2);
  await popup.locator('#sync').click();
  await popup.waitForFunction(() => !document.getElementById('sync').disabled);
  assert.equal(await popup.locator('#error').isVisible(), false, await popup.locator('#error').textContent());
  const folder1 = await waitFor(async () => (await record(first.groupId))?.entries.length === 2 && (await record(first.groupId)).folderId, '两个重复URL同步');
  const folder2 = await waitFor(async () => (await record(second.groupId))?.folderId, '同名组同步');
  assert.notEqual(folder1, folder2);
  assert.equal((await entries(folder1)).length, 2);
  pass('读取原生组、同名组独立目录、同URL多条保留', { folder1, folder2 });
  const datedRecord = await record(first.groupId);
  const datedNode = await popup.evaluate(async (id) => (await chrome.bookmarks.get(id))[0], folder1);
  const datedNative = await popup.evaluate((id) => chrome.tabGroups.get(id), first.groupId);
  assert.equal(datedRecord.lastSyncedDate, localDate(datedRecord.updatedAt));
  assert.equal(datedNode.title, formatFolderTitle('Research', datedRecord.lastSyncedDate));
  assert.equal(datedNative.title, 'Research');
  assert.equal((await popup.evaluate((id) => chrome.tabGroups.get(id), second.groupId)).title, 'Research');
  pass('实际书签目录含最后同步日期，两个同名原生group继续保留原名称', { folderId: folder1, folderTitle: datedNode.title, nativeTitle: datedNative.title, localDate: datedRecord.lastSyncedDate });

  const pausedTab = await popup.evaluate(async ({ groupId, url }) => { const tab = await chrome.tabs.create({ url, active: false }); await chrome.tabs.group({ groupId, tabIds: [tab.id] }); return tab.id; }, { groupId: first.groupId, url: `${base}/manual-only` });
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal((await entries(folder1)).length, 2);
  await popup.locator('#sync').click();
  await waitFor(async () => (await entries(folder1)).length === 3, '关闭自动同步后手动新增');
  await popup.evaluate((id) => chrome.tabs.remove(id), pausedTab);
  await popup.locator('#sync').click();
  await waitFor(async () => (await entries(folder1)).length === 2, '手动删除稳定等待仍完成');
  assert.equal((await status()).settings.autoSync, false);
  pass('关闭时手动同步可新增及完成延迟删除，保持开关关闭');
  await show('settings');
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '自动同步开关保存');
  assert.equal((await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile'))).periodInMinutes, 1);

  const newTab = await popup.evaluate(async ({ groupId, url }) => { const tab = await chrome.tabs.create({ url, active: false }); await chrome.tabs.group({ groupId, tabIds: [tab.id] }); return tab.id; }, { groupId: first.groupId, url: `${base}/added` });
  await waitFor(async () => (await entries(folder1)).length === 3, '新增tab');
  pass('tabs事件自动新增书签');
  await show('settings');
  await popup.locator('#scan-seconds').fill('45');
  await popup.locator('#scan-seconds').press('Tab');
  await waitFor(async () => (await status()).settings.scanSeconds === 45, '45秒周期保存');
  assert.equal((await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile'))).periodInMinutes, .75);
  await show('settings');
  await popup.locator('#auto-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync, '关闭自动同步');
  assert.equal(await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile')), undefined);
  const beforePaused = await entries(folder1);
  await popup.evaluate(async ({ groupId, tabId, url }) => { await chrome.tabGroups.update(groupId, { title: 'Paused group' }); await chrome.tabs.update(tabId, { url }); }, { groupId: first.groupId, tabId: newTab, url: `${base}/paused-navigation` });
  await new Promise((done) => setTimeout(done, 1800));
  assert.deepEqual(await entries(folder1), beforePaused);
  await popup.waitForFunction(() => [...document.querySelectorAll('#group-list strong')].some((item) => item.textContent === 'Paused group'));
  await popup.locator('#sync').click();
  await waitFor(async () => (await entries(folder1)).some((item) => item.url === `${base}/paused-navigation`), '暂停后手动同步导航');
  assert.equal((await status()).settings.autoSync, false);
  await show('settings');
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '重新开启');
  pass('修改周期重建alarm，关闭后导航不写书签但名称列表继续刷新');

  await show('settings');
  await popup.locator('#scan-seconds').fill('30');
  await popup.locator('#scan-seconds').press('Tab');
  await waitFor(async () => (await status()).settings.scanSeconds === 30, '30秒周期保存');
  const periodic = await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile'));
  assert.equal(periodic.periodInMinutes, .5);
  await waitFor(async () => (await status()).lastSync >= periodic.scheduledTime, '真实周期alarm触发扫描', 45_000);
  pass('数值输入保存的30秒周期真实触发扫描', { configuredSeconds: 30, scheduledTime: periodic.scheduledTime, actualSyncTime: (await status()).lastSync });
  const beforeNavigation = (await record(first.groupId)).entries.find((entry) => entry.tabId === newTab).bookmarkId;
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: newTab, url: `${base}/navigated` });
  await waitFor(async () => (await entries(folder1)).some((entry) => entry.url === `${base}/navigated` && entry.title === 'Test /navigated'), 'URL和title变化');
  assert.equal((await record(first.groupId)).entries.find((entry) => entry.tabId === newTab).bookmarkId, beforeNavigation);
  const tabPage = context.pages().find((page) => page.url() === `${base}/navigated`);
  assert.ok(tabPage);
  await tabPage.evaluate(() => { document.title = 'Changed without navigation'; });
  await waitFor(async () => (await entries(folder1)).some((entry) => entry.title === 'Changed without navigation'), '单独title变化');
  pass('URL及单独title变化自动更新原书签');

  await popup.evaluate((id) => chrome.tabGroups.update(id, { title: 'Renamed', color: 'red', collapsed: true }), first.groupId);
  await waitFor(async () => { const saved = await record(first.groupId); return (await popup.evaluate((id) => chrome.bookmarks.get(id), folder1))[0].title === formatFolderTitle('Renamed', saved.lastSyncedDate || localDate(saved.updatedAt)); }, 'group改名');
  assert.equal((await popup.evaluate((id) => chrome.tabGroups.get(id), first.groupId)).title, 'Renamed');
  assert.equal((await entries(folder1)).length, 3);
  pass('group改名同步，颜色和折叠忽略');

  await popup.evaluate((id) => chrome.tabs.ungroup(id), newTab);
  await waitFor(async () => (await entries(folder1)).length === 2, 'tab移出group后删除');
  await popup.evaluate((id) => chrome.tabs.remove(id), first.tabIds[0]);
  await waitFor(async () => (await entries(folder1)).length === 1, '关闭tab后删除');
  pass('tab移出和关闭后自动删除');

  const lastSnapshot = await entries(folder1);
  await popup.evaluate((id) => chrome.tabs.remove(id), first.tabIds[1]);
  await waitFor(async () => (await status()).snapshotCount >= 1, '最后一个tab关闭保留');
  assert.deepEqual(await entries(folder1), lastSnapshot);
  const secondSnapshot = await entries(folder2);
  await popup.evaluate((id) => chrome.tabs.ungroup(id), second.tabIds);
  await waitFor(async () => (await status()).snapshotCount >= 2, '整个group ungroup保留');
  assert.deepEqual(await entries(folder2), secondSnapshot);
  const third = await makeGroup(['/bulk-a', '/bulk-b', '/bulk-c'], 'Bulk close');
  const folder3 = await waitFor(async () => (await record(third.groupId))?.entries.length === 3 && (await record(third.groupId)).folderId, 'bulk组同步');
  const thirdSnapshot = await entries(folder3);
  await popup.evaluate((ids) => chrome.tabs.remove(ids), third.tabIds);
  await waitFor(async () => (await status()).snapshotCount >= 3, '整组同时关闭');
  assert.deepEqual(await entries(folder3), thirdSnapshot);
  pass('最后tab关闭、整组关闭及ungroup均保留快照');

  const offlineGroup = await makeGroup(['/restore-a', '/restore-a', '/restore-b'], 'Restore from bookmarks');
  await popup.evaluate((id) => chrome.tabGroups.update(id, { color: 'purple' }), offlineGroup.groupId);
  const offlineRecord = await waitFor(async () => (await record(offlineGroup.groupId))?.entries.length === 3 && (await record(offlineGroup.groupId)), '恢复测试组同步');
  await waitFor(async () => (await record(offlineGroup.groupId))?.color === 'purple', '保存原group颜色');
  await show('settings');
  await popup.locator('#auto-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync, '恢复前关闭自动同步');
  await popup.evaluate((ids) => chrome.tabs.ungroup(ids), offlineGroup.tabIds);
  await waitFor(async () => (await status()).folders.find((folder) => folder.id === offlineRecord.id)?.active === false, '暂停时识别已解除的组');
  await popup.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url, title: 'Offline bookmark edit' }), { id: offlineRecord.entries[2].bookmarkId, url: `${base}/offline-edit` });
  const offlineBookmarks = await entries(offlineRecord.folderId);
  await popup.waitForFunction((id) => [...document.getElementById('restore-folder').options].some((option) => option.value === id), offlineRecord.id);
  await show('saved');
  await popup.locator('#restore-folder').selectOption(offlineRecord.id);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-restore.png') });
  await popup.locator('#restore').click();
  await popup.locator('#action-dialog').waitFor({ state: 'visible' });
  await popup.locator('#cancel-action').click();
  assert.equal((await status()).folders.find((folder) => folder.id === offlineRecord.id).active, false);
  assert.deepEqual(await entries(offlineRecord.folderId), offlineBookmarks);
  await popup.locator('#restore').click();
  await confirmAction();
  await waitFor(async () => (await status()).folders.find((folder) => folder.id === offlineRecord.id)?.active, '从书签创建group并关联原folder');
  const restoredFromBookmarks = await popup.evaluate(async (recordId) => { const session = (await chrome.storage.session.get('tabGroupBookmarkSession')).tabGroupBookmarkSession; return Number(Object.entries(session.bindings).find(([, id]) => id === recordId)[0]); }, offlineRecord.id);
  assert.equal((await popup.evaluate((id) => chrome.tabGroups.get(id), restoredFromBookmarks)).color, 'purple');
  const restoredTabs = await waitFor(async () => {
    const tabs = await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), restoredFromBookmarks);
    return JSON.stringify(tabs.sort((a, b) => a.index - b.index).map((tab) => tab.url)) === JSON.stringify(offlineBookmarks.map((bookmark) => bookmark.url)) && tabs;
  }, '恢复出的tabs提交全部书签URL');
  assert.deepEqual(restoredTabs.sort((a, b) => a.index - b.index).map((tab) => tab.url), offlineBookmarks.map((bookmark) => bookmark.url));
  assert.deepEqual(await entries(offlineRecord.folderId), offlineBookmarks);
  assert.equal((await status()).settings.autoSync, false);
  pass('暂停时从当前书签恢复重复URL、顺序、原颜色及原folder关联，不修改bookmarks');
  await show('settings');
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '恢复后开启自动同步');
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: restoredTabs[0].id, url: `${base}/restored-navigation` });
  await waitFor(async () => (await entries(offlineRecord.folderId)).some((bookmark) => bookmark.url === `${base}/restored-navigation`), '恢复后的tab变动更新原folder');
  assert.equal((await record(restoredFromBookmarks)).folderId, offlineRecord.folderId);
  assert.equal((await record(restoredFromBookmarks)).entries[0].bookmarkId, offlineBookmarks[0].id);
  await popup.evaluate((ids) => chrome.tabs.remove(ids), restoredTabs.map((tab) => tab.id));
  await waitFor(async () => !(await status()).folders.find((folder) => folder.id === offlineRecord.id)?.active, '关闭恢复出的group');
  pass('恢复后开启自动同步继续更新原folder及原bookmark ID');

  const restartGroup = await makeGroup(['/restart-a', '/restart-a', '/restart-b'], 'Restart');
  const restartFolder = await waitFor(async () => (await record(restartGroup.groupId))?.entries.length === 3 && (await record(restartGroup.groupId)).folderId, '重启前组同步');
  const restartIds = (await entries(restartFolder)).map((entry) => entry.id);
  const identical1 = await makeGroup(['/ambiguous'], 'Identical');
  const identical2 = await makeGroup(['/ambiguous'], 'Identical');
  const identicalRecord = await waitFor(async () => (await record(identical1.groupId))?.folderId && (await record(identical1.groupId)), '相同内容组1同步');
  await waitFor(async () => (await record(identical2.groupId))?.folderId, '相同内容组2同步');
  evidence.beforeRestart = await snapshot();
  await popup.close();
  await context.close(); context = null;
  await launch(['--restore-last-session']);
  assert.deepEqual((await status()).settings, { autoSync: true, scanSeconds: 30, cloudSync: false });
  await popup.waitForFunction(() => document.getElementById('auto-sync').checked && document.getElementById('scan-seconds').value === '30');
  pass('自动同步开关和周期在真实浏览器重启后保持');
  let restored = await popup.evaluate(() => chrome.tabGroups.query({}));
  const nativeRestore = restored.some((group) => group.title === 'Restart');
  if (!nativeRestore) { await makeGroup(['/restart-a', '/restart-a', '/restart-b'], 'Restart'); restored = await popup.evaluate(() => chrome.tabGroups.query({})); }
  const newGroup = restored.find((group) => group.title === 'Restart');
  await waitFor(async () => (await record(newGroup.id))?.folderId === restartFolder, 'Chrome进程重启后恢复folder关联');
  assert.deepEqual((await entries(restartFolder)).map((entry) => entry.id), restartIds);
  pass('浏览器进程重启后恢复持久映射和重复书签ID', { nativeSessionRestored: nativeRestore, previousGroupId: restartGroup.groupId, restoredGroupId: newGroup.id });

  if (nativeRestore) {
    await waitFor(async () => (await status()).issues.length === 2, '相同内容组暂停自动恢复');
    await popup.locator('#sync').click();
    await popup.waitForFunction(() => !document.getElementById('sync').disabled);
    assert.equal(await popup.locator('.issue').count(), 2);
    assert.equal(await popup.locator('.issue button').first().isDisabled(), true);
    assert.equal(await popup.locator('.issue select').first().inputValue(), '__choose__');
    await show('attention');
    await popup.locator('body').screenshot({ path: resolve(data, 'popup-recovery.png') });
    await popup.locator('.issue select').first().selectOption(identicalRecord.id);
    await popup.locator('.issue button').first().click();
    await confirmAction();
    await waitFor(async () => (await status()).issues.length === 0 && (await status()).activeCount === 3, '确认旧目录后恢复全部关联');
    pass('真实重启恢复冲突提示及选择旧folder后同步');
  }

  const cdp = await context.newCDPSession(popup);
  const targets = await cdp.send('Target.getTargets');
  const target = targets.targetInfos.find((item) => item.type === 'service_worker' && item.url.endsWith('/background.js'));
  assert.ok(target, '应有真实扩展worker target');
  await cdp.send('Target.closeTarget', { targetId: target.targetId });
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), newGroup.id))[0].id, url: `${base}/after-worker-stop` });
  await waitFor(async () => (await entries(restartFolder)).some((item) => item.url === `${base}/after-worker-stop`), 'worker停止后由tabs事件唤醒并同步');
  assert.equal((await record(newGroup.id)).folderId, restartFolder);
  await cdp.detach();
  pass('真实worker停止后事件唤醒，session映射继续有效');

  const single = await makeGroup(['/single-folder-a', '/single-folder-a', '/single-folder-b'], 'Single folder');
  const singleRecord = await waitFor(async () => (await record(single.groupId))?.entries.length === 3 && (await record(single.groupId)), '单folder测试组同步');
  const originalBookmarkIds = (await entries(singleRecord.folderId)).map((entry) => entry.id);
  const folderCount = (await entries((await status()).rootId)).filter((node) => !node.url).length;
  for (let i = 0; i < 2; i += 1) {
    await popup.locator('#sync').click();
    await popup.waitForFunction(() => !document.getElementById('sync').disabled);
    const previousEpoch = (await snapshot()).session.tabGroupBookmarkSession.epoch;
    await reloadExtension();
    await waitFor(async () => (await record(single.groupId))?.folderId === singleRecord.folderId, '真实扩展重新加载恢复原folder');
    assert.notEqual((await snapshot()).session.tabGroupBookmarkSession.epoch, previousEpoch);
    assert.equal((await record(single.groupId)).id, singleRecord.id);
    assert.deepEqual((await entries(singleRecord.folderId)).map((entry) => entry.id), originalBookmarkIds);
    assert.equal((await entries((await status()).rootId)).filter((node) => !node.url).length, folderCount);
  }
  pass('重复同步及两次真实扩展reload保留唯一UUID、folder和重复URL的原bookmark ID');

  let reopened = single;
  for (let i = 0; i < 2; i += 1) {
    await popup.evaluate((ids) => chrome.tabs.remove(ids), reopened.tabIds);
    await waitFor(async () => (await snapshot()).local.tabGroupBookmarkSync.records[singleRecord.id].status === 'snapshot', '明确关闭后保留原folder');
    reopened = await makeGroup(['/single-folder-a', '/single-folder-a', '/single-folder-b'], 'Single folder');
    await waitFor(async () => (await record(reopened.groupId))?.entries.every((entry) => reopened.tabIds.includes(entry.tabId)), '关闭后新group ID重新关联并同步');
    assert.equal((await record(reopened.groupId)).folderId, singleRecord.folderId);
    assert.equal((await record(reopened.groupId)).id, singleRecord.id);
    assert.deepEqual((await entries(singleRecord.folderId)).map((entry) => entry.id), originalBookmarkIds);
    assert.equal((await entries((await status()).rootId)).filter((node) => !node.url).length, folderCount);
  }
  pass('明确关闭后以新Chrome group/tab ID重建两次，复用原folder及重复bookmark ID');

  await popup.evaluate((ids) => chrome.tabs.ungroup(ids), reopened.tabIds);
  await waitFor(async () => (await snapshot()).local.tabGroupBookmarkSync.records[singleRecord.id].status === 'snapshot', '解除后独立一次扫描存档');
  const regroupedId = await popup.evaluate(async (ids) => { const id = await chrome.tabs.group({ tabIds: ids }); await chrome.tabGroups.update(id, { title: 'Single folder regrouped' }); return id; }, reopened.tabIds);
  await waitFor(async () => (await record(regroupedId))?.folderId === singleRecord.folderId, '同一批tab重新分组复用folder');
  assert.equal((await entries((await status()).rootId)).filter((node) => !node.url).length, folderCount);
  pass('解除后经过扫描，再对原tabs分组和改名，仍更新同一个folder');

  const beforePausedRename = await entries(singleRecord.folderId);
  await show('settings');
  await popup.locator('#auto-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync, '改名与全部导航前暂停');
  await popup.evaluate(async ({ id, tabIds, base }) => {
    await chrome.tabGroups.update(id, { title: 'All content changed while paused' });
    for (let i = 0; i < tabIds.length; i += 1) await chrome.tabs.update(tabIds[i], { url: `${base}/all-new-${i}` });
  }, { id: regroupedId, tabIds: reopened.tabIds, base });
  await waitFor(async () => (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), regroupedId)).every((tab) => tab.url?.includes('/all-new-')), '全部导航提交后reload');
  await reloadExtension();
  await popup.locator('#sync').click();
  await popup.waitForFunction(() => !document.getElementById('sync').disabled);
  await waitFor(async () => (await status()).issues.some((issue) => issue.groupId === regroupedId), 'reload全部线索改变后先提示关联');
  assert.deepEqual(await entries(singleRecord.folderId), beforePausedRename);
  assert.equal((await entries((await status()).rootId)).filter((node) => !node.url).length, folderCount);
  const changedIssue = popup.locator('.issue').filter({ hasText: 'All content changed while paused' });
  await show('attention');
  assert.equal(await changedIssue.locator('button').isDisabled(), true);
  await show('attention');
  assert.equal(await changedIssue.locator('select').inputValue(), '__choose__');
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-single-folder.png') });
  await show('attention');
  await changedIssue.locator('select').selectOption(singleRecord.id);
  await show('attention');
  await changedIssue.locator('button').click();
  await confirmAction();
  await waitFor(async () => (await record(regroupedId))?.entries.every((entry) => entry.url.includes('/all-new-')), '明确选择旧folder继续同步');
  assert.equal((await record(regroupedId)).folderId, singleRecord.folderId);
  assert.equal((await entries((await status()).rootId)).filter((node) => !node.url).length, folderCount);
  assert.equal((await status()).settings.autoSync, false);
  pass('暂停时组名和所有URL改变后真实reload，先选择原folder，不默认新建或累积目录');

  await popup.locator('#sync').click();
  await popup.waitForFunction(() => !document.getElementById('sync').disabled);
  assert.equal(await popup.locator('#error').isVisible(), false);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup.png') });
  pass('popup状态与立即同步可用');
  // Opt-in marker publication uses real bookmarks APIs; this profile has no Google account.
  const beforeCloud = await entries(singleRecord.folderId);
  await show('settings');
  await popup.locator('#cloud-sync').check();
  await waitFor(async () => (await status()).settings.cloudSync && (await entries(singleRecord.folderId)).some(isMarker), '开启云关联并发布真实书签标记');
  assert.deepEqual((await entries(singleRecord.folderId)).filter((node) => !isMarker(node)), beforeCloud);
  let marker = (await entries(singleRecord.folderId)).find(isMarker);
  assert.equal(parseMarker(marker).id, singleRecord.id);
  await popup.evaluate((id) => chrome.tabGroups.update(id, { color: 'cyan' }), regroupedId);
  await waitFor(async () => parseMarker((await entries(singleRecord.folderId)).find(isMarker))?.color === 'cyan', '原生颜色事件写入云标记');
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-cloud.png') });
  pass('云关联默认关闭，开启仅添加专用标记，实际about:blank书签可读，颜色随标记更新');

  const importedId = '80000000-0000-4000-8000-000000000001';
  const incoming = await popup.evaluate(async ({ rootId, urls, url, title }) => {
    const folder = await chrome.bookmarks.create({ parentId: rootId, title: 'Imported group' });
    for (const u of urls) await chrome.bookmarks.create({ parentId: folder.id, title: 'Imported bookmark', url: u });
    await chrome.bookmarks.create({ parentId: folder.id, title, url });
    return folder;
  }, { rootId: (await status()).rootId, urls: [`${base}/cloud-duplicate`, `${base}/cloud-duplicate`], url: markerUrl({ id: importedId, color: 'orange' }), title: MARKER_TITLE });
  await waitFor(async () => (await status()).folders.some((folder) => folder.id === importedId && folder.folderId === incoming.id), '由实际书签标记导入本机folder ID');
  await popup.waitForFunction((id) => [...document.querySelector('#restore-folder').options].some((option) => option.value === id), importedId);
  await show('saved');
  await popup.locator('#restore-folder').selectOption(importedId);
  if ((await status()).folders.find((folder) => folder.id === importedId).uncertain) {
    assert.equal(await popup.locator('#restore').isDisabled(), true, '未确认的打开组不能通过恢复导入目录再打开一次');
    await show('attention');
    const pending = await status(); const local = (await snapshot()).local.tabGroupBookmarkSync;
    for (const issue of pending.issues) {
      const original = Object.values(local.records).find((record) => record.id !== importedId && record.groupId === issue.groupId);
      assert.ok(original, '隔离测试应能明确选择该打开组先前保存的原目录');
      if (!(await status()).issues.some((current) => current.groupId === issue.groupId)) {
        assert.equal((await record(issue.groupId))?.id, original.id, '另一个唯一候选应继续绑定原目录');
        continue;
      }
      const row = popup.locator(`.issue[data-group-id="${issue.groupId}"]`);
      await row.locator('select').selectOption(original.id); await row.locator('button').click(); await confirmAction();
    }
    await waitFor(async () => !(await status()).folders.find((folder) => folder.id === importedId).uncertain, '明确确认其他打开组后导入目录可恢复');
    await show('saved'); await popup.locator('#restore-folder').selectOption(importedId);
    pass('新导入目录在其他打开组尚未确认时禁止重复恢复，弹窗确认原关联后才允许恢复');
  }
  await popup.locator('#restore').click();
  await confirmAction();
  const importedGroup = await waitFor(async () => (await popup.evaluate((id) => chrome.tabGroups.query({}), importedId)).find((group) => group.title === 'Imported group'), '标记导入后恢复group');
  const importedTabs = await waitFor(async () => {
    const tabs = await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id);
    return tabs.length === 2 && tabs.every((tab) => tab.url === `${base}/cloud-duplicate`) && tabs;
  }, '导入恢复的两个tabs实际提交书签URL');
  assert.equal(importedTabs.length, 2); assert.ok(importedTabs.every((tab) => tab.url === `${base}/cloud-duplicate`)); assert.equal(importedGroup.color, 'orange');
  assert.equal((await record(importedGroup.id)).id, importedId); assert.equal((await record(importedGroup.id)).folderId, incoming.id);
  pass('模拟云传输后的真实书签导入和恢复：保留固定UUID、本机folder ID、橙色与两个相同URL，不打开关联标记', { googleCloudTransportTested: false, folderId: incoming.id });

  // A remote edit must not be repaired by the unchanged local group on each alarm.
  await waitFor(async () => (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id)).every((tab) => tab.status === 'complete'), '恢复的测试页完成加载');
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  const importedRecord = await record(importedGroup.id);
  await popup.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url, title: 'Remote edit' }), { id: importedRecord.entries[0].bookmarkId, url: `${base}/cloud-remote-edit` });
  await show('settings');
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '云模式自动同步开启');
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal((await entries(incoming.id)).find((node) => node.id === importedRecord.entries[0].bookmarkId).url, `${base}/cloud-remote-edit`);
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: importedTabs[0].id, url: `${base}/cloud-local-edit` });
  await waitFor(async () => (await entries(incoming.id)).some((node) => node.url === `${base}/cloud-local-edit`), '本机tab真实变化更新原cloud folder');
  pass('云模式自动扫描保留远端书签编辑，本机tab变化继续更新原folder');
  await show('settings');
  await popup.locator('#auto-sync').uncheck(); await waitFor(async () => !(await status()).settings.autoSync, '删除测试前关闭自动同步');

  const deletedLive = await record(regroupedId);
  await popup.evaluate((id) => chrome.bookmarks.removeTree(id), deletedLive.folderId);
  await waitFor(async () => (await status()).deletedFolders.some((record) => record.id === deletedLive.id), '删除live folder移入已删除列表');
  await popup.waitForFunction((id) => document.querySelector(`#deleted-list [data-record-id="${id}"]`), deletedLive.id);
  assert.ok(!(await status()).folders.some((folder) => folder.id === deletedLive.id));
  const deletedRow = popup.locator(`#deleted-list [data-record-id="${deletedLive.id}"]`);
  await show('attention');
  await deletedRow.locator('button').click(); await popup.locator('#cancel-clear').click();
  assert.ok((await status()).deletedFolders.some((record) => record.id === deletedLive.id));
  await show('attention');
  await deletedRow.locator('button').click();
  assert.equal(await popup.locator('#delete-confirmation').isVisible(), true);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-deleted-confirmation.png') });
  await popup.locator('#confirm-clear').click();
  await waitFor(async () => !(await status()).deletedFolders.some((record) => record.id === deletedLive.id) && (await status()).pausedGroups.length === 1, '逐个确认清除并保留暂停');
  const pause = (await status()).pausedGroups[0];
  pass('真实folder删除、从正常恢复列表移除、确认取消和逐个清除，清除后保留暂停');

  await show('settings');
  await popup.locator('#auto-sync').check(); await waitFor(async () => (await status()).settings.autoSync, '暂停保护开启自动同步');
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: reopened.tabIds[0], url: `${base}/deleted-stays-paused` });
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal(await popup.evaluate(async (id) => { try { await chrome.bookmarks.get(id); return true; } catch { return false; } }, deletedLive.folderId), false);
  const rootBeforeReload = await entries((await status()).rootId);
  await reloadExtension();
  await waitFor(async () => (await status()).pausedGroups.some((item) => item.id === pause.id && item.groupId === regroupedId), '真实reload恢复暂停身份');
  assert.deepEqual((await entries((await status()).rootId)).map((node) => node.id), rootBeforeReload.map((node) => node.id));
  assert.ok(!(await status()).folders.some((folder) => folder.id === deletedLive.id));
  pass('清除后自动同步和真实扩展reload不重建已删除folder，暂停身份保持');
  await show('settings');
  await popup.locator('#auto-sync').uncheck(); await waitFor(async () => !(await status()).settings.autoSync, '明确恢复前关闭自动同步');
  await popup.waitForFunction((id) => document.querySelector(`[data-pause-id="${id}"]`), pause.id);
  await show('attention');
  await popup.locator(`[data-pause-id="${pause.id}"] button`).click();
  const resumeIssue = popup.locator('.issue').filter({ hasText: 'All content changed while paused' });
  await waitFor(async () => (await status()).issues.some((issue) => issue.groupId === regroupedId), '恢复暂停先选择folder');
  await show('attention');
  await resumeIssue.locator('select').selectOption('');
  await show('attention');
  await resumeIssue.locator('button').click();
  await confirmAction();
  const resumedRecord = await waitFor(async () => (await record(regroupedId))?.entries.some((entry) => entry.url.includes('/deleted-stays-paused')) && (await record(regroupedId)), '用户明确新建后恢复同步');
  assert.notEqual(resumedRecord.folderId, deletedLive.folderId); assert.equal((await status()).pausedGroups.length, 0);
  pass('只有点击恢复同步并明确选择新folder后才重新保存group');

  const bulkRecords = (await status()).folders.filter((folder) => ['Renamed', 'Bulk close'].includes(folder.title));
  assert.equal(bulkRecords.length, 2); assert.ok(bulkRecords.every((folder) => !folder.active));
  await popup.evaluate(async (ids) => { for (const id of ids) await chrome.bookmarks.removeTree(id); }, bulkRecords.map((item) => item.folderId));
  await waitFor(async () => (await status()).deletedFolders.length === 2, '两个关闭快照已删除');
  await popup.waitForFunction(() => document.querySelector('#clear-deleted').disabled === false);
  await show('attention');
  await popup.locator('#clear-deleted').click(); await popup.locator('#cancel-clear').click(); assert.equal((await status()).deletedFolders.length, 2);
  await show('attention');
  await popup.locator('#clear-deleted').click(); await popup.locator('#confirm-clear').click();
  await waitFor(async () => (await status()).deletedFolders.length === 0, '确认全部清除');
  assert.equal((await status()).pausedGroups.length, 0); assert.ok((await entries(incoming.id)).some(isMarker));
  pass('已关闭快照删除、全部清除确认与取消，不影响其他folder或创建暂停group');

  await show('settings');
  await popup.locator('#cloud-sync').uncheck(); await waitFor(async () => !(await status()).settings.cloudSync, '关闭云关联');
  marker = (await entries(resumedRecord.folderId)).find(isMarker); const markerBeforeDisable = marker.url;
  await popup.evaluate((id) => chrome.tabGroups.update(id, { color: 'red' }), regroupedId);
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  assert.equal((await entries(resumedRecord.folderId)).find(isMarker).url, markerBeforeDisable);
  await reloadExtension(); assert.equal((await status()).settings.cloudSync, false);
  assert.equal((await entries(resumedRecord.folderId)).filter(isMarker).length, 1);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup.png') });
  pass('关闭云关联保留标记，停止颜色发布，真实reload保留关闭设置，普通同步不删除标记');

  // Exercise the returned-folder flow using real bookmark IDs. Google transport
  // is deliberately represented by bookmark arrival, without signing an account in.
  await show('settings');
  await popup.locator('#cloud-sync').check();
  await waitFor(async () => (await status()).settings.cloudSync, '返回目录检查启用云关联');
  const beforeReturn = await record(importedGroup.id);
  const beforeReturnNode = await popup.evaluate(async (id) => (await chrome.bookmarks.get(id))[0], beforeReturn.folderId);
  const returnChildren = await entries(beforeReturn.folderId);
  await popup.evaluate((id) => chrome.bookmarks.removeTree(id), beforeReturn.folderId);
  await waitFor(async () => (await status()).deletedFolders.some((item) => item.id === beforeReturn.id), '原目录丢失暂停');
  const arrived = await popup.evaluate(async ({ parentId, title, children }) => {
    const folder = await chrome.bookmarks.create({ parentId, title });
    for (const child of children) if (child.url) await chrome.bookmarks.create({ parentId: folder.id, title: child.title, url: child.url });
    return folder;
  }, { parentId: (await status()).rootId, title: beforeReturnNode.title, children: returnChildren });
  await waitFor(async () => (await status()).deletedFolders.find((item) => item.id === beforeReturn.id)?.recoveryFolders.some((item) => item.folderId === arrived.id), '新ID返回目录等待用户确认');
  await popup.waitForFunction((id) => document.querySelector(`[data-record-id="${id}"] [data-action="recover-folder"]`), beforeReturn.id);
  await show('attention');
  await popup.locator(`[data-record-id="${beforeReturn.id}"] [data-action="recover-folder"]`).click();
  await popup.locator('#action-dialog').waitFor({ state: 'visible' });
  await popup.locator('#cancel-action').click();
  assert.ok((await status()).deletedFolders.some((item) => item.id === beforeReturn.id));
  await popup.locator(`[data-record-id="${beforeReturn.id}"] [data-action="recover-folder"]`).click();
  await confirmAction();
  await waitFor(async () => (await record(importedGroup.id))?.folderId === arrived.id, '确认找回原关联使用返回目录');
  assert.equal((await record(importedGroup.id)).id, beforeReturn.id);
  const arrivedEntries = await entries(arrived.id);
  assert.ok(arrivedEntries.filter((item) => !isMarker(item)).every((item) => !beforeReturn.entries.some((entry) => entry.bookmarkId === item.id)));
  pass('新folder和bookmark ID返回时保持暂停，弹窗取消和确认找回原关联有效', { googleAccountLoginTested: false, oldFolderId: beforeReturn.folderId, returnedFolderId: arrived.id });

  // A real process restart while automatic sync is disabled must still recognise
  // the open native group, without opening a second copy or repairing remote edits.
  const nativeBeforeRestart = await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id);
  await waitFor(async () => (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id)).every((tab) => tab.status === 'complete'), '重启前页面加载完成');
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  const nativeBaseline = (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id)).sort((a, b) => a.index - b.index).map(({ url, title }) => ({ url, title }));
  assert.deepEqual((await record(importedGroup.id)).localSnapshot.entries, nativeBaseline, '远端编辑前本机已提交URL与title必须与最后基线一致');
  evidence.beforeCloudRestart = { localBaseline: (await record(importedGroup.id)).localSnapshot, nativeBaseline };
  const remoteOrdinary = arrivedEntries.find((item) => !isMarker(item));
  const remoteMarker = (await entries(arrived.id)).find(isMarker);
  await popup.evaluate(async ({ bookmarkId, markerId, markerUrl }) => {
    await chrome.bookmarks.update(bookmarkId, { title: 'Remote title survives process restart' });
    await chrome.bookmarks.update(markerId, { url: markerUrl });
  }, { bookmarkId: remoteOrdinary.id, markerId: remoteMarker.id, markerUrl: markerUrl({ id: beforeReturn.id, color: 'pink', datedTitle: parseMarker(remoteMarker).dated === true }) });
  const beforeReadOnlyRestart = await entries(arrived.id);
  await context.close(); context = null;
  await launch(['--restore-last-session']);
  const actualRestored = await popup.evaluate(() => chrome.tabGroups.query({}));
  const nativeAfterRestart = actualRestored.find((group) => group.title === 'Imported group');
  assert.ok(nativeAfterRestart, '本轮必须实际恢复原生group，不允许重建作为重启结果');
  await waitFor(async () => (await status()).folders.find((folder) => folder.id === beforeReturn.id)?.active, 'auto off重启只读关联');
  assert.equal((await status()).settings.autoSync, false);
  assert.deepEqual(await entries(arrived.id), beforeReadOnlyRestart);
  const restoreRejected = await popup.evaluate(async (id) => chrome.runtime.sendMessage({ type: 'restore', recordId: id }), beforeReturn.id);
  assert.equal(restoreRejected.ok, false); assert.match(restoreRejected.error, /已经关联/);
  assert.equal((await popup.evaluate(() => chrome.tabGroups.query({}))).length, actualRestored.length);
  await show('settings'); await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '重启后开启cloud自动扫描');
  await new Promise((done) => setTimeout(done, 1800));
  assert.deepEqual(await entries(arrived.id), beforeReadOnlyRestart);
  pass('真实Chrome重启且auto关闭仍只读识别原组并拒绝重复恢复，首次自动扫描保留远端标题和颜色', { nativeSessionRestored: true, previousTabIds: nativeBeforeRestart.map((tab) => tab.id), currentGroupId: nativeAfterRestart.id });
  await show('settings'); await popup.locator('#auto-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync, '界面检查暂停自动同步');

  await popup.setViewportSize({ width: 460, height: 580 });
  await show('saved'); await popup.locator('#folder-search').fill('Imported group');
  await popup.waitForFunction(() => document.querySelectorAll('.saved-card').length === 1);
  await new Promise((done) => setTimeout(done, 1600));
  assert.equal(await popup.locator('#folder-search').inputValue(), 'Imported group');
  assert.equal(await popup.locator('button[data-view="saved"]').getAttribute('aria-selected'), 'true');
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-saved.png') });
  await popup.locator('#folder-search').fill('');
  for (const view of ['current', 'attention', 'settings']) {
    await show(view);
    const layout = await popup.evaluate(() => ({ width: document.body.offsetWidth, height: document.body.offsetHeight, overflow: document.documentElement.scrollWidth > innerWidth, footerBottom: document.querySelector('footer').getBoundingClientRect().bottom, tabs: [...document.querySelectorAll('[role="tab"]')].map((item) => item.getAttribute('aria-selected')) }));
    assert.equal(layout.width, 460); assert.equal(layout.height, 580); assert.equal(layout.overflow, false); assert.ok(layout.footerBottom <= 580); assert.equal(layout.tabs.filter((item) => item === 'true').length, 1);
    await popup.locator('body').screenshot({ path: resolve(data, `popup-${view}.png`) });
  }
  await show('current'); await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-current-dark.png') });
  await popup.emulateMedia({ colorScheme: 'light' });
  pass('460×580弹窗内全部管理页面可切换，搜索和所选标签在刷新后保持，页脚可见且无横向溢出');

  const rootBeforeUndo = (await status()).rootId;
  const rootChildrenBeforeUndo = (await entries(rootBeforeUndo)).map((item) => item.id);
  const rootBeforeUndoNode = await popup.evaluate(async (id) => (await chrome.bookmarks.get(id))[0], rootBeforeUndo);
  const bookManager = await context.newPage();
  await bookManager.goto(`chrome://bookmarks/?id=${rootBeforeUndoNode.parentId}`);
  await bookManager.getByText(rootBeforeUndoNode.title, { exact: true }).click();
  await bookManager.keyboard.press('Delete');
  await waitFor(async () => (await status()).rootId === null, '删除根目录检测');
  await bookManager.bringToFront();
  await bookManager.keyboard.press('Meta+z');
  await waitFor(async () => (await status()).rootId === rootBeforeUndo, '真实Chrome书签管理器Undo找回原根ID');
  assert.deepEqual((await entries(rootBeforeUndo)).map((item) => item.id), rootChildrenBeforeUndo);
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  assert.equal((await status()).rootId, rootBeforeUndo);
  assert.equal((await status()).deletedFolders.length, 0);
  await bookManager.close();
  pass('真实书签管理器Undo恢复被删根目录及原folder IDs，下一次同步不另建根目录');

  // Kill only the browser process whose command line contains this run's unique
  // test profile. Daily Chrome and Google credentials are outside this profile.
  const { execFileSync } = require('node:child_process');
  const processLines = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  const ownedBrowsers = processLines.filter((line) => line.includes(`--user-data-dir=${profile}`) && !line.includes('--type=')).map((line) => Number(line.trim().split(/\s+/)[0]));
  assert.equal(ownedBrowsers.length, 1, '必须唯一确认本轮隔离浏览器主进程');
  const beforeForcedExit = await entries(arrived.id);
  const diskBeforeCrash = JSON.parse(readFileSync(resolve(profile, 'Default', 'Bookmarks'), 'utf8'));
  const findDiskNode = (value, id) => {
    if (!value || typeof value !== 'object') return undefined;
    if (value.id === id) return value;
    for (const child of Object.values(value)) { const match = findDiskNode(child, id); if (match) return match; }
  };
  const diskFolder = findDiskNode(diskBeforeCrash, arrived.id);
  const values = (nodes) => nodes.filter((node) => node.url).map((node) => ({ id: node.id, title: node.title ?? node.name, url: node.url }));
  evidence.crashPersistence = { beforeApi: values(beforeForcedExit), beforeDisk: diskFolder ? values(diskFolder.children) : null, beforeDiskFolder: diskFolder || null };
  process.kill(ownedBrowsers[0], 'SIGKILL');
  await context.waitForEvent('close', { timeout: 10000 }).catch(() => {}); context = null;
  await launch(['--restore-last-session', '--disable-session-crashed-bubble']);
  const crashGroups = await popup.evaluate(() => chrome.tabGroups.query({}));
  const nativeCrashGroup = crashGroups.find((group) => group.title === 'Imported group');
  if (nativeCrashGroup) await waitFor(async () => (await status()).folders.find((folder) => folder.id === beforeReturn.id)?.active, 'Chrome实际重开组时恢复关联');
  else assert.equal((await status()).folders.find((folder) => folder.id === beforeReturn.id)?.active, false, 'Chrome未重开组时保留可恢复快照');
  assert.equal((await status()).settings.autoSync, false);
  const afterForcedExit = await entries(arrived.id);
  assert.deepEqual(afterForcedExit.map((item) => item.id), beforeForcedExit.map((item) => item.id));
  assert.deepEqual(afterForcedExit.filter((item) => !isMarker(item)).map((item) => item.url), beforeForcedExit.filter((item) => !isMarker(item)).map((item) => item.url));
  evidence.crashPersistence.afterApi = values(afterForcedExit);
  evidence.crashPersistence.nativeSessionRestored = !!nativeCrashGroup;
  evidence.crashPersistence.latestValuesRetained = JSON.stringify(values(afterForcedExit)) === JSON.stringify(values(beforeForcedExit));
  evidence.crashPersistence.matchesPreCrashDisk = !!diskFolder && JSON.stringify(values(afterForcedExit)) === JSON.stringify(values(diskFolder.children));
  assert.equal((await status()).rootId, rootBeforeUndo);
  pass('仅隔离Chrome进程强制退出后UUID、folder/bookmark ID与URL保持；按Chrome实际是否重开组展示关联或快照', evidence.crashPersistence);
  if (!nativeCrashGroup) {
    await show('saved'); await popup.locator('#restore-folder').selectOption(beforeReturn.id); await popup.locator('#restore').click(); await confirmAction();
    await waitFor(async () => (await status()).folders.find((folder) => folder.id === beforeReturn.id)?.active, 'Chrome未重开组时从保留快照显式恢复');
    evidence.crashPersistence.manualRecoveryExecuted = true;
  }

  const journalGroup = (await popup.evaluate(() => chrome.tabGroups.query({}))).find((group) => group.title === 'Imported group');
  const journalTabs = await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), journalGroup.id);
  await popup.evaluate((ids) => chrome.tabs.remove(ids), journalTabs.map((tab) => tab.id));
  await waitFor(async () => !(await status()).folders.find((folder) => folder.id === beforeReturn.id).active, '中断事务测试先关闭group');
  const journalRecord = (await snapshot()).local.tabGroupBookmarkSync.records[beforeReturn.id];
  assert.equal(journalRecord.entries.length, 2);
  await popup.evaluate(async ({ id, lastBookmark }) => {
    const key = 'tabGroupBookmarkSync'; const state = (await chrome.storage.local.get(key))[key];
    const record = state.records[id]; const folder = (await chrome.bookmarks.get(record.folderId))[0];
    record.transaction = { title: record.title, folderTitle: folder.title, lastSyncedDate: record.lastSyncedDate ?? null, datedTitle: !!record.datedTitle, entries: structuredClone(record.entries) };
    await chrome.storage.local.set({ [key]: state });
    await chrome.bookmarks.remove(lastBookmark);
  }, { id: beforeReturn.id, lastBookmark: journalRecord.entries[1].bookmarkId });
  await reloadExtension();
  await waitFor(async () => (await status()).folders.find((folder) => folder.id === beforeReturn.id)?.pendingRecovery, '冷启动读取未完成事务');
  assert.equal((await entries(arrived.id)).filter((item) => !isMarker(item)).length, 1);
  await show('saved'); await popup.locator('#restore-folder').selectOption(beforeReturn.id); await popup.locator('#restore').click();
  assert.match(await popup.locator('#action-dialog-text').textContent(), /上次书签写入未完成/);
  await confirmAction();
  await waitFor(async () => (await entries(arrived.id)).filter((item) => !isMarker(item)).length === 2, '恢复前修复完整事务');
  await waitFor(async () => (await popup.evaluate(() => chrome.tabGroups.query({}))).some((group) => group.title === 'Imported group'), '从修复后书签恢复group');
  assert.deepEqual((await entries(arrived.id)).filter((item) => !isMarker(item)).map((item) => item.url), journalRecord.entries.map((item) => item.url));
  assert.equal((await snapshot()).local.tabGroupBookmarkSync.records[beforeReturn.id].transaction, undefined);
  pass('实际半写入书签和持久事务经冷启动后，弹窗恢复先修复完整内容再创建group', { interruptedWriteSimulated: true, restoreExecutedInRealChrome: true });

  // Lose only extension mapping metadata inside this isolated profile. Existing
  // bookmark nodes and native groups remain the same real Chrome objects.
  await show('settings');
  if (await popup.locator('#auto-sync').isChecked()) await popup.locator('#auto-sync').uncheck();
  if (await popup.locator('#cloud-sync').isChecked()) await popup.locator('#cloud-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync && !(await status()).settings.cloudSync, '丢失映射测试关闭自动及云关联');
  const mappingNative = (await popup.evaluate(() => chrome.tabGroups.query({}))).find((group) => group.title === 'Imported group');
  assert.ok(mappingNative, '映射清除前应有实际打开的原group');
  await waitFor(async () => (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), mappingNative.id)).every((tab) => tab.status === 'complete'), '清除映射前页面加载完成');
  const mappingOriginal = await record(mappingNative.id);
  assert.equal(mappingOriginal.id, beforeReturn.id); assert.equal(mappingOriginal.folderId, arrived.id);
  const mappingBefore = await snapshot();
  const directoryIds = (tree) => {
    const ids = [];
    const visit = (node) => { if (!node.url) ids.push(node.id); for (const child of node.children || []) visit(child); };
    tree.forEach(visit); return ids.sort();
  };
  const mappingFolderIds = directoryIds(mappingBefore.bookmarks);
  const mappingBookmarkIds = (await entries(arrived.id)).map((node) => node.id);
  await reloadExtension({ clearMapping: true });
  const pendingMapping = await waitFor(async () => { const current = await status(); return current.folders.some((folder) => folder.folderId === arrived.id && folder.requiresConfirmation) && current.issues.some((issue) => issue.groupId === mappingNative.id) && current; }, '原folder在映射丢失后进入待确认');
  assert.equal(pendingMapping.settings.autoSync, false); assert.equal(pendingMapping.settings.cloudSync, false);
  assert.equal(await record(mappingNative.id), undefined, '未经确认不能自动接管旧目录');
  assert.deepEqual((await snapshot()).bookmarks, mappingBefore.bookmarks, '只读找回旧目录不能改写真实书签');
  assert.deepEqual((await popup.evaluate(() => chrome.tabGroups.query({}))).sort((a, b) => a.id - b.id), [...mappingBefore.groups].sort((a, b) => a.id - b.id));
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  assert.deepEqual(directoryIds((await snapshot()).bookmarks), mappingFolderIds, '确认前立即同步不能新增任何目录');
  assert.deepEqual((await snapshot()).bookmarks, mappingBefore.bookmarks, '确认前立即同步不能改写旧书签');
  const mappingCandidate = (await status()).folders.find((folder) => folder.folderId === arrived.id);
  assert.equal(mappingCandidate.requiresConfirmation, true); assert.equal(mappingCandidate.id, mappingOriginal.id, '合法marker保留原UUID');
  await show('attention');
  const mappingIssue = popup.locator(`.issue[data-group-id="${mappingNative.id}"]`);
  await mappingIssue.waitFor({ state: 'visible' });
  assert.equal(await mappingIssue.locator('select').inputValue(), '__choose__');
  assert.equal(await mappingIssue.locator('button').isDisabled(), true);
  await mappingIssue.locator('select').selectOption(mappingCandidate.id); await mappingIssue.locator('button').click(); await confirmAction();
  await waitFor(async () => (await record(mappingNative.id))?.folderId === arrived.id, '明确选择旧folder后复用原关联');
  assert.equal((await record(mappingNative.id)).id, mappingOriginal.id);
  assert.equal((await status()).rootId, rootBeforeUndo);
  assert.deepEqual(directoryIds((await snapshot()).bookmarks), mappingFolderIds);
  assert.deepEqual((await entries(arrived.id)).map((node) => node.id), mappingBookmarkIds);
  assert.equal((await popup.evaluate((id) => chrome.tabGroups.get(id), mappingNative.id)).title, mappingNative.title);
  evidence.mappingReset = { keysRemoved: ['tabGroupBookmarkSync', 'tabGroupBookmarkSession'], settingsPreserved: true, groupId: mappingNative.id, recordId: mappingOriginal.id, folderId: arrived.id, directoryIds: mappingFolderIds, bookmarkIds: mappingBookmarkIds, realGoogleLoginTested: false };
  pass('仅清除扩展映射后原目录待确认且同步不新增目录，明确选择原目录后复用根目录、UUID及folder/bookmark IDs', evidence.mappingReset);
  evidence.final = await snapshot();
  assert.deepEqual(evidence.runtimeErrors, []);
  evidence.result = 'passed';
} catch (error) {
  evidence.result = 'failed'; evidence.error = String(error.stack || error);
  if (popup && !popup.isClosed()) {
    evidence.failureSnapshot = await snapshot().catch(() => null);
    evidence.failureUi = await popup.locator('body').innerText().catch(() => null);
  }
  console.error(evidence.error);
  process.exitCode = 1;
} finally {
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(resolve(data, 'browser-test.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  mkdirSync(resolve(data, 'browser-runs'), { recursive: true });
  writeFileSync(resolve(data, 'browser-runs', `${evidence.startedAt.replaceAll(':', '-')}.json`), `${JSON.stringify(evidence, null, 2)}\n`);
  if (context) await context.close();
  await new Promise((done) => server.close(done));
}
