import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isMarker, markerUrl, parseMarker, MARKER_TITLE } from '../extension/cloud-links.js';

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
async function status() { return popup.evaluate(async () => { const reply = await chrome.runtime.sendMessage({ type: 'status' }); if (!reply.ok) throw new Error(reply.error); return reply.status; }); }
async function waitFor(check, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`等待超时：${label}；状态=${JSON.stringify(await status())}`);
}
async function snapshot() { return popup.evaluate(async () => ({ local: await chrome.storage.local.get('tabGroupBookmarkSync'), session: await chrome.storage.session.get('tabGroupBookmarkSession'), groups: await chrome.tabGroups.query({}), bookmarks: await chrome.bookmarks.getTree() })); }
async function entries(folderId) { return popup.evaluate((id) => chrome.bookmarks.getChildren(id), folderId); }
async function record(groupId) { return popup.evaluate(async (id) => { const local = (await chrome.storage.local.get('tabGroupBookmarkSync')).tabGroupBookmarkSync; const session = (await chrome.storage.session.get('tabGroupBookmarkSession')).tabGroupBookmarkSession; return local?.records[session?.bindings[id]]; }, groupId); }
async function makeGroup(paths, title = 'Research') {
  return popup.evaluate(async ({ urls, title }) => {
    const tabs = [];
    for (const url of urls) tabs.push(await chrome.tabs.create({ url, active: false }));
    const groupId = await chrome.tabs.group({ tabIds: tabs.map((tab) => tab.id) });
    await chrome.tabGroups.update(groupId, { title });
    return { groupId, tabIds: tabs.map((tab) => tab.id) };
  }, { urls: paths.map((path) => `${base}${path}`), title });
}
async function reloadExtension() {
  const url = popup.url();
  await popup.evaluate(() => chrome.runtime.reload()).catch((error) => {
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
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-settings-off.png') });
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
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '自动同步开关保存');
  assert.equal((await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile'))).periodInMinutes, 1);

  const newTab = await popup.evaluate(async ({ groupId, url }) => { const tab = await chrome.tabs.create({ url, active: false }); await chrome.tabs.group({ groupId, tabIds: [tab.id] }); return tab.id; }, { groupId: first.groupId, url: `${base}/added` });
  await waitFor(async () => (await entries(folder1)).length === 3, '新增tab');
  pass('tabs事件自动新增书签');
  await popup.locator('#scan-seconds').fill('45');
  await popup.locator('#scan-seconds').press('Tab');
  await waitFor(async () => (await status()).settings.scanSeconds === 45, '45秒周期保存');
  assert.equal((await popup.evaluate(() => chrome.alarms.get('tab-group-bookmark-reconcile'))).periodInMinutes, .75);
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
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '重新开启');
  pass('修改周期重建alarm，关闭后导航不写书签但名称列表继续刷新');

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
  await waitFor(async () => (await popup.evaluate((id) => chrome.bookmarks.get(id), folder1))[0].title === 'Renamed', 'group改名');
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
  await popup.locator('#auto-sync').uncheck();
  await waitFor(async () => !(await status()).settings.autoSync, '恢复前关闭自动同步');
  await popup.evaluate((ids) => chrome.tabs.ungroup(ids), offlineGroup.tabIds);
  await waitFor(async () => (await status()).folders.find((folder) => folder.id === offlineRecord.id)?.active === false, '暂停时识别已解除的组');
  await popup.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url, title: 'Offline bookmark edit' }), { id: offlineRecord.entries[2].bookmarkId, url: `${base}/offline-edit` });
  const offlineBookmarks = await entries(offlineRecord.folderId);
  await popup.waitForFunction((id) => [...document.getElementById('restore-folder').options].some((option) => option.value === id), offlineRecord.id);
  await popup.locator('#restore-folder').selectOption(offlineRecord.id);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-restore.png') });
  await popup.locator('#restore').click();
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
    await popup.locator('body').screenshot({ path: resolve(data, 'popup-recovery.png') });
    await popup.locator('.issue select').first().selectOption(identicalRecord.id);
    await popup.locator('.issue button').first().click();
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
  assert.equal(await changedIssue.locator('button').isDisabled(), true);
  assert.equal(await changedIssue.locator('select').inputValue(), '__choose__');
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-single-folder.png') });
  await changedIssue.locator('select').selectOption(singleRecord.id);
  await changedIssue.locator('button').click();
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
  await popup.locator('#restore-folder').selectOption(importedId);
  await popup.locator('#restore').click();
  const importedGroup = await waitFor(async () => (await popup.evaluate((id) => chrome.tabGroups.query({}), importedId)).find((group) => group.title === 'Imported group'), '标记导入后恢复group');
  const importedTabs = await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id);
  assert.equal(importedTabs.length, 2); assert.ok(importedTabs.every((tab) => tab.url === `${base}/cloud-duplicate`)); assert.equal(importedGroup.color, 'orange');
  assert.equal((await record(importedGroup.id)).id, importedId); assert.equal((await record(importedGroup.id)).folderId, incoming.id);
  pass('模拟云传输后的真实书签导入和恢复：保留固定UUID、本机folder ID、橙色与两个相同URL，不打开关联标记', { googleCloudTransportTested: false, folderId: incoming.id });

  // A remote edit must not be repaired by the unchanged local group on each alarm.
  await waitFor(async () => (await popup.evaluate((id) => chrome.tabs.query({ groupId: id }), importedGroup.id)).every((tab) => tab.status === 'complete'), '恢复的测试页完成加载');
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  const importedRecord = await record(importedGroup.id);
  await popup.evaluate(({ id, url }) => chrome.bookmarks.update(id, { url, title: 'Remote edit' }), { id: importedRecord.entries[0].bookmarkId, url: `${base}/cloud-remote-edit` });
  await popup.locator('#auto-sync').check();
  await waitFor(async () => (await status()).settings.autoSync, '云模式自动同步开启');
  await new Promise((done) => setTimeout(done, 1800));
  assert.equal((await entries(incoming.id)).find((node) => node.id === importedRecord.entries[0].bookmarkId).url, `${base}/cloud-remote-edit`);
  await popup.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: importedTabs[0].id, url: `${base}/cloud-local-edit` });
  await waitFor(async () => (await entries(incoming.id)).some((node) => node.url === `${base}/cloud-local-edit`), '本机tab真实变化更新原cloud folder');
  pass('云模式自动扫描保留远端书签编辑，本机tab变化继续更新原folder');
  await popup.locator('#auto-sync').uncheck(); await waitFor(async () => !(await status()).settings.autoSync, '删除测试前关闭自动同步');

  const deletedLive = await record(regroupedId);
  await popup.evaluate((id) => chrome.bookmarks.removeTree(id), deletedLive.folderId);
  await waitFor(async () => (await status()).deletedFolders.some((record) => record.id === deletedLive.id), '删除live folder移入已删除列表');
  await popup.waitForFunction((id) => document.querySelector(`[data-record-id="${id}"]`), deletedLive.id);
  assert.ok(!(await status()).folders.some((folder) => folder.id === deletedLive.id));
  const deletedRow = popup.locator(`[data-record-id="${deletedLive.id}"]`);
  await deletedRow.locator('button').click(); await popup.locator('#cancel-clear').click();
  assert.ok((await status()).deletedFolders.some((record) => record.id === deletedLive.id));
  await deletedRow.locator('button').click();
  assert.equal(await popup.locator('#delete-confirmation').isVisible(), true);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup-deleted-confirmation.png') });
  await popup.locator('#confirm-clear').click();
  await waitFor(async () => !(await status()).deletedFolders.some((record) => record.id === deletedLive.id) && (await status()).pausedGroups.length === 1, '逐个确认清除并保留暂停');
  const pause = (await status()).pausedGroups[0];
  pass('真实folder删除、从正常恢复列表移除、确认取消和逐个清除，清除后保留暂停');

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
  await popup.locator('#auto-sync').uncheck(); await waitFor(async () => !(await status()).settings.autoSync, '明确恢复前关闭自动同步');
  await popup.waitForFunction((id) => document.querySelector(`[data-pause-id="${id}"]`), pause.id);
  await popup.locator(`[data-pause-id="${pause.id}"] button`).click();
  const resumeIssue = popup.locator('.issue').filter({ hasText: 'All content changed while paused' });
  await waitFor(async () => (await status()).issues.some((issue) => issue.groupId === regroupedId), '恢复暂停先选择folder');
  await resumeIssue.locator('select').selectOption('');
  await resumeIssue.locator('button').click();
  const resumedRecord = await waitFor(async () => (await record(regroupedId))?.entries.some((entry) => entry.url.includes('/deleted-stays-paused')) && (await record(regroupedId)), '用户明确新建后恢复同步');
  assert.notEqual(resumedRecord.folderId, deletedLive.folderId); assert.equal((await status()).pausedGroups.length, 0);
  pass('只有点击恢复同步并明确选择新folder后才重新保存group');

  const bulkRecords = (await status()).folders.filter((folder) => ['Renamed', 'Bulk close'].includes(folder.title));
  assert.equal(bulkRecords.length, 2); assert.ok(bulkRecords.every((folder) => !folder.active));
  await popup.evaluate(async (ids) => { for (const id of ids) await chrome.bookmarks.removeTree(id); }, bulkRecords.map((item) => item.folderId));
  await waitFor(async () => (await status()).deletedFolders.length === 2, '两个关闭快照已删除');
  await popup.waitForFunction(() => document.querySelector('#clear-deleted').disabled === false);
  await popup.locator('#clear-deleted').click(); await popup.locator('#cancel-clear').click(); assert.equal((await status()).deletedFolders.length, 2);
  await popup.locator('#clear-deleted').click(); await popup.locator('#confirm-clear').click();
  await waitFor(async () => (await status()).deletedFolders.length === 0, '确认全部清除');
  assert.equal((await status()).pausedGroups.length, 0); assert.ok((await entries(incoming.id)).some(isMarker));
  pass('已关闭快照删除、全部清除确认与取消，不影响其他folder或创建暂停group');

  await popup.locator('#cloud-sync').uncheck(); await waitFor(async () => !(await status()).settings.cloudSync, '关闭云关联');
  marker = (await entries(resumedRecord.folderId)).find(isMarker); const markerBeforeDisable = marker.url;
  await popup.evaluate((id) => chrome.tabGroups.update(id, { color: 'red' }), regroupedId);
  await popup.locator('#sync').click(); await popup.waitForFunction(() => !document.querySelector('#sync').disabled);
  assert.equal((await entries(resumedRecord.folderId)).find(isMarker).url, markerBeforeDisable);
  await reloadExtension(); assert.equal((await status()).settings.cloudSync, false);
  assert.equal((await entries(resumedRecord.folderId)).filter(isMarker).length, 1);
  await popup.locator('body').screenshot({ path: resolve(data, 'popup.png') });
  pass('关闭云关联保留标记，停止颜色发布，真实reload保留关闭设置，普通同步不删除标记');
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
