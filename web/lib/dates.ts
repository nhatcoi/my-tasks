import type { CaptureSource, TaskPriority, TaskStatus } from '../../shared/types';
import { readStoredLocale, type Locale } from '../src/i18n';

function resolveLocale(locale?: Locale): Locale {
  return locale ?? readStoredLocale();
}

export function getTodayIsoDate(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function getNowLocalDateTime(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  const hh = get('hour') === '24' ? '00' : get('hour');
  return `${get('year')}-${get('month')}-${get('day')}T${hh}:${get('minute')}`;
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getDueBadgeInfo(
  dueAt: string | null,
  status?: TaskStatus,
  locale?: Locale
): { label: string; tone: 'overdue' | 'today' | 'upcoming' } | null {
  if (!dueAt) return null;
  const loc = resolveLocale(locale);
  const datePart = dueAt.slice(0, 10);
  const timePart = dueAt.length > 10 ? dueAt.slice(11, 16) : '';
  const today = getTodayIsoDate();
  const tomorrow = addDays(today, 1);

  const overdue =
    status !== 'done' &&
    (datePart < today ||
      (datePart === today && Boolean(timePart) && dueAt.slice(0, 16) < getNowLocalDateTime()));

  let dayLabel = '';
  if (datePart === today) {
    dayLabel = loc === 'vi' ? 'Hôm nay' : 'Today';
  } else if (datePart === tomorrow) {
    dayLabel = loc === 'vi' ? 'Ngày mai' : 'Tomorrow';
  } else if (datePart === addDays(today, -1)) {
    dayLabel = loc === 'vi' ? 'Hôm qua' : 'Yesterday';
  } else {
    const [y, m, d] = datePart.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    const intlLocale = loc === 'vi' ? 'vi-VN' : 'en-US';
    dayLabel = new Intl.DateTimeFormat(intlLocale, {
      weekday: 'short',
      month: loc === 'vi' ? '2-digit' : 'short',
      day: '2-digit',
      timeZone: 'UTC',
    }).format(dt);
  }

  const label = timePart ? `${dayLabel} ${timePart}` : dayLabel;
  if (overdue) return { label: `${loc === 'vi' ? 'Quá hạn' : 'Overdue'} · ${label}`, tone: 'overdue' };
  if (datePart === today) return { label, tone: 'today' };
  return { label, tone: 'upcoming' };
}

export function formatRelativeTime(iso: string, locale?: Locale): string {
  const loc = resolveLocale(locale);
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  const diffMin = Math.round((Date.now() - dt.getTime()) / 60_000);
  if (diffMin < 1) return loc === 'vi' ? 'Vừa xong' : 'Just now';
  if (diffMin < 60) return loc === 'vi' ? `${diffMin} phút trước` : `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return loc === 'vi' ? `${diffHr} giờ trước` : `${diffHr}h ago`;
  return new Intl.DateTimeFormat(loc === 'vi' ? 'vi-VN' : 'en-US', {
    day: '2-digit',
    month: loc === 'vi' ? '2-digit' : 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(dt);
}

export function formatTodayHeading(locale?: Locale): string {
  const loc = resolveLocale(locale);
  return new Intl.DateTimeFormat(loc === 'vi' ? 'vi-VN' : 'en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
}

export function getSourceMeta(
  locale?: Locale
): Record<CaptureSource, { label: string; badgeClass: string }> {
  const loc = resolveLocale(locale);
  return {
    telegram: { label: 'Telegram', badgeClass: 'badge--telegram' },
    notion: { label: 'Notion', badgeClass: 'badge--notion' },
    verbal: { label: loc === 'vi' ? 'Giao miệng' : 'Verbal', badgeClass: 'badge--verbal' },
    manual: { label: loc === 'vi' ? 'Ghi chú' : 'Manual', badgeClass: 'badge--manual' },
    mcp: { label: 'MCP Agent', badgeClass: 'badge--mcp' },
  };
}

export function getPriorityMeta(
  locale?: Locale
): Record<TaskPriority, { label: string; badgeClass: string }> {
  const loc = resolveLocale(locale);
  return {
    urgent: { label: loc === 'vi' ? 'Gấp' : 'Urgent', badgeClass: 'badge--urgent' },
    high: { label: loc === 'vi' ? 'Cao' : 'High', badgeClass: 'badge--high' },
    medium: { label: loc === 'vi' ? 'Trung bình' : 'Medium', badgeClass: 'badge--medium' },
    low: { label: loc === 'vi' ? 'Thấp' : 'Low', badgeClass: 'badge--low' },
  };
}

export function getStatusMeta(locale?: Locale): Record<TaskStatus, { label: string }> {
  const loc = resolveLocale(locale);
  return {
    todo: { label: loc === 'vi' ? 'Cần làm' : 'To do' },
    in_progress: { label: loc === 'vi' ? 'Đang làm' : 'In progress' },
    waiting: { label: loc === 'vi' ? 'Chờ phản hồi' : 'Waiting' },
    done: { label: loc === 'vi' ? 'Hoàn thành' : 'Done' },
  };
}

// Default English constants for backward-compatible imports
export const SOURCE_META = getSourceMeta('en');
export const PRIORITY_META = getPriorityMeta('en');
export const STATUS_META = getStatusMeta('en');

/**
 * Checks whether a keyboard event is part of active IME composition.
 */
export function isImeComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing || e.keyCode === 229);
}
