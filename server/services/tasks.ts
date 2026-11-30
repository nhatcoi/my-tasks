import crypto from 'node:crypto';
import { getDb, safeJsonParse } from '../db.js';
import {
  addCalendarDays,
  extractDueDate,
  getDateStringInTz,
  isDueToday,
  isOverdue,
  normalizeDueAt,
} from '../lib/dates.js';
import { countPendingCaptures, getCapturesForTask, linkCapturesToTask } from './captures.js';
import { getInternalSettings } from './settings.js';
import type {
  DailyBrief,
  SourceLink,
  Subtask,
  Task,
  TaskPriority,
  TaskStatus,
} from '../../shared/types.js';

interface TaskRow {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_at: string | null;
  tags_json: string;
  subtasks_json: string;
  source_summary: string | null;
  source_links_json: string;
  notes: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
  subtasks?: Array<string | { id?: string; title: string; done?: boolean }>;
  sourceSummary?: string | null;
  sourceLinks?: SourceLink[];
  notes?: string;
  captureIds?: number[];
}

export interface UpdateTaskInput {
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
  subtasks?: Subtask[];
  sourceSummary?: string | null;
  sourceLinks?: SourceLink[];
  notes?: string;
}

const PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function normalizeSubtasks(
  raw?: Array<string | { id?: string; title: string; done?: boolean }>
): Subtask[] {
  if (!raw || !Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') {
        const title = item.trim();
        if (!title) return null;
        return { id: crypto.randomUUID().slice(0, 8), title, done: false };
      }
      const title = (item.title ?? '').trim();
      if (!title) return null;
      return {
        id: item.id || crypto.randomUUID().slice(0, 8),
        title,
        done: Boolean(item.done),
      };
    })
    .filter((s): s is Subtask => s !== null);
}

