export const DEFAULT_TIMEZONE = process.env.TZ || 'Asia/Ho_Chi_Minh';

/**
 * Returns YYYY-MM-DD in the given IANA timezone.
 */
export function getDateStringInTz(date: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Returns "YYYY-MM-DDTHH:mm" in the given IANA timezone.
 */
export function getDateTimeStringInTz(date: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hour}:${get('minute')}`;
}

/**
 * Returns "HH:mm" in the given IANA timezone.
 */
export function getTimeHMInTz(date: Date = new Date(), timeZone: string = DEFAULT_TIMEZONE): string {
  return getDateTimeStringInTz(date, timeZone).slice(11, 16);
}

/**
 * Extracts YYYY-MM-DD from a stored dueAt ("YYYY-MM-DD" or "YYYY-MM-DDTHH:mm...").
 */
export function extractDueDate(dueAt: string | null | undefined): string | null {
  if (!dueAt) return null;
  const match = dueAt.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

/**
 * Normalizes a user/AI-provided due date string into either "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm".
 */
export function normalizeDueAt(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const dateTimeMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})/);
  if (dateTimeMatch) {
    return `${dateTimeMatch[1]}T${dateTimeMatch[2]}`;
  }
  const dateOnlyMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnlyMatch) {
    return dateOnlyMatch[1];
  }
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return getDateTimeStringInTz(parsed);
  }
  return null;
}

/**
 * Adds N calendar days to a YYYY-MM-DD date string safely (timezone-independent).
 */
export function addCalendarDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Checks whether a dueAt string is strictly overdue relative to "now" in the given timezone.
 */
export function isOverdue(dueAt: string | null, timeZone: string = DEFAULT_TIMEZONE, now: Date = new Date()): boolean {
  if (!dueAt) return false;
  const today = getDateStringInTz(now, timeZone);
  const dueDate = extractDueDate(dueAt);
  if (!dueDate) return false;

  if (dueDate < today) return true;
  if (dueDate > today) return false;

  // Same day: only overdue if an explicit time was set and has passed
  if (dueAt.length > 10) {
    const nowDt = getDateTimeStringInTz(now, timeZone);
    return dueAt.slice(0, 16) < nowDt;
  }
  return false;
}

/**
 * Checks whether a dueAt string falls on today (and is not yet overdue by time, or is due today).
 */
export function isDueToday(dueAt: string | null, timeZone: string = DEFAULT_TIMEZONE, now: Date = new Date()): boolean {
  const dueDate = extractDueDate(dueAt);
  if (!dueDate) return false;
  return dueDate === getDateStringInTz(now, timeZone);
}

/**
 * Returns human-friendly Vietnamese context string of current date/weekday for LLM prompts.
 */
export function getVietnameseNowContext(timeZone: string = DEFAULT_TIMEZONE, now: Date = new Date()): string {
  const weekday = new Intl.DateTimeFormat('vi-VN', { timeZone, weekday: 'long' }).format(now);
  const dt = getDateTimeStringInTz(now, timeZone);
  return `${weekday}, ${dt} (${timeZone})`;
}
