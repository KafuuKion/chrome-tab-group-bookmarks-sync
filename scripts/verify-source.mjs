import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const browser = read('data/browser-test.json');
const staticChecks = read('data/static-tests.json');
assert.equal(browser.result, 'passed');
assert.equal(staticChecks.result, 'passed');
assert.deepEqual(browser.runtimeErrors, []);
assert.ok(staticChecks.checks.every((check) => check.exitCode === 0));
const hashes = {};
for (const file of readdirSync(new URL('extension/', root))) {
  const hash = createHash('sha256').update(readFileSync(new URL(`extension/${file}`, root))).digest('hex');
  assert.equal(browser.extensionSha256[file], hash, `${file}: browser source mismatch`);
  assert.equal(staticChecks.extensionSha256[file], hash, `${file}: static source mismatch`);
  hashes[file] = hash;
}
const testOutput = staticChecks.checks.find((check) => check.args.includes('--test')).stdout;
const result = { checkedAt: new Date().toISOString(), staticTimestamp: staticChecks.timestamp, browserStartedAt: browser.startedAt, browserFinishedAt: browser.finishedAt, mockTests: Number(testOutput.match(/tests (\d+)/)[1]), mockPass: Number(testOutput.match(/pass (\d+)/)[1]), realBrowserChecks: browser.checks.length, runtimeErrors: browser.runtimeErrors, result: 'passed', extensionSha256: hashes };
writeFileSync(new URL('data/source-verification.json', root), `${JSON.stringify(result, null, 2)}\n`);
console.log(`源码核对通过：${result.mockPass}/${result.mockTests}项模拟测试，${result.realBrowserChecks}组真实浏览器检查，扩展文件SHA256一致。`);