export function normalizeTags(tags?: string[]): string[] {
  if (!tags || !Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const clean = tag.trim().replace(/^#/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  return out;
}

function mapRow(row: TaskRow, includeCaptures = false): Task {
  const task: Task = {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    dueAt: row.due_at,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    subtasks: safeJsonParse<Subtask[]>(row.subtasks_json, []),
    sourceSummary: row.source_summary,
    sourceLinks: safeJsonParse<SourceLink[]>(row.source_links_json, []),
    notes: row.notes,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeCaptures) {
    task.linkedCaptures = getCapturesForTask(row.id);
  }
  return task;
}

export function sortTasksSmart(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    // Done items go last
    if (a.status === 'done' && b.status !== 'done') return 1;
    if (a.status !== 'done' && b.status === 'done') return -1;

    // Earlier due dates first (items with due date before items without)
    if (a.dueAt && !b.dueAt) return -1;
    if (!a.dueAt && b.dueAt) return 1;
    if (a.dueAt && b.dueAt && a.dueAt !== b.dueAt) {
      return a.dueAt.localeCompare(b.dueAt);
    }

    // Higher priority first
    const pDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pDiff !== 0) return pDiff;

    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function createTask(input: CreateTaskInput): Task {
  const db = getDb();
  const now = new Date().toISOString();
  const status: TaskStatus = input.status ?? 'todo';
  const priority: TaskPriority = input.priority ?? 'medium';
  const dueAt = normalizeDueAt(input.dueAt);
  const completedAt = status === 'done' ? now : null;

  const result = db
    .prepare(
      `INSERT INTO tasks
        (title, description, status, priority, due_at, tags_json, subtasks_json, source_summary, source_links_json, notes, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.title.trim(),
      (input.description ?? '').trim(),
      status,
      priority,
      dueAt,
      JSON.stringify(normalizeTags(input.tags)),
      JSON.stringify(normalizeSubtasks(input.subtasks)),
      input.sourceSummary?.trim() || null,
      JSON.stringify(input.sourceLinks ?? []),
      (input.notes ?? '').trim(),
      completedAt,
      now,
      now
    );

  const id = Number(result.lastInsertRowid);
  if (input.captureIds?.length) {
    linkCapturesToTask(id, input.captureIds);
  }

  return getTaskById(id, true)!;
}

export function getTaskById(id: number, includeCaptures = true): Task | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
  return row ? mapRow(row, includeCaptures) : null;
}

export function listTasks(filters?: {
  status?: TaskStatus | 'open' | 'all';
  priority?: TaskPriority | 'all';
  view?: 'today' | 'overdue' | 'upcoming' | 'all';
  tag?: string;
  source?: string;
  search?: string;
}): Task[] {
  const db = getDb();
  const tz = getInternalSettings().timezone;
  const rows = db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC').all() as unknown as TaskRow[];
  let tasks = rows.map((r) => mapRow(r, false));

  if (filters?.status && filters.status !== 'all') {
    if (filters.status === 'open') {
      tasks = tasks.filter((t) => t.status !== 'done');
    } else {
      tasks = tasks.filter((t) => t.status === filters.status);
    }
  }

  if (filters?.priority && filters.priority !== 'all') {
    tasks = tasks.filter((t) => t.priority === filters.priority);
  }

  if (filters?.tag) {
    const targetTag = filters.tag.toLowerCase();
    tasks = tasks.filter((t) => t.tags.some((tag) => tag.toLowerCase() === targetTag));
  }

  if (filters?.source && filters.source !== 'all') {
    tasks = tasks.filter((t) =>
      t.sourceLinks.some((link) => link.source === filters.source)
    );
  }

  if (filters?.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    tasks = tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.notes.toLowerCase().includes(q) ||
        t.tags.some((tag) => tag.toLowerCase().includes(q)) ||
        (t.sourceSummary ?? '').toLowerCase().includes(q)
    );
  }

  if (filters?.view === 'overdue') {
    tasks = tasks.filter((t) => t.status !== 'done' && isOverdue(t.dueAt, tz));
  } else if (filters?.view === 'today') {
    tasks = tasks.filter(
      (t) =>
        t.status !== 'done' &&
        (isOverdue(t.dueAt, tz) ||
          isDueToday(t.dueAt, tz) ||
          t.status === 'in_progress' ||
          t.priority === 'urgent')
    );
  } else if (filters?.view === 'upcoming') {
    tasks = tasks.filter((t) => t.status !== 'done');
  }

  return sortTasksSmart(tasks);
}

export function updateTask(id: number, patch: UpdateTaskInput): Task | null {
  const db = getDb();
  const existing = getTaskById(id, false);
  if (!existing) return null;

  const now = new Date().toISOString();
  const nextStatus = patch.status ?? existing.status;
  let completedAt = existing.completedAt;
  if (nextStatus === 'done' && existing.status !== 'done') {
    completedAt = now;
  } else if (nextStatus !== 'done' && existing.status === 'done') {
    completedAt = null;
  }

  const nextDueAt = patch.dueAt !== undefined ? normalizeDueAt(patch.dueAt) : existing.dueAt;

  db.prepare(
    `UPDATE tasks
     SET title = ?, description = ?, status = ?, priority = ?, due_at = ?,
         tags_json = ?, subtasks_json = ?, source_summary = ?, source_links_json = ?,
         notes = ?, completed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.title !== undefined ? patch.title.trim() : existing.title,
    patch.description !== undefined ? patch.description.trim() : existing.description,
    nextStatus,
    patch.priority ?? existing.priority,
    nextDueAt,
    JSON.stringify(patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags),
    JSON.stringify(patch.subtasks !== undefined ? normalizeSubtasks(patch.subtasks) : existing.subtasks),
    patch.sourceSummary !== undefined ? patch.sourceSummary : existing.sourceSummary,
    JSON.stringify(patch.sourceLinks !== undefined ? patch.sourceLinks : existing.sourceLinks),
    patch.notes !== undefined ? patch.notes : existing.notes,
    completedAt,
    now,
    id
  );

  return getTaskById(id, true);
}

export function deleteTask(id: number): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function buildDailyBrief(): DailyBrief {
  const settings = getInternalSettings();
  const tz = settings.timezone;
  const now = new Date();
  const todayDate = getDateStringInTz(now, tz);
  const in3Days = addCalendarDays(todayDate, 3);

  const allTasks = listTasks({ status: 'all' });
  const openTasks = allTasks.filter((t) => t.status !== 'done');

  const overdue = sortTasksSmart(openTasks.filter((t) => isOverdue(t.dueAt, tz, now)));
  const overdueIds = new Set(overdue.map((t) => t.id));

  const dueToday = sortTasksSmart(
    openTasks.filter((t) => !overdueIds.has(t.id) && isDueToday(t.dueAt, tz, now))
  );
  const dueTodayIds = new Set(dueToday.map((t) => t.id));

  const upcomingSoon = sortTasksSmart(
    openTasks.filter((t) => {
      if (overdueIds.has(t.id) || dueTodayIds.has(t.id)) return false;
      const d = extractDueDate(t.dueAt);
      return Boolean(d && d > todayDate && d <= in3Days);
    })
  );

  const inProgress = sortTasksSmart(
    openTasks.filter(
      (t) => t.status === 'in_progress' && !overdueIds.has(t.id) && !dueTodayIds.has(t.id)
    )
  );

  const completedToday = allTasks.filter((t) => {
    if (t.status !== 'done' || !t.completedAt) return false;
    return getDateStringInTz(new Date(t.completedAt), tz) === todayDate;
  });

  const db = getDb();
  const pendingProposals = (
    db.prepare("SELECT COUNT(*) as cnt FROM proposals WHERE status = 'pending'").get() as {
      cnt: number;
    }
  ).cnt;

  return {
    generatedAt: now.toISOString(),
    timezone: tz,
    todayDate,
    counts: {
      overdue: overdue.length,
      dueToday: dueToday.length,
      inProgress: openTasks.filter((t) => t.status === 'in_progress').length,
      completedToday: completedToday.length,
      pendingInbox: countPendingCaptures(),
      pendingProposals,
      totalOpen: openTasks.length,
    },
    overdue,
    dueToday,
    upcomingSoon,
    inProgress,
    completedToday,
  };
}
