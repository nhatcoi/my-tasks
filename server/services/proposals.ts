import { getDb, safeJsonParse } from '../db.js';
import { normalizeDueAt } from '../lib/dates.js';
import {
  getCapturesByIds,
  linkCapturesToTask,
  setCapturesStatus,
} from './captures.js';
import {
  createTask,
  getTaskById,
  normalizeSubtasks,
  normalizeTags,
  updateTask,
} from './tasks.js';
import type {
  Capture,
  Proposal,
  ProposalAction,
  ProposalStatus,
  SourceLink,
  Subtask,
  Task,
  TaskPriority,
} from '../../shared/types.js';

interface ProposalRow {
  id: number;
  action: ProposalAction;
  target_task_id: number | null;
  title: string;
  description: string;
  priority: TaskPriority;
  due_at: string | null;
  tags_json: string;
  subtasks_json: string;
  reasoning: string;
  capture_ids_json: string;
  confidence: number;
  status: ProposalStatus;
  created_by: 'ai' | 'mcp';
  created_at: string;
  updated_at: string;
}

export interface CreateProposalInput {
  action?: ProposalAction;
  targetTaskId?: number | null;
  title: string;
  description?: string;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
  subtasks?: Array<string | { id?: string; title: string; done?: boolean }>;
  reasoning?: string;
  captureIds?: number[];
  confidence?: number;
  createdBy?: 'ai' | 'mcp';
}

