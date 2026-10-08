const $ = (id) => document.getElementById(id);
let currentStatus;
async function request(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || '无法读取后台状态，请重新加载扩展。');
  return response.status;
}
function showError(error) { $('error').hidden = false; $('error').textContent = String(error?.message || error); }
function render(status) {
  currentStatus = status;
  $('summary').textContent = `${status.activeCount}个组已关联，${status.snapshotCount}个快照已保留${status.pending ? '，正在等待成员变化稳定' : ''}。`;
  $('last-sync').textContent = status.lastSync ? `最近同步：${new Date(status.lastSync).toLocaleString()}` : '尚未完成首次同步。';
  $('error').hidden = !status.error;
  $('error').textContent = status.error || '';
  $('bookmarks').disabled = !status.rootId;
  $('issues').hidden = !status.issues.length;
  $('issue-list').replaceChildren();
  for (const issue of status.issues) {
    const container = document.createElement('div');
    container.className = 'issue';
    const label = document.createElement('strong');
    label.textContent = `${issue.title}（${issue.tabCount}个tab，group ID ${issue.groupId}）`;
    const select = document.createElement('select');
    select.setAttribute('aria-label', `${issue.title}对应的书签目录`);
    select.add(new Option('新建独立目录', ''));
    for (const folder of status.folders.filter((item) => !item.active)) {
      const match = issue.candidateIds.includes(folder.id) ? '内容匹配，' : '';
      select.add(new Option(`${folder.title}（${match}${folder.tabCount}条，目录ID ${folder.folderId || '待创建'}）${folder.sampleUrl}`, folder.id));
    }
    const button = document.createElement('button');
    button.textContent = '确认关联并同步';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { render(await request({ type: 'resolve', groupId: issue.groupId, recordId: select.value })); }
      catch (error) { showError(error); button.disabled = false; }
    });
    container.append(label, select, button);
    $('issue-list').append(container);
  }
}
$('sync').addEventListener('click', async () => {
  $('sync').disabled = true;
  try { render(await request({ type: 'sync' })); }
  catch (error) { showError(error); }
  finally { $('sync').disabled = false; }
});
$('bookmarks').addEventListener('click', async () => {
  await chrome.tabs.create({ url: `chrome://bookmarks/?id=${encodeURIComponent(currentStatus.rootId)}` });
});
request({ type: 'status' }).then(render).catch(showError);
