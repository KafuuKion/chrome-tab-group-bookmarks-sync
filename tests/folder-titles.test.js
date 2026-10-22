import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { baseTitle, formatFolderTitle, localDate, parseDatedFolderTitle } from '../extension/folder-titles.js';

test('folder names preserve the original group name and use a readable fallback only for an empty name', () => {
  assert.equal(baseTitle(''), '未命名标签组');
  assert.equal(baseTitle(undefined), '未命名标签组');
  assert.equal(baseTitle(null), '未命名标签组');
  for (const title of ['Research', ' 阅读📚 ', '多行\n标签组', '项目（最后同步：2026-10-21）']) assert.equal(baseTitle(title), title);
  assert.equal(formatFolderTitle('', '2026-10-22'), '未命名标签组（最后同步：2026-10-22）');
  assert.equal(formatFolderTitle('Research', '2026-10-22'), 'Research（最后同步：2026-10-22）');
});

test('parsing removes exactly one terminal suffix and round-trips a group name that already has the same suffix', () => {
  for (const title of ['Research', ' 阅读📚 ', '多行\n标签组', '项目（最后同步：2026-10-21）', '项目（最后同步：2026-10-22）', '（最后同步：2026-10-22）']) {
    assert.deepEqual(parseDatedFolderTitle(formatFolderTitle(title, '2026-10-22')), { title, date: '2026-10-22' });
  }
  assert.deepEqual(parseDatedFolderTitle('（最后同步：2026-10-22）'), { title: '', date: '2026-10-22' });
  assert.deepEqual(parseDatedFolderTitle(''), { title: '', date: null });
  assert.deepEqual(parseDatedFolderTitle('Research'), { title: 'Research', date: null });
});

test('calendar validation accepts Gregorian leap years and preserves invalid suffixes verbatim', () => {
  for (const date of ['0001-01-01', '0099-12-31', '2000-02-29', '2024-02-29', '2400-02-29', '2026-04-30', '2026-12-31', '9999-12-31']) {
    assert.deepEqual(parseDatedFolderTitle(formatFolderTitle('Group', date)), { title: 'Group', date });
  }
  for (const date of ['0000-01-01', '1900-02-29', '2025-02-29', '2100-02-29', '2026-04-31', '2026-11-31', '2026-00-01', '2026-13-01', '2026-10-00', '2026-10-32', '2026-1-02', '2026-10-2', '2026-10-22\n', '', null, undefined]) {
    const title = `Original（最后同步：${date}）`;
    assert.deepEqual(parseDatedFolderTitle(title), { title, date: null });
    assert.throws(() => formatFolderTitle('Group', date), RangeError);
  }
});

test('similar text, trailing whitespace and nonterminal dates are never treated as the generated suffix', () => {
  for (const title of ['Group(最后同步：2026-10-22)', 'Group（最后同步:2026-10-22）', 'Group（最后同步：２０２６-１０-２２）', 'Group（最后同步：2026-10-22） ', 'Group（最后同步：2026-10-22）\n', 'Group（最后同步：2026-10-22）\r\n', 'Group（最后同步：2026-10-22） suffix', '（最后同步：2026-10-22）Group']) {
    assert.deepEqual(parseDatedFolderTitle(title), { title, date: null });
  }
  const title = 'Group（最后同步：2026-10-22）（最后同步：2026-02-30）';
  assert.deepEqual(parseDatedFolderTitle(title), { title, date: null });
});

test('local date crosses local midnight, month and year boundaries without using a UTC date', () => {
  const beforeMidnight = new Date(2026, 9, 21, 23, 59, 59, 999).getTime();
  assert.equal(localDate(beforeMidnight), '2026-10-21');
  assert.equal(localDate(beforeMidnight + 1), '2026-10-22');
  assert.equal(localDate(new Date(2024, 1, 29, 23, 59, 59, 999)), '2024-02-29');
  assert.equal(localDate(new Date(2024, 1, 29, 23, 59, 59, 999).getTime() + 1), '2024-03-01');
  const beforeNewYear = new Date(2026, 11, 31, 23, 59, 59, 999).getTime();
  assert.equal(localDate(beforeNewYear), '2026-12-31');
  assert.equal(localDate(beforeNewYear + 1), '2027-01-01');
});

test('the same timestamp follows each machine timezone on opposite sides of the UTC date boundary', () => {
  const moduleUrl = new URL('../extension/folder-titles.js', import.meta.url).href;
  const source = `import { localDate } from ${JSON.stringify(moduleUrl)}; process.stdout.write(JSON.stringify([localDate(Date.parse('2026-10-21T17:30:00Z')), localDate(Date.parse('2026-10-22T05:30:00Z'))]));`;
  for (const [timeZone, expected] of [['UTC', ['2026-10-21', '2026-10-22']], ['Asia/Singapore', ['2026-10-22', '2026-10-22']], ['Pacific/Honolulu', ['2026-10-21', '2026-10-21']]]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { encoding: 'utf8', env: { ...process.env, TZ: timeZone } });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), expected, timeZone);
  }
});

test('local date supports padded early years and rejects invalid or unrepresentable years', () => {
  const early = new Date(0); early.setFullYear(99, 0, 2); early.setHours(12, 0, 0, 0);
  assert.equal(localDate(early), '0099-01-02');
  const yearZero = new Date(early); yearZero.setFullYear(0);
  const yearTenThousand = new Date(early); yearTenThousand.setFullYear(10000);
  for (const timestamp of [NaN, Infinity, -Infinity, undefined, 'invalid', yearZero, yearTenThousand]) assert.throws(() => localDate(timestamp), RangeError);
});
