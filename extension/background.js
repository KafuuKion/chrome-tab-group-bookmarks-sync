import { SyncEngine, SETTLE_MS } from './sync-engine.js';

const engine = new SyncEngine(chrome);
const ALARM = 'tab-group-bookmark-reconcile';
let timer;
let retryTimer;

async function run() {
  try {
    const status = await engine.reconcile();
    await chrome.action.setBadgeText({ text: status.issues.length ? String(status.issues.length) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#b45309' });
    if (status.pending) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => { void run().catch(() => {}); }, SETTLE_MS + 100);
    }
    return status;
  } catch (error) {
    console.error('Tab Group Bookmarks Sync:', error);
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setBadgeBackgroundColor({ color: '#b91c1c' });
    throw error;
  }
}

function schedule() {
  engine.noteChange();
  clearTimeout(timer);
  timer = setTimeout(() => { void run().catch(() => {}); }, 800);
}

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
chrome.tabGroups.onUpdated.addListener(schedule);
chrome.tabGroups.onMoved.addListener(schedule);
chrome.tabGroups.onRemoved.addListener((group) => { engine.noteGroupRemoved(group.id); schedule(); });

// Our own writes also emit these events. Delay repairs; unchanged nodes cause no writes.
for (const event of [chrome.bookmarks.onChanged, chrome.bookmarks.onRemoved, chrome.bookmarks.onMoved, chrome.bookmarks.onCreated]) {
  event.addListener(() => {
    clearTimeout(timer);
    timer = setTimeout(() => { void run().catch(() => {}); }, 800);
  });
}
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) void run().catch(() => {}); });
chrome.runtime.onStartup.addListener(schedule);
chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  const task = message?.type === 'status' ? engine.getStatus() : message?.type === 'sync' ? run() : message?.type === 'resolve' ? engine.resolve(message.groupId, message.recordId).then(run) : null;
  if (!task) return;
  task.then((status) => reply({ ok: true, status })).catch((error) => reply({ ok: false, error: String(error?.message || error) }));
  return true;
});

void (async () => {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
  schedule();
})().catch((error) => console.error('初始化失败:', error));
