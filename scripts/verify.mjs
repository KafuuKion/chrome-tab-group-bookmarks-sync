import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const data = new URL('../data/', import.meta.url);
mkdirSync(data, { recursive: true });
const report = { timestamp: new Date().toISOString(), node: process.version, checks: [], extensionSha256: {} };
for (const file of readdirSync(new URL('../extension/', import.meta.url))) report.extensionSha256[file] = createHash('sha256').update(readFileSync(new URL(`../extension/${file}`, import.meta.url))).digest('hex');
const testFiles = readdirSync(new URL('../tests/', import.meta.url)).filter((file) => file.endsWith('.test.js')).map((file) => `tests/${file}`);
for (const args of [['scripts/check.mjs'], ['--test', ...testFiles]]) {
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  report.checks.push({ args, exitCode: result.status, stdout: result.stdout, stderr: result.stderr, error: result.error ? String(result.error) : undefined });
  process.stdout.write(result.stdout || '');
  process.stderr.write(result.stderr || '');
  if (result.status !== 0) process.exitCode = 1;
}
report.result = process.exitCode ? 'failed' : 'passed';
writeFileSync(new URL('static-tests.json', data), `${JSON.stringify(report, null, 2)}\n`);
