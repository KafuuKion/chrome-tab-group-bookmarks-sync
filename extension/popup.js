const $ = (id) => document.getElementById(id);
let currentStatus;
let issueSignature;
let savingSettings = false;
let restoring = false;
let folderSignature;
const colorLabels = { grey: '灰色', blue: '蓝色', red: '红色', yellow: '黄色', green: '绿色', pink: '粉色', purple: '紫色', cyan: '青色', orange: '橙色' };
async function request(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || '无法读取后台状态，请重新加载扩展。');
  return response.status;
}
function showError(error) { $('error').hidden = false; $('error').textContent = String(error?.message || error); }
function restoreHint() {
  const folder = currentStatus?.folders.find((folder) => folder.id === $('restore-folder').value);
  $('restore').disabled = restoring || !folder || folder.active || currentStatus.detectedGroups === null;
  $('restore-hint').textContent = !folder ? '恢复全部直接书签，继续关联原folder。子folder不展开。' : folder.active ? '该folder对应的tab group仍打开，不能重复恢复。' : folder.color ? `恢复全部直接书签及原${colorLabels[folder.color] || '灰色'}，继续关联原folder。子folder不展开。` : '原色未记录，将使用灰色。恢复全部直接书签，继续关联原folder。子folder不展开。';
}
function render(status, { settings = false } = {}) {
  currentStatus = status;
  if (settings) {
    $('auto-sync').checked = status.settings.autoSync;
    $('scan-seconds').value = status.settings.scanSeconds;
  }
  $('auto-hint').textContent = status.settings.autoSync ? `已开启：标签变化自动同步，每${status.settings.scanSeconds}秒补充扫描。周期最低30秒。` : '自动同步已关闭。点击「立即同步」写入书签。周期默认60秒，最低30秒。';
  $('group-count').textContent = status.detectedGroups === null ? '无法检测tab group' : `检测到${status.detectedGroups.length}个tab group`;
  $('detection-error').hidden = !status.detectionError;
  $('detection-error').textContent = status.detectionError || '';
  $('group-list').replaceChildren();
  for (const group of status.detectedGroups || []) {
    const item = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = group.title;
    const detail = document.createElement('span');
    detail.className = 'group-detail';
    detail.textContent = `${group.tabCount}个tab，窗口${group.windowNumber}`;
    item.append(name, detail);
    $('group-list').append(item);
  }
  $('summary').textContent = `${status.activeCount}个组已关联，${status.snapshotCount}个已关闭组的folder已保留${status.pending ? '，正在等待成员变化稳定' : ''}。`;
  $('last-sync').textContent = status.lastSync ? `最近同步：${new Date(status.lastSync).toLocaleString()}` : '尚未完成首次同步。';
  $('error').hidden = !status.error;
  $('error').textContent = status.error || '';
  $('bookmarks').disabled = !status.rootId;
  const nextFolderSignature = JSON.stringify(status.folders.map(({ updatedAt, ...folder }) => folder));
  if (folderSignature !== nextFolderSignature) {
    const selected = $('restore-folder').value;
    folderSignature = nextFolderSignature;
    $('restore-folder').replaceChildren();
    $('restore-folder').add(new Option('请选择书签folder', ''));
    for (const folder of status.folders.filter((folder) => folder.folderId)) $('restore-folder').add(new Option(`${folder.title}（${folder.tabCount}条，${folder.active ? '已打开' : colorLabels[folder.color] || '颜色未记录'}）`, folder.id));
    if ([...$('restore-folder').options].some((option) => option.value === selected)) $('restore-folder').value = selected;
  }
  restoreHint();
  $('issues').hidden = !status.issues.length;
  // Read-only refreshes must not reset an in-progress recovery selection.
  const nextIssueSignature = JSON.stringify([status.issues, status.folders.map(({ updatedAt, ...folder }) => folder)]);
  if (issueSignature === nextIssueSignature) return;
  issueSignature = nextIssueSignature;
  $('issue-list').replaceChildren();
  for (const issue of status.issues) {
    const container = document.createElement('div');
    container.className = 'issue';
    const label = document.createElement('strong');
    label.textContent = `${issue.title}（${issue.tabCount}个tab，group ID ${issue.groupId}）`;
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${issue.title}对应的书签目录`);
    const placeholder = new Option('请选择原folder，或确认这是独立的新group', '__choose__');
    placeholder.disabled = true;
    select.add(placeholder);
    select.value = '__choose__';
    for (const folder of status.folders.filter((item) => !item.active)) {
      const match = issue.candidateIds.includes(folder.id) ? '内容匹配，' : '';
      select.add(new Option(`${folder.title}（${match}${folder.tabCount}条，目录ID ${folder.folderId || '待创建'}）${folder.sampleUrl}`, folder.id));
    }
    select.add(new Option('这是独立的新group，创建新folder', ''));
    const button = document.createElement('button');
    button.textContent = '确认关联并同步';
    button.disabled = true;
    select.addEventListener('change', () => { button.disabled = select.value === '__choose__'; });
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { render(await request({ type: 'resolve', groupId: issue.groupId, recordId: select.value })); }
      catch (error) { showError(error); button.disabled = false; }
    });
    container.append(label, select, button);
    $('issue-list').append(container);
  }
}
async function saveSettings(patch) {
  savingSettings = true;
  $('auto-sync').disabled = true;
  $('scan-seconds').disabled = true;
  $('settings-message').textContent = '正在保存…';
  try {
    render(await request({ type: 'settings', settings: patch }), { settings: true });
    $('settings-message').textContent = '已保存';
  } catch (error) {
    $('settings-message').textContent = '';
    $('auto-sync').checked = currentStatus.settings.autoSync;
    showError(error);
  } finally {
    savingSettings = false;
    $('auto-sync').disabled = false;
    $('scan-seconds').disabled = false;
  }
}
$('auto-sync').addEventListener('change', () => { void saveSettings({ autoSync: $('auto-sync').checked }); });
$('scan-seconds').addEventListener('change', () => {
  if (!$('scan-seconds').reportValidity()) return;
  void saveSettings({ scanSeconds: Number($('scan-seconds').value) });
});
$('scan-seconds').addEventListener('keydown', (event) => { if (event.key === 'Enter') $('scan-seconds').blur(); });
$('sync').addEventListener('click', async () => {
  $('sync').disabled = true;
  try { render(await request({ type: 'sync' })); }
  catch (error) { showError(error); }
  finally { $('sync').disabled = false; }
});
$('bookmarks').addEventListener('click', async () => {
  await chrome.tabs.create({ url: `chrome://bookmarks/?id=${encodeURIComponent(currentStatus.rootId)}` });
});
$('restore-folder').addEventListener('change', restoreHint);
$('restore').addEventListener('click', async () => {
  restoring = true;
  $('restore').disabled = true;
  $('restore-folder').disabled = true;
  $('restore-message').textContent = '正在读取书签并创建tab group…';
  try {
    render(await request({ type: 'restore', recordId: $('restore-folder').value }));
    $('restore-message').textContent = '已恢复，继续关联原folder。';
  } catch (error) { $('restore-message').textContent = ''; showError(error); }
  finally { restoring = false; $('restore-folder').disabled = false; restoreHint(); }
});
request({ type: 'status' }).then((status) => {
  render(status, { settings: true });
  $('auto-sync').disabled = false;
  $('scan-seconds').disabled = false;
}).catch(showError);
let refreshing = false;
const refresh = setInterval(async () => {
  if (refreshing || savingSettings) return;
  refreshing = true;
  try { render(await request({ type: 'status' })); }
  catch (error) { showError(error); }
  finally { refreshing = false; }
}, 1500);
window.addEventListener('pagehide', () => clearInterval(refresh));