function mapRow(row: ProposalRow): Proposal {
  const captureIds = safeJsonParse<number[]>(row.capture_ids_json, []);
  const targetTask = row.target_task_id ? getTaskById(row.target_task_id, false) : null;
  return {
    id: row.id,
    action: row.action,
    targetTaskId: row.target_task_id,
    targetTaskTitle: targetTask?.title ?? null,
    title: row.title,
    description: row.description,
    priority: row.priority,
    dueAt: row.due_at,
    tags: safeJsonParse<string[]>(row.tags_json, []),
    subtasks: safeJsonParse<Subtask[]>(row.subtasks_json, []),
    reasoning: row.reasoning,
    captureIds,
    captures: getCapturesByIds(captureIds),
    confidence: row.confidence,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildSourceInfoFromCaptures(captures: Capture[]): {
  summary: string | null;
  links: SourceLink[];
} {
  if (!captures.length) return { summary: null, links: [] };

  const sourceLabels: Record<string, string> = {
    telegram: 'Telegram',
    notion: 'Notion',
    verbal: 'Verbal',
    manual: 'Manual',
    mcp: 'MCP',
  };

  const parts = new Set<string>();
  const links: SourceLink[] = [];

  for (const cap of captures) {
    const base = sourceLabels[cap.source] ?? cap.source;
    const label = cap.sender ? `${base} (${cap.sender})` : base;
    parts.add(label);

    const text = (cap.transcript || cap.content).trim();
    links.push({
      label,
      url: cap.sourceUrl ?? undefined,
      source: cap.source,
      captureId: cap.id,
      excerpt: text.length > 140 ? `${text.slice(0, 140)}…` : text,
    });
  }

  return {
    summary: Array.from(parts).join(' + '),
    links,
  };
}

export function createProposal(input: CreateProposalInput): Proposal {
  const db = getDb();
  const now = new Date().toISOString();
  const captureIds = Array.from(new Set((input.captureIds ?? []).filter((n) => Number.isInteger(n))));
  const action: ProposalAction =
    input.action === 'merge' && input.targetTaskId ? 'merge' : 'create';

  const result = db
    .prepare(
      `INSERT INTO proposals
        (action, target_task_id, title, description, priority, due_at, tags_json, subtasks_json, reasoning, capture_ids_json, confidence, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
    )
    .run(
      action,
      action === 'merge' ? input.targetTaskId ?? null : null,
      input.title.trim(),
      (input.description ?? '').trim(),
      input.priority ?? 'medium',
      normalizeDueAt(input.dueAt),
      JSON.stringify(normalizeTags(input.tags)),
      JSON.stringify(normalizeSubtasks(input.subtasks)),
      (input.reasoning ?? '').trim(),
      JSON.stringify(captureIds),
      typeof input.confidence === 'number' ? Math.max(0, Math.min(1, input.confidence)) : 0.85,
      input.createdBy ?? 'ai',
      now,
      now
    );

  if (captureIds.length) {
    setCapturesStatus(captureIds, 'proposed');
  }

  return getProposalById(Number(result.lastInsertRowid))!;
}

export function getProposalById(id: number): Proposal | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM proposals WHERE id = ?').get(id) as ProposalRow | undefined;
  return row ? mapRow(row) : null;
}

export function listProposals(status: ProposalStatus | 'all' = 'pending'): Proposal[] {
  const db = getDb();
  const rows =
    status === 'all'
      ? (db.prepare('SELECT * FROM proposals ORDER BY created_at DESC').all() as unknown as ProposalRow[])
      : (db
          .prepare('SELECT * FROM proposals WHERE status = ? ORDER BY created_at DESC')
          .all(status) as unknown as ProposalRow[]);
  return rows.map(mapRow);
}

export function updateProposal(
  id: number,
  patch: Partial<{
    action: ProposalAction;
    targetTaskId: number | null;
    title: string;
    description: string;
    priority: TaskPriority;
    dueAt: string | null;
    tags: string[];
    subtasks: Subtask[];
    reasoning: string;
  }>
): Proposal | null {
  const db = getDb();
  const existing = getProposalById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE proposals
     SET action = ?, target_task_id = ?, title = ?, description = ?, priority = ?, due_at = ?,
         tags_json = ?, subtasks_json = ?, reasoning = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.action ?? existing.action,
    patch.targetTaskId !== undefined ? patch.targetTaskId : existing.targetTaskId,
    patch.title !== undefined ? patch.title.trim() : existing.title,
    patch.description !== undefined ? patch.description.trim() : existing.description,
    patch.priority ?? existing.priority,
    patch.dueAt !== undefined ? normalizeDueAt(patch.dueAt) : existing.dueAt,
    JSON.stringify(patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags),
    JSON.stringify(patch.subtasks !== undefined ? normalizeSubtasks(patch.subtasks) : existing.subtasks),
    patch.reasoning !== undefined ? patch.reasoning : existing.reasoning,
    now,
    id
  );

  return getProposalById(id);
}

export function approveProposal(
  id: number,
  overrides?: Partial<{
    title: string;
    description: string;
    priority: TaskPriority;
    dueAt: string | null;
    tags: string[];
    subtasks: Subtask[];
  }>
): { proposal: Proposal; task: Task } | null {
  const proposal = overrides ? updateProposal(id, overrides) : getProposalById(id);
  if (!proposal || proposal.status !== 'pending') return null;

  const captures = getCapturesByIds(proposal.captureIds);
  const { summary, links } = buildSourceInfoFromCaptures(captures);

  let task: Task;

  if (proposal.action === 'merge' && proposal.targetTaskId) {
    const existing = getTaskById(proposal.targetTaskId, true);
    if (existing) {
      const mergedDesc = proposal.description
        ? existing.description
          ? `${existing.description}\n\n---\nUpdate:\n${proposal.description}`
          : proposal.description
        : existing.description;

      const existingSubtaskTitles = new Set(existing.subtasks.map((s) => s.title.toLowerCase()));
      const extraSubtasks = proposal.subtasks.filter(
        (s) => !existingSubtaskTitles.has(s.title.toLowerCase())
      );

      const existingLinkCaptureIds = new Set(
        existing.sourceLinks.map((l) => l.captureId).filter((c): c is number => typeof c === 'number')
      );
      const extraLinks = links.filter(
        (l) => !l.captureId || !existingLinkCaptureIds.has(l.captureId)
      );

      const mergedSummaryParts = new Set(
        [existing.sourceSummary, summary]
          .filter(Boolean)
          .flatMap((s) => s!.split(' + ').map((p) => p.trim()))
      );

      task = updateTask(existing.id, {
        title: proposal.title || existing.title,
        description: mergedDesc,
        priority: proposal.priority,
        dueAt: proposal.dueAt ?? existing.dueAt,
        tags: [...existing.tags, ...proposal.tags],
        subtasks: [...existing.subtasks, ...extraSubtasks],
        sourceSummary: Array.from(mergedSummaryParts).join(' + ') || existing.sourceSummary,
        sourceLinks: [...existing.sourceLinks, ...extraLinks],
      })!;

      if (proposal.captureIds.length) {
        linkCapturesToTask(existing.id, proposal.captureIds);
      }
    } else {
      task = createTask({
        title: proposal.title,
        description: proposal.description,
        priority: proposal.priority,
        dueAt: proposal.dueAt,
        tags: proposal.tags,
        subtasks: proposal.subtasks,
        sourceSummary: summary,
        sourceLinks: links,
        captureIds: proposal.captureIds,
      });
    }
  } else {
    task = createTask({
      title: proposal.title,
      description: proposal.description,
      priority: proposal.priority,
      dueAt: proposal.dueAt,
      tags: proposal.tags,
      subtasks: proposal.subtasks,
      sourceSummary: summary,
      sourceLinks: links,
      captureIds: proposal.captureIds,
    });
  }

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("UPDATE proposals SET status = 'approved', updated_at = ? WHERE id = ?").run(now, id);

  if (proposal.captureIds.length) {
    setCapturesStatus(proposal.captureIds, 'processed');
  }

  return {
    proposal: getProposalById(id)!,
    task: getTaskById(task.id, true)!,
  };
}

export function dismissProposal(id: number, archiveCaptures = false): Proposal | null {
  const proposal = getProposalById(id);
  if (!proposal) return null;

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare("UPDATE proposals SET status = 'dismissed', updated_at = ? WHERE id = ?").run(now, id);

  if (proposal.captureIds.length) {
    // Only reset/archive captures not referenced by another pending proposal
    const otherPending = listProposals('pending').filter((p) => p.id !== id);
    const stillReferenced = new Set(otherPending.flatMap((p) => p.captureIds));
    const affected = proposal.captureIds.filter((cid) => !stillReferenced.has(cid));
    if (affected.length) {
      setCapturesStatus(affected, archiveCaptures ? 'archived' : 'pending');
    }
  }

  return getProposalById(id);
}
