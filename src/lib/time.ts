import { fmt, t } from "@/lib/strings";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** 本地时区的第几天，用于判断“今天”“昨天”。 */
function localDay(date: Date): number {
  return Math.floor((date.getTime() - date.getTimezoneOffset() * MINUTE) / DAY);
}

/**
 * 应用上次出现的时间（自 1970 年起的毫秒数）：刚刚、5 分钟前、3 小时前（同一天内）、昨天、
 * 10 月 20 日，不是今年的带上年份。
 */
export function formatLastSeen(ms: number, now = Date.now()): string {
  const diff = now - ms;
  if (diff < MINUTE) return t.time.justNow;
  if (diff < 60 * MINUTE) return fmt(t.time.minutesAgo, { count: Math.floor(diff / MINUTE) });
  const date = new Date(ms);
  const today = new Date(now);
  const days = localDay(today) - localDay(date);
  if (days === 0) return fmt(t.time.hoursAgo, { count: Math.floor(diff / (60 * MINUTE)) });
  if (days === 1) return t.time.yesterday;
  const parts = { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  return fmt(date.getFullYear() === today.getFullYear() ? t.time.date : t.time.fullDate, parts);
}
