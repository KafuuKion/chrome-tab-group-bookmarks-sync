export const baseTitle = (title) => title || '未命名标签组';

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

export function localDate(timestamp) {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  if (!Number.isFinite(date.getTime()) || year < 1 || year > 9999) throw new RangeError('同步时间必须对应0001至9999年的有效日期。');
  return `${String(year).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function formatFolderTitle(title, date) {
  if (!isCalendarDate(date)) throw new RangeError('最后同步日期必须是有效的YYYY-MM-DD公历日期。');
  return `${baseTitle(title)}（最后同步：${date}）`;
}

export function parseDatedFolderTitle(title) {
  if (typeof title !== 'string') throw new TypeError('书签目录名称必须为字符串。');
  const match = /（最后同步：([0-9]{4}-[0-9]{2}-[0-9]{2})）$/.exec(title);
  if (!match || match.index + match[0].length !== title.length || !isCalendarDate(match[1])) return { title, date: null };
  return { title: title.slice(0, match.index), date: match[1] };
}
