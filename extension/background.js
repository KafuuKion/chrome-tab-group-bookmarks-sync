import { SyncEngine } from './sync-engine.js';
import { SyncController, ALARM } from './sync-controller.js';

const engine = new SyncEngine(chrome);
const controller = new SyncController(chrome, engine);
const schedule = () => controller.schedule();

// Listeners must be registered synchronously, before any storage/API await.
chrome.tabs.onCreated.addListener(schedule);
chrome.tabs.onUpdated.addListener((_id, change) => {
  if (['url', 'title', 'groupId', 'status'].some((key) => key in change)) schedule();
});
chrome.tabs.onRemoved.addListener((_id, info) => {
  if (info.isWindowClosing) engine.noteWindowClosing(info.windowId);
  schedule();
});
chrome.tabs.onMoved.addListener(schedule);
chrome.tabs.onAttached.addListener(schedule);
chrome.tabs.onDetached.addListener(schedule);
chrome.tabs.onReplaced.addListener(schedule);
chrome.tabGroups.onCreated.addListener(schedule);
chrome.tabGroups.onUpdated.addListener((group) => { void engine.captureGroup(group).catch((error) => console.error('保存组颜色失败:', error)); schedule(); });
chrome.tabGroups.onMoved.addListener(schedule);
chrome.tabGroups.onRemoved.addListener((group) => { void engine.captureGroup(group, { removed: true }).catch((error) => console.error('保存组颜色失败:', error)); engine.noteGroupRemoved(group.id); schedule(); });

// Our own writes also emit these events; do not invalidate the browser revision.
chrome.bookmarks.onRemoved.addListener(() => controller.scheduleFolderCheck());
for (const event of [chrome.bookmarks.onChanged, chrome.bookmarks.onRemoved, chrome.bookmarks.onMoved, chrome.bookmarks.onCreated]) {
  event.addListener(() => {
    void controller.loadSettings().then((settings) => {
      if (!settings.autoSync) return;
      controller.clearTimer(controller.eventTimer);
      controller.eventTimer = controller.setTimer(() => { void controller.sync({ automatic: true }).catch(() => {}); }, 800);
    }).catch((error) => console.error('读取自动同步设置失败:', error));
  });
}
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) void controller.sync({ automatic: true }).catch(() => {}); });
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const task = message?.type === 'status' ? controller.getStatus() : message?.type === 'sync' ? controller.sync() : message?.type === 'resolve' ? controller.resolve(message.groupId, message.recordId) : message?.type === 'settings' ? controller.saveSettings(message.settings) : message?.type === 'restore' ? controller.restore(message.recordId) : message?.type === 'clearDeleted' ? controller.clearDeleted(message.recordIds) : message?.type === 'beginResume' ? controller.beginResume(message.pauseId, message.groupId) : message?.type === 'recoverFolder' ? controller.recoverFolder(message.recordId, message.folderId) : message?.type === 'createIndependent' ? controller.createIndependent(message.groupId) : null;
  if (!task) return;
  task.then((status) => reply({ ok: true, status })).catch((error) => reply({ ok: false, error: String(error?.message || error) }));
  return true;
});

void controller.initialize().catch((error) => console.error('初始化失败:', error));
