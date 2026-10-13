import { performance } from 'node:perf_hooks';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fixture } from '../tests/fake-chrome.js';

const outputDirectory = fileURLToPath(new URL('../data/audit-2026-10-13/', import.meta.url));
const enginePath = fileURLToPath(new URL('../extension/sync-engine.js', import.meta.url));
const scriptPath = fileURLToPath(import.meta.url);
const scenarios = [{ groups: 20, tabsPerGroup: 5 }, { groups: 100, tabsPerGroup: 3 }];
const measurements = [];

for (const scenario of scenarios) {
  const f = fixture();
  for (let groupId = 1; groupId <= scenario.groups; groupId += 1) {
    f.group(groupId, `Scan cost group ${groupId}`);
    for (let index = 0; index < scenario.tabsPerGroup; index += 1) f.tab(groupId * 100 + index, groupId, `https://scan-cost.test/${groupId}/${index}`, `Tab ${index}`, index);
  }
  await f.engine.reconcile({ repairBookmarks: true });
  let counts;
  const instrument = (owner, method, key) => {
    const original = owner[method].bind(owner);
    owner[method] = async (...args) => { counts[key] += 1; return original(...args); };
  };
  instrument(f.api.storage.local, 'set', 'storageLocalSet');
  instrument(f.api.storage.session, 'set', 'storageSessionSet');
  instrument(f.api.bookmarks, 'get', 'bookmarksGet');
  instrument(f.api.bookmarks, 'getChildren', 'bookmarksGetChildren');
  for (const method of ['create', 'update', 'move', 'remove']) instrument(f.api.bookmarks, method, `bookmarks${method[0].toUpperCase()}${method.slice(1)}`);
  const samples = [];
  for (let run = 1; run <= 3; run += 1) {
    counts = { storageLocalSet: 0, storageSessionSet: 0, bookmarksGet: 0, bookmarksGetChildren: 0, bookmarksCreate: 0, bookmarksUpdate: 0, bookmarksMove: 0, bookmarksRemove: 0 };
    const start = performance.now();
    const status = await f.engine.reconcile({ repairBookmarks: true });
    const elapsedMs = performance.now() - start;
    const bookmarkMutations = counts.bookmarksCreate + counts.bookmarksUpdate + counts.bookmarksMove + counts.bookmarksRemove;
    samples.push({ run, elapsedMs, ...counts, bookmarkMutations, activeCount: status.activeCount, pending: status.pending, error: status.error });
  }
  measurements.push({ ...scenario, totalTabs: scenario.groups * scenario.tabsPerGroup, samples, meanElapsedMs: samples.reduce((sum, sample) => sum + sample.elapsedMs, 0) / samples.length });
}

const result = {
  measuredAt: new Date().toISOString(),
  nodeVersion: process.version,
  platform: process.platform,
  command: 'node scripts/scan-cost.mjs',
  engineSha256: createHash('sha256').update(readFileSync(enginePath)).digest('hex'),
  scriptSha256: createHash('sha256').update(readFileSync(scriptPath)).digest('hex'),
  options: { repairBookmarks: true, cloudEnabled: false },
  method: 'Populate fake Chrome groups and bookmarks once, then instrument only three unchanged reconciliation passes. Counts include all API calls in each pass; setup is excluded.',
  limitation: 'Node fixture API promises have no Chrome IPC, disk or cloud latency. Elapsed time measures this simulation, not user browser performance. API counts provide the reproducible scan cost.',
  measurements
};
mkdirSync(outputDirectory, { recursive: true });
writeFileSync(`${outputDirectory}/scan-cost.json`, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
