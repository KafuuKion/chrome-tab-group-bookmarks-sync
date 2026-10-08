import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url)));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.background.type, 'module');
assert.deepEqual(manifest.permissions.toSorted(), ['alarms', 'bookmarks', 'storage', 'tabGroups', 'tabs']);
assert.equal(manifest.incognito, 'not_allowed');
assert.equal(manifest.host_permissions, undefined);
assert.equal(manifest.content_scripts, undefined);
assert.equal(manifest.content_security_policy.extension_pages.includes("connect-src 'none'"), true);
for (const file of readdirSync(new URL('../extension/', import.meta.url)).filter((file) => file.endsWith('.js'))) {
  const path = new URL(`../extension/${file}`, import.meta.url);
  const source = readFileSync(path, 'utf8');
  assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|eval)\s*\(/);
  assert.doesNotMatch(source, /storage\.sync|innerHTML/);
  execFileSync(process.execPath, ['--check', path.pathname]);
}
console.log('Manifest、权限、本地数据处理、JavaScript语法检查通过。');
