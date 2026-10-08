import { SETTLE_MS } from './sync-engine.js';

export const SETTINGS_KEY = 'tabGroupBookmarkSettings';
export const ALARM = 'tab-group-bookmark-reconcile';
export const DEFAULT_SETTINGS = Object.freeze({ autoSync: false, scanSeconds: 60 });
export const MIN_SCAN_SECONDS = 30;
const validSeconds = (value) => Number.isSafeInteger(value) && value >= MIN_SCAN_SECONDS;

export class SyncController {
  constructor(api, engine, { setTimer = (callback, delay) => setTimeout(callback, delay), clearTimer = (id) => clearTimeout(id) } = {}) {
    this.api = api;
    this.engine = engine;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.queue = Promise.resolve();
  }
  serial(task) {
    const next = this.queue.then(task);
    this.queue = next.catch(() => {});
    return next;
  }
  async loadSettings() {
    if (this.settings) return this.settings;
    if (!this.loading) {
      this.loading = this.api.storage.local.get(SETTINGS_KEY).then((data) => {
        const stored = data[SETTINGS_KEY];
        this.settings = { autoSync: stored?.autoSync === true, scanSeconds: validSeconds(stored?.scanSeconds) ? stored.scanSeconds : DEFAULT_SETTINGS.scanSeconds };
        return this.settings;
      }).catch((error) => { this.loading = null; throw error; });
    }
    return this.loading;
  }
  clearTimers() {
    this.clearTimer(this.eventTimer);
    this.clearTimer(this.settleTimer);
    this.eventTimer = null;
    this.settleTimer = null;
  }
  async updateAlarm() {
    if (!this.settings.autoSync) { await this.api.alarms.clear(ALARM); return; }
    const alarm = await this.api.alarms.get(ALARM);
    const periodInMinutes = this.settings.scanSeconds / 60;
    if (alarm?.periodInMinutes !== periodInMinutes) await this.api.alarms.create(ALARM, { periodInMinutes });
  }
  initialize() {
    return this.serial(async () => {
      await this.loadSettings();
      await this.updateAlarm();
      if (this.settings.autoSync) this.schedule();
    });
  }
  schedule() {
    this.engine.noteChange();
    void this.loadSettings().then((settings) => {
      if (!settings.autoSync) return;
      this.clearTimer(this.eventTimer);
      this.eventTimer = this.setTimer(() => { void this.sync({ automatic: true }).catch(() => {}); }, 800);
    }).catch((error) => console.error('读取自动同步设置失败:', error));
  }
  async status() {
    await this.loadSettings();
    return { ...await this.engine.getStatus(), settings: { ...this.settings } };
  }
  getStatus() { return this.serial(() => this.status()); }
  async updateBadge(status) {
    await this.api.action.setBadgeText({ text: status.issues.length ? String(status.issues.length) : '' });
    await this.api.action.setBadgeBackgroundColor({ color: '#b45309' });
  }
  async run(automatic) {
    await this.loadSettings();
    if (automatic && !this.settings.autoSync) return this.status();
    try {
      this.clearTimer(this.settleTimer);
      const status = await this.engine.reconcile();
      await this.updateBadge(status);
      if (status.pending) this.settleTimer = this.setTimer(() => { void this.sync({ automatic }).catch(() => {}); }, SETTLE_MS + 100);
      return this.status();
    } catch (error) {
      console.error('Tab Group Bookmarks Sync:', error);
      await this.api.action.setBadgeText({ text: '!' });
      await this.api.action.setBadgeBackgroundColor({ color: '#b91c1c' });
      throw error;
    }
  }
  sync({ automatic = false } = {}) { return this.serial(() => this.run(automatic)); }
  resolve(groupId, recordId) {
    return this.serial(async () => { await this.engine.resolve(groupId, recordId); return this.run(false); });
  }
  restore(recordId) {
    return this.serial(async () => { await this.engine.restore(recordId); const status = await this.status(); await this.updateBadge(status); return status; });
  }
  saveSettings(patch) {
    return this.serial(async () => {
      await this.loadSettings();
      const next = { ...this.settings, ...patch };
      if (typeof next.autoSync !== 'boolean') throw new Error('自动同步开关必须为开启或关闭。');
      if (!validSeconds(next.scanSeconds)) throw new Error(`扫描周期必须为${MIN_SCAN_SECONDS}秒以上的整数。`);
      const wasEnabled = this.settings.autoSync;
      await this.api.storage.local.set({ [SETTINGS_KEY]: { autoSync: next.autoSync, scanSeconds: next.scanSeconds } });
      this.settings = { autoSync: next.autoSync, scanSeconds: next.scanSeconds };
      if (wasEnabled && !next.autoSync) this.clearTimers();
      await this.updateAlarm();
      if (!wasEnabled && next.autoSync) this.schedule();
      return this.status();
    });
  }
}
