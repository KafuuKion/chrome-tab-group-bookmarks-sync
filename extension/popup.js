const $ = (id) => document.getElementById(id);
const colorLabels = { grey: '灰色', blue: '蓝色', red: '红色', yellow: '黄色', green: '绿色', pink: '粉色', purple: '紫色', cyan: '青色', orange: '橙色' };
const stateLabels = { linked: '已关联', paused: '同步暂停', 'needs-choice': '需要选择目录', unlinked: '尚未保存', loading: '正在恢复' };
let currentStatus;
let currentView = 'current';
let savingSettings = false;
let restoring = false;
let refreshing = false;
let clearing = false;
let syncing = false;
let pendingClear = [];
let pendingAction;
let groupSignature;
let savedSignature;
let folderSignature;
let issueSignature;
let deletedSignature;
let pausedSignature;
let cloudSignature;
let localError = '';

async function request(message) {
  if (message.type !== 'status') { localError = ''; $('error').hidden = true; }
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || '无法读取后台状态，请重新加载扩展。');
  return response.status;
}
function showError(error) { localError = String(error?.message || error); $('error').hidden = false; $('error').textContent = localError; }
function showNotice(message) { $('notice').textContent = message; $('notice').hidden = !message; }
function folderName(folder) { return folder.folderTitle || folder.title; }
$('extension-version').textContent = `版本${chrome.runtime.getManifest().version}`;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function makeButton(label, action, handler, { disabled = false, className = 'secondary' } = {}) {
  const button = element('button', className, label);
  button.dataset.action = action;
  button.disabled = disabled;
  button.addEventListener('click', handler);
  return button;
}
function nameRow(title, color, state, label) {
  const row = element('div', 'card-title-row');
  const name = element('div', 'group-name');
  const dot = element('span', 'color-dot');
  dot.dataset.color = color || 'grey';
  dot.setAttribute('aria-label', colorLabels[color] || '颜色未记录');
  name.append(dot, element('strong', '', title));
  row.append(name);
  if (label) { const pill = element('span', 'state-label', label); pill.dataset.state = state; row.append(pill); }
  return row;
}
function folderDetails(folder) {
  const details = element('details', 'metadata-details');
  details.append(element('summary', '', '保存详情'));
  if (folder.updatedAt) details.append(element('p', '', `记录更新：${new Date(folder.updatedAt).toLocaleString()}`));
  details.append(element('p', '', `Chrome书签目录编号：${folder.folderId}`));
  return details;
}
function showView(view, { focus = false } = {}) {
  if (!['current', 'saved', 'attention', 'settings'].includes(view)) return;
  currentView = view;
  for (const button of document.querySelectorAll('[data-view]')) {
    const selected = button.dataset.view === view;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected && focus) button.focus();
  }
  for (const panel of document.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== view;
  $('view-scroll').scrollTop = 0;
}
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => showView(button.dataset.view));
  button.addEventListener('keydown', (event) => {
    const views = ['current', 'saved', 'attention', 'settings'];
    const index = views.indexOf(currentView);
    let next;
    if (event.key === 'ArrowRight') next = views[(index + 1) % views.length];
    if (event.key === 'ArrowLeft') next = views[(index + views.length - 1) % views.length];
    if (event.key === 'Home') next = views[0];
    if (event.key === 'End') next = views.at(-1);
    if (next) { event.preventDefault(); showView(next, { focus: true }); }
  });
}
function openFolder(folderId) {
  if (!folderId) return;
  void chrome.tabs.create({ url: `chrome://bookmarks/?id=${encodeURIComponent(folderId)}` }).catch(showError);
}
async function focusGroup(groupId) {
  try {
    const tabs = await chrome.tabs.query({ groupId });
    const tab = tabs.find((tab) => tab.active) || tabs[0];
    if (!tab) throw new Error('该标签组已关闭，请刷新状态。');
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch (error) { showError(error); }
}
function askAction({ title, text, detail, confirmLabel, action }) {
  if (pendingAction || $('action-dialog').open) return;
  pendingAction = action;
  $('action-dialog-title').textContent = title;
  $('action-dialog-text').textContent = text;
  $('action-dialog-detail').textContent = detail;
  $('confirm-action').textContent = confirmLabel;
  $('confirm-action').disabled = false;
  $('cancel-action').disabled = false;
  $('action-dialog').showModal();
  $('cancel-action').focus();
}
function cancelAction() { pendingAction = undefined; $('action-dialog').close(); }
$('cancel-action').addEventListener('click', cancelAction);
$('action-dialog').addEventListener('cancel', (event) => { event.preventDefault(); if (!$('cancel-action').disabled) cancelAction(); });
$('confirm-action').addEventListener('click', async () => {
  if (!pendingAction) return;
  const action = pendingAction;
  $('confirm-action').disabled = true;
  $('cancel-action').disabled = true;
  try { await action(); pendingAction = undefined; $('action-dialog').close(); }
  catch (error) { pendingAction = undefined; $('action-dialog').close(); showError(error); }
  finally { $('confirm-action').disabled = false; $('cancel-action').disabled = false; }
});
function restoreHint() {
  const folder = currentStatus?.folders.find((item) => item.id === $('restore-folder').value);
  $('restore').disabled = restoring || !folder || folder.active || folder.uncertain || currentStatus?.detectedGroups === null;
  $('restore-hint').textContent = !folder ? '恢复全部直接书签及原颜色，继续关联原目录。子目录不展开。' : folder.active ? '该目录对应的标签组仍打开，请在「当前标签组」查看。' : folder.waitingForBrowser ? 'Chrome仍在恢复页面，请等待标签组读取完成后再操作。' : folder.uncertain ? '该目录可能仍对应打开的标签组，请先到「需要处理」确认关联，避免重复打开。' : folder.requiresConfirmation ? '原目录尚未确认。点击「恢复」并确认后，将创建标签组并继续关联此目录。' : `恢复目录中的全部直接书签，使用${colorLabels[folder.color] || '灰色'}，继续关联原目录。子目录不展开。`;
}
function prepareRestore(recordId) {
  const folder = currentStatus?.folders.find((item) => item.id === recordId);
  if (!folder || folder.active || folder.uncertain || restoring || currentStatus.detectedGroups === null) return;
  $('restore-folder').value = recordId;
  restoreHint();
  askAction({
    title: `恢复「${folder.title}」`,
    text: `${folder.pendingRecovery ? '上次书签写入未完成，将先恢复到写入前的完整内容，再创建标签组。' : '将打开该书签目录当前的全部直接书签。'}创建${colorLabels[folder.color] || '灰色'}标签组，现有保存记录包含${folder.tabCount}条书签。`,
    detail: `恢复后继续关联「${folderName(folder)}」。子目录不展开，专用关联信息书签不会打开。`,
    confirmLabel: '确认恢复标签组',
    action: async () => {
      restoring = true;
      $('restore').disabled = true;
      $('restore-folder').disabled = true;
      $('restore-message').textContent = '正在读取书签并创建标签组…';
      try {
        render(await request({ type: 'restore', recordId }));
        $('restore-message').textContent = '已恢复，继续关联原书签目录。';
        showNotice(`「${folder.title}」已恢复，继续关联原目录。`);
      } catch (error) { $('restore-message').textContent = ''; throw error; }
      finally { restoring = false; $('restore-folder').disabled = false; savedSignature = undefined; if (currentStatus) renderSaved(currentStatus); restoreHint(); }
    }
  });
}
function groupState(group, status) {
  if (group.paused) return 'paused';
  if (status.issues.some((issue) => issue.groupId === group.groupId)) return 'needs-choice';
  if (group.syncState) return group.syncState;
  if (group.recordId || group.folderId) return 'linked';
  return 'unlinked';
}
function prepareIndependent(group) {
  askAction({
    title: `单独保存「${group.title}」`,
    text: '确认这是独立的新标签组，为它创建新的书签目录。原来暂停的标签组记录会继续保留，同步仍暂停。',
    detail: '如果这是原标签组重新打开，请取消并在「需要处理」恢复原目录关联，避免重复保存。',
    confirmLabel: '确认单独保存',
    action: async () => { render(await request({ type: 'createIndependent', groupId: group.groupId })); showNotice(`「${group.title}」已单独保存，原暂停记录已保留。`); }
  });
}
function renderGroups(status) {
  $('group-count').textContent = status.detectedGroups === null ? '无法检测当前标签组' : `当前打开${status.detectedGroups.length}个标签组`;
  $('detection-error').hidden = !status.detectionError;
  $('detection-error').textContent = status.detectionError ? `${status.detectionError}。无法确认当前组状态，请先解决检测问题。` : '';
  $('summary').textContent = `${status.activeCount}个已关联，${status.snapshotCount}个已关闭组的目录已保留${status.pending ? '。正在等待成员变化稳定。' : '。'}`;
  const signature = JSON.stringify([status.detectedGroups, status.issues, status.folders.map(({ updatedAt, ...folder }) => folder)]);
  if (signature === groupSignature) return;
  groupSignature = signature;
  $('group-list').replaceChildren();
  if (status.detectedGroups !== null && !status.detectedGroups.length) {
    const empty = element('li', 'empty-state', status.folders.length ? '目前没有打开的标签组。到「已保存」可恢复原书签目录。' : '目前没有打开的标签组。先在Chrome把tabs组成标签组，再点击「立即同步」。');
    $('group-list').append(empty);
  }
  for (const group of status.detectedGroups || []) {
    const state = groupState(group, status);
    const folder = status.folders.find((item) => item.id === group.recordId || (group.folderId && item.folderId === group.folderId));
    const item = element('li', 'group-card'); item.dataset.groupId = group.groupId;
    item.append(nameRow(group.title, group.color || folder?.color, state, stateLabels[state] || '等待确认'));
    item.append(element('span', 'group-detail', `${group.tabCount}个tab · 窗口${group.windowNumber}`));
    if (folder) { const association = element('div', 'folder-association'); association.append(element('span', '', '书签目录：'), element('span', '', folderName(folder))); item.append(association); }
    else if (state === 'paused') item.append(element('p', 'record-detail', '对应书签目录暂不可用或关联已暂停，自动同步不会创建新目录。'));
    else if (state === 'needs-choice') item.append(element('p', 'record-detail', '存在多个可能的原目录，请明确选择后再同步。'));
    else if (state === 'loading') item.append(element('p', 'record-detail', 'Chrome正在恢复页面，读取完成后会重新检查原目录关联。'));
    else item.append(element('p', 'record-detail', '首次同步会保存到一个书签目录。'));
    const actions = element('div', 'card-actions');
    actions.append(makeButton('切换到标签组', 'focus-group', () => { void focusGroup(group.groupId); }));
    if (folder?.folderId) actions.append(makeButton('打开书签', 'open-folder', () => openFolder(folder.folderId)));
    if (state === 'paused' || state === 'needs-choice') actions.append(makeButton('处理关联', 'resolve', () => showView('attention')));
    if (group.canCreateIndependent ?? (state === 'paused' && !group.recordId)) actions.append(makeButton('这是新组，单独保存', 'create-independent', () => prepareIndependent(group)));
    item.append(actions); $('group-list').append(item);
  }
}
function renderSaved(status) {
  const query = $('folder-search').value.trim().toLocaleLowerCase();
  const folders = status.folders.filter((folder) => folder.folderId && (!query || `${folderName(folder)}\n${folder.title}\n${folder.sampleUrl}`.toLocaleLowerCase().includes(query))).sort((a, b) => Number(b.active) - Number(a.active) || a.title.localeCompare(b.title));
  const signature = JSON.stringify([query, restoring, status.detectedGroups === null, folders.map(({ updatedAt, ...folder }) => folder)]);
  if (signature === savedSignature) return;
  savedSignature = signature;
  $('saved-list').replaceChildren();
  $('saved-empty').hidden = !!folders.length;
  $('saved-empty').textContent = query ? '没有符合搜索的书签目录。' : '尚无保存记录。创建标签组后，点击「立即同步」保存。';
  for (const folder of folders) {
    const row = element('article', 'saved-card'); row.dataset.recordId = folder.id;
    row.append(nameRow(folderName(folder), folder.color, folder.active ? 'linked' : folder.requiresConfirmation || folder.uncertain ? 'needs-choice' : 'snapshot', folder.active ? '已打开' : folder.requiresConfirmation ? '待确认原目录' : folder.waitingForBrowser ? '等待Chrome恢复' : folder.uncertain ? '待确认关联' : '已保存'));
    row.append(element('span', 'record-detail', `${folder.tabCount}条书签 · ${colorLabels[folder.color] || '颜色未记录'} · ${folder.lastSyncedDate ? `最后同步：${folder.lastSyncedDate}` : '日期未记录'}${folder.pendingRecovery ? ' · 上次写入未完成，恢复时先修复' : ''}`));
    if (folder.sampleUrl) { const sample = element('span', 'sample-url', folder.sampleUrl); sample.title = folder.sampleUrl; row.append(sample); }
    const actions = element('div', 'card-actions');
    actions.append(makeButton('打开书签', 'open-folder', () => openFolder(folder.folderId)));
    actions.append(makeButton(folder.active ? '标签组已打开' : folder.uncertain ? '需确认关联' : '恢复标签组', 'restore', () => prepareRestore(folder.id), { disabled: folder.active || folder.uncertain || restoring || status.detectedGroups === null }));
    if (folder.uncertain && !folder.waitingForBrowser) actions.append(makeButton('处理关联', 'resolve', () => showView('attention')));
    row.append(actions, folderDetails(folder)); $('saved-list').append(row);
  }
}
function askClear(ids) {
  if (clearing) return;
  pendingClear = [...ids];
  const folders = currentStatus.deletedFolders.filter((folder) => ids.includes(folder.id));
  if (!folders.length) return;
  showView('attention');
  const accountUnavailable = folders.some((folder) => folder.missingReason === 'account-unavailable');
  $('delete-confirmation-text').textContent = `确认清除${folders.length}条${accountUnavailable ? '暂不可用的' : '已删除的'}目录记录：${folders.map((folder) => `「${folderName(folder)}」`).join('、')}？${accountUnavailable ? '其中账号书签暂不可用，清除将丢弃原关联缓存，建议等待账号书签返回后找回。' : ''}只清除扩展记录，不修改其他书签或关闭tabs。对应标签组继续暂停同步。`;
  $('delete-confirmation').hidden = false;
  $('delete-message').textContent = '';
  $('delete-confirmation').scrollIntoView({ block: 'nearest' });
  $('cancel-clear').focus();
}
function renderDeleted(status) {
  const folders = status.deletedFolders;
  const accountUnavailable = folders.filter((folder) => folder.missingReason === 'account-unavailable').length;
  $('deleted-section').hidden = !folders.length;
  $('deleted-count').textContent = `${accountUnavailable === folders.length && folders.length ? '账号书签暂不可用' : accountUnavailable ? '不可用的书签目录' : '已删除的书签目录'}（${folders.length}）`;
  $('deleted-hint').textContent = accountUnavailable ? '账号书签暂不可用，请重新登录Chrome并等待书签返回，再确认找回原目录。清除记录会丢弃原关联缓存，建议先等待。' : '书签目录已不存在。清除记录后，关联标签组继续暂停同步。';
  $('clear-deleted').disabled = clearing || !folders.length;
  if (!clearing && pendingClear.some((id) => !folders.some((folder) => folder.id === id))) {
    pendingClear = []; $('delete-confirmation').hidden = true;
    $('delete-message').textContent = '记录已变化，请重新选择要清除的目录。';
  }
  const signature = JSON.stringify([folders, clearing]);
  if (signature === deletedSignature) return;
  deletedSignature = signature;
  const selections = new Map([...$('deleted-list').children].map((row) => [row.dataset.recordId, row.querySelector('select')?.value]));
  $('deleted-list').replaceChildren();
  for (const folder of folders) {
    const row = element('div', 'record'); row.dataset.recordId = folder.id;
    row.append(element('strong', '', folderName(folder)));
    row.append(element('p', 'record-detail', `${folder.tabCount}条保存记录，${new Date(folder.deletedAt).toLocaleString()}检测到${folder.missingReason === 'account-unavailable' ? '账号书签暂不可用' : '目录删除'}${folder.paused ? '。对应标签组的同步已暂停。' : '。'}`));
    if (folder.recoveryFolders?.length) {
      row.append(element('p', 'record-detail', '检测到原目录的关联标记，可以确认重新连接。不会创建额外目录。'));
      const select = element('select'); select.setAttribute('aria-label', `${folder.title}可找回的原书签目录`);
      select.add(new Option('请选择已返回的原目录', ''));
      for (const candidate of folder.recoveryFolders) select.add(new Option(`${folderName(candidate)}（${candidate.tabCount}条，${colorLabels[candidate.color] || '颜色未记录'}，${candidate.syncing === true ? '账号书签' : candidate.syncing === false ? '本地书签' : '存储状态未知'}）`, candidate.folderId));
      const previous = selections.get(folder.id);
      if ([...select.options].some((option) => option.value === previous)) select.value = previous;
      else if (folder.recoveryFolders.length === 1) select.value = folder.recoveryFolders[0].folderId;
      const recover = makeButton('找回原目录', 'recover-folder', () => prepareRecoverFolder(folder, select.value), { disabled: clearing || !select.value });
      select.addEventListener('change', () => { recover.disabled = clearing || !select.value; });
      row.append(select, recover);
    }
    row.append(makeButton('清除记录', 'clear-record', () => askClear([folder.id]), { disabled: clearing }));
    $('deleted-list').append(row);
  }
}
function prepareRecoverFolder(record, folderId) {
  const candidate = record.recoveryFolders.find((folder) => folder.folderId === folderId);
  if (!candidate) return;
  askAction({
    title: `找回「${record.title}」的原目录`,
    text: `将已返回的「${folderName(candidate)}」重新连接到这条原标签组记录，保留原关联身份。`,
    detail: '确认恢复关联后，已打开标签组按当前自动同步设置继续更新该目录。本次恢复不创建新目录。',
    confirmLabel: '确认重新连接',
    action: async () => { render(await request({ type: 'recoverFolder', recordId: record.id, folderId })); showNotice(`「${record.title}」已重新连接到原书签目录。`); }
  });
}
function renderPaused(status) {
  $('paused-section').hidden = !status.pausedGroups.length;
  const signature = JSON.stringify([status.pausedGroups, status.detectedGroups]);
  if (signature === pausedSignature) return;
  pausedSignature = signature;
  const selections = new Map([...$('paused-list').children].map((row) => [row.dataset.pauseId, row.querySelector('select')?.value]));
  $('paused-list').replaceChildren();
  for (const pause of status.pausedGroups) {
    const row = element('div', 'record'); row.dataset.pauseId = pause.id;
    row.append(element('strong', '', pause.title));
    row.append(element('p', 'record-detail', pause.resuming ? '下一步：在「选择原书签目录」中确认关联，才能恢复同步。' : pause.groupId === null ? '尚未识别唯一对应的打开标签组，请明确选择。' : `${pause.tabCount}个tab，等待你明确恢复同步。`));
    const select = element('select'); select.setAttribute('aria-label', `${pause.title}对应的暂停标签组`);
    select.add(new Option('请选择要恢复同步的标签组', ''));
    const groups = (status.detectedGroups || []).filter((group) => group.groupId === pause.groupId || pause.candidateGroupIds.includes(group.groupId));
    for (const group of groups) select.add(new Option(`${group.title}（${group.tabCount}个tab，${colorLabels[group.color] || '颜色未记录'}，窗口${group.windowNumber}）`, String(group.groupId)));
    if (pause.groupId !== null) select.value = String(pause.groupId);
    else if ([...select.options].some((option) => option.value === selections.get(pause.id))) select.value = selections.get(pause.id);
    const button = makeButton('选择目录并恢复同步', 'begin-resume', async () => {
      button.disabled = true;
      try { render(await request({ type: 'beginResume', pauseId: pause.id, groupId: Number(select.value) })); $('issues').scrollIntoView({ block: 'start' }); }
      catch (error) { showError(error); button.disabled = !select.value || pause.resuming; }
    }, { disabled: !select.value || pause.resuming });
    select.addEventListener('change', () => { button.disabled = !select.value || pause.resuming; });
    row.append(select, button); $('paused-list').append(row);
  }
}
function prepareResolve(issue, recordId) {
  const folder = currentStatus.folders.find((item) => item.id === recordId);
  if (recordId && !folder) { showError(new Error('所选目录状态已变化，请重新选择。')); return; }
  askAction({
    title: folder ? `关联到「${folderName(folder)}」` : `为「${issue.title}」创建目录`,
    text: folder ? `「${issue.title}」的当前${issue.tabCount}个tab将更新「${folderName(folder)}」的直接书签。目录已有直接书签会按当前标签组内容调整。` : `确认「${issue.title}」是独立的新标签组，为它创建一个新书签目录并保存当前tabs。`,
    detail: '确认后立即同步一次，之后是否持续更新由「自动同步」设置决定。目录中的子目录会保留。',
    confirmLabel: folder ? '确认关联并同步' : '确认创建并同步',
    action: async () => { render(await request({ type: 'resolve', groupId: issue.groupId, recordId })); showNotice(`「${issue.title}」已完成关联并同步。`); }
  });
}
function renderIssues(status) {
  $('issues').hidden = !status.issues.length;
  const signature = JSON.stringify([status.issues, status.folders.map(({ updatedAt, ...folder }) => folder)]);
  if (issueSignature === signature) return;
  issueSignature = signature;
  const selections = new Map([...$('issue-list').children].map((row) => [row.dataset.groupId, row.querySelector('select')?.value]));
  $('issue-list').replaceChildren();
  for (const issue of status.issues) {
    const row = element('div', 'issue'); row.dataset.groupId = issue.groupId;
    row.append(element('strong', '', `${issue.title}（${issue.tabCount}个tab）`));
    const select = element('select'); select.setAttribute('aria-label', `${issue.title}对应的书签目录`);
    const placeholder = new Option('请选择原目录，或明确创建新目录', '__choose__'); placeholder.disabled = true; select.add(placeholder);
    for (const folder of status.folders.filter((item) => !item.active)) {
      const match = `${folder.requiresConfirmation ? '待确认原目录，' : ''}${issue.candidateIds.includes(folder.id) ? '内容匹配，' : ''}`;
      select.add(new Option(`${folderName(folder)}（${match}${folder.tabCount}条，${colorLabels[folder.color] || '颜色未记录'}）${folder.sampleUrl ? ` ${folder.sampleUrl}` : ''}`, folder.id));
    }
    select.add(new Option('独立的新标签组，创建新目录', ''));
    const previous = selections.get(String(issue.groupId));
    select.value = [...select.options].some((option) => option.value === previous) ? previous : '__choose__';
    const button = makeButton('确认关联并同步', 'resolve', () => prepareResolve(issue, select.value), { disabled: select.value === '__choose__' });
    select.addEventListener('change', () => { button.disabled = select.value === '__choose__'; });
    row.append(select, button); $('issue-list').append(row);
  }
}
function renderCloud(status) {
  const cloud = status.cloud;
  const localFolders = cloud.folders.filter((folder) => folder.syncing === false).length;
  const unknownFolders = cloud.folders.filter((folder) => folder.syncing === null).length;
  $('cloud-hint').textContent = !status.settings.cloudSync ? '云关联已关闭。已有标记保留；Chrome自身的书签同步仍由Chrome设置控制。' : cloud.conflicts.length ? '检测到云关联冲突，同步已暂停。请到「需要处理」检查相关目录。' : `已识别${cloud.folders.length}个云关联目录。${!cloud.folders.length ? '点击「立即同步」保存当前标签组及关联标记。' : localFolders ? `${localFolders}个仍是本地书签：请开启Chrome书签同步，并将这些目录移到账号书签。` : unknownFolders ? 'Chrome未提供账号存储状态，请确认书签同步已开启。' : '已标记目录位于Chrome账号书签中。'}不同设备同时修改同一个组可能互相覆盖。`;
  $('cloud-conflict-section').hidden = !cloud.conflicts.length;
  const signature = JSON.stringify(cloud.conflicts);
  if (signature === cloudSignature) return;
  cloudSignature = signature;
  $('cloud-conflicts').replaceChildren();
  for (const conflict of cloud.conflicts) {
    const row = element('li', 'cloud-conflict-card'); row.dataset.folderId = conflict.folderId;
    row.append(element('strong', '', conflict.title), element('p', 'record-detail', conflict.reason));
    if (conflict.folderId) { const actions = element('div', 'card-actions'); actions.append(makeButton('打开书签检查', 'open-folder', () => openFolder(conflict.folderId))); row.append(actions); }
    $('cloud-conflicts').append(row);
  }
}
function normalizeStatus(status) {
  return { ...status, folders: status.folders || [], issues: status.issues || [], deletedFolders: status.deletedFolders || [], pausedGroups: status.pausedGroups || [], cloud: { folders: [], conflicts: [], ...status.cloud }, settings: { autoSync: false, cloudSync: false, scanSeconds: 60, ...status.settings } };
}
function render(value, { settings = false } = {}) {
  const status = normalizeStatus(value);
  currentStatus = status;
  if (settings || (!savingSettings && document.activeElement !== $('scan-seconds'))) {
    $('auto-sync').checked = status.settings.autoSync;
    $('cloud-sync').checked = status.settings.cloudSync;
    if (settings || document.activeElement !== $('scan-seconds')) $('scan-seconds').value = status.settings.scanSeconds;
  }
  $('sync-state').textContent = status.settings.autoSync ? '自动同步已开启' : '自动同步已关闭';
  $('sync-state').dataset.state = status.settings.autoSync ? 'enabled' : 'disabled';
  $('auto-hint').textContent = status.settings.autoSync ? `标签变化自动同步，每${status.settings.scanSeconds}秒补充扫描。` : '自动同步默认关闭。关闭时，点击「立即同步」才写入书签。';
  $('last-sync').textContent = status.lastSync ? `最近同步：${new Date(status.lastSync).toLocaleString()}` : '尚未完成首次同步。';
  $('error').hidden = !(status.error || localError);
  $('error').textContent = status.error || localError;
  $('bookmarks').disabled = !status.rootId;
  $('saved-badge').hidden = !status.folders.length;
  $('saved-badge').textContent = status.folders.length;
  const count = status.issues.length + status.deletedFolders.length + status.pausedGroups.filter((pause) => !pause.resuming).length + status.cloud.conflicts.length;
  $('attention-badge').hidden = !count;
  $('attention-badge').textContent = count;
  $('attention-empty').hidden = !!count;
  const signature = JSON.stringify(status.folders.map(({ updatedAt, ...folder }) => folder));
  if (folderSignature !== signature) {
    const selected = $('restore-folder').value;
    folderSignature = signature;
    $('restore-folder').replaceChildren();
    $('restore-folder').add(new Option('请选择书签目录', ''));
    for (const folder of status.folders.filter((folder) => folder.folderId)) $('restore-folder').add(new Option(`${folderName(folder)}（${folder.tabCount}条，${folder.active ? '已打开' : folder.requiresConfirmation ? '待确认原目录' : folder.uncertain ? '待确认关联' : colorLabels[folder.color] || '颜色未记录'}）${folder.sampleUrl ? ` ${folder.sampleUrl}` : ''}`, folder.id));
    if ([...$('restore-folder').options].some((option) => option.value === selected)) $('restore-folder').value = selected;
  }
  restoreHint();
  renderGroups(status);
  renderSaved(status);
  renderIssues(status);
  renderPaused(status);
  renderDeleted(status);
  renderCloud(status);
}
async function saveSettings(patch) {
  if (savingSettings) return;
  savingSettings = true;
  for (const id of ['auto-sync', 'cloud-sync', 'scan-seconds']) $(id).disabled = true;
  $('settings-message').textContent = '正在保存…';
  try { render(await request({ type: 'settings', settings: patch }), { settings: true }); $('settings-message').textContent = '设置已保存。'; }
  catch (error) { $('settings-message').textContent = ''; if (currentStatus) render(currentStatus, { settings: true }); showError(error); }
  finally { savingSettings = false; for (const id of ['auto-sync', 'cloud-sync', 'scan-seconds']) $(id).disabled = false; }
}
$('auto-sync').addEventListener('change', () => { void saveSettings({ autoSync: $('auto-sync').checked }); });
$('cloud-sync').addEventListener('change', () => { void saveSettings({ cloudSync: $('cloud-sync').checked }); });
$('scan-seconds').addEventListener('change', () => { if ($('scan-seconds').reportValidity()) void saveSettings({ scanSeconds: Number($('scan-seconds').value) }); });
$('scan-seconds').addEventListener('keydown', (event) => { if (event.key === 'Enter') $('scan-seconds').blur(); });
$('folder-search').addEventListener('input', () => { if (currentStatus) renderSaved(currentStatus); });
$('sync').addEventListener('click', async () => {
  if (syncing) return;
  syncing = true; $('sync').disabled = true; $('sync').textContent = '同步中…'; showNotice('正在检查当前标签组并更新书签…');
  try {
    const status = await request({ type: 'sync' }); render(status);
    showNotice(status.error ? '' : status.issues.length ? '部分标签组需要选择原目录，请到「需要处理」确认。' : status.pending ? '正在等待成员变化稳定，请稍候。' : '同步检查已完成。');
  } catch (error) { showNotice(''); showError(error); }
  finally { syncing = false; $('sync').disabled = false; $('sync').textContent = '立即同步'; }
});
$('bookmarks').addEventListener('click', () => openFolder(currentStatus?.rootId));
$('restore-folder').addEventListener('change', restoreHint);
$('restore').addEventListener('click', () => prepareRestore($('restore-folder').value));
$('clear-deleted').addEventListener('click', () => askClear(currentStatus.deletedFolders.map((folder) => folder.id)));
$('cancel-clear').addEventListener('click', () => { pendingClear = []; $('delete-confirmation').hidden = true; });
$('confirm-clear').addEventListener('click', async () => {
  if (clearing || !pendingClear.length) return;
  clearing = true; $('confirm-clear').disabled = true; $('cancel-clear').disabled = true; renderDeleted(currentStatus);
  const recordIds = [...pendingClear];
  try {
    const status = await request({ type: 'clearDeleted', recordIds });
    pendingClear = []; $('delete-confirmation').hidden = true; render(status);
    $('delete-message').textContent = '记录已清除，对应标签组的同步仍暂停。'; showNotice('记录已清除，同步仍暂停。需要时在「需要处理」明确恢复。');
  } catch (error) { showError(error); }
  finally { clearing = false; $('confirm-clear').disabled = false; $('cancel-clear').disabled = false; if (currentStatus) renderDeleted(currentStatus); }
});
request({ type: 'status' }).then((status) => { render(status, { settings: true }); for (const id of ['auto-sync', 'cloud-sync', 'scan-seconds']) $(id).disabled = false; }).catch(showError);
const refresh = setInterval(async () => {
  if (refreshing || savingSettings || syncing) return;
  refreshing = true;
  try { render(await request({ type: 'status' })); }
  catch (error) { showError(error); }
  finally { refreshing = false; }
}, 1500);
window.addEventListener('pagehide', () => { clearInterval(refresh); pendingAction = undefined; });
