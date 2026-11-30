import { getDb, safeJsonParse } from '../db.js';
import type { Capture, CaptureSource, CaptureStatus, MediaType } from '../../shared/types.js';

interface CaptureRow {
  id: number;
  source: CaptureSource;
  external_id: string | null;
  sender: string | null;
  content: string;
  source_url: string | null;
  media_path: string | null;
  media_type: MediaType | null;
  transcript: string | null;
  metadata_json: string;
  status: CaptureStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateCaptureInput {
  source: CaptureSource;
  content: string;
  externalId?: string | null;
  sender?: string | null;
  sourceUrl?: string | null;
  mediaPath?: string | null;
  mediaType?: MediaType | null;
  transcript?: string | null;
  metadata?: Record<string, unknown>;
}

function mapRow(row: CaptureRow): Capture {
  return {
    id: row.id,
    source: row.source,
    externalId: row.external_id,
    sender: row.sender,
    content: row.content,
    sourceUrl: row.source_url,
    mediaPath: row.media_path,
    mediaType: row.media_type,
    transcript: row.transcript,
    metadata: safeJsonParse<Record<string, unknown>>(row.metadata_json, {}),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createCapture(input: CreateCaptureInput): { capture: Capture; created: boolean } {
  const db = getDb();
  const now = new Date().toISOString();

  if (input.externalId) {
    const existing = db
      .prepare('SELECT * FROM captures WHERE external_id = ?')
      .get(input.externalId) as CaptureRow | undefined;
    if (existing) {
      return { capture: mapRow(existing), created: false };
    }
  }

  const content = input.content.trim();
  const result = db
    .prepare(
      `INSERT INTO captures
        (source, external_id, sender, content, source_url, media_path, media_type, transcript, metadata_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
    )
    .run(
      input.source,
      input.externalId ?? null,
      input.sender?.trim() || null,
      content,
      input.sourceUrl?.trim() || null,
      input.mediaPath ?? null,
      input.mediaType ?? null,
      input.transcript?.trim() || null,
      JSON.stringify(input.metadata ?? {}),
      now,
      now
    );

  const createdRow = db
    .prepare('SELECT * FROM captures WHERE id = ?')
    .get(Number(result.lastInsertRowid)) as unknown as CaptureRow;

  return { capture: mapRow(createdRow), created: true };
}

export function getCaptureById(id: number): Capture | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM captures WHERE id = ?').get(id) as CaptureRow | undefined;
  return row ? mapRow(row) : null;
}

export function getCapturesByIds(ids: number[]): Capture[] {
  if (!ids.length) return [];
  const db = getDb();
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT * FROM captures WHERE id IN (${placeholders}) ORDER BY created_at ASC`)
    .all(...ids) as unknown as CaptureRow[];
  return rows.map(mapRow);
}

export function listCaptures(filters?: {
  status?: CaptureStatus | 'all';
  source?: CaptureSource | 'all';
  limit?: number;
}): Capture[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (filters?.status && filters.status !== 'all') {
    clauses.push('status = ?');
    params.push(filters.status);
  }
  if (filters?.source && filters.source !== 'all') {
    clauses.push('source = ?');
    params.push(filters.source);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const limit = filters?.limit ?? 100;
  params.push(limit);

  const rows = db
    .prepare(`SELECT * FROM captures ${where} ORDER BY created_at DESC LIMIT ?`)
    .all(...params) as unknown as CaptureRow[];

  return rows.map(mapRow);
}

export function updateCapture(
  id: number,
  patch: Partial<{
    content: string;
    sender: string | null;
    transcript: string | null;
    status: CaptureStatus;
    sourceUrl: string | null;
  }>
): Capture | null {
  const db = getDb();
  const existing = getCaptureById(id);
  if (!existing) return null;

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE captures
     SET content = ?, sender = ?, transcript = ?, status = ?, source_url = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.content !== undefined ? patch.content.trim() : existing.content,
    patch.sender !== undefined ? patch.sender : existing.sender,
    patch.transcript !== undefined ? patch.transcript : existing.transcript,
    patch.status !== undefined ? patch.status : existing.status,
    patch.sourceUrl !== undefined ? patch.sourceUrl : existing.sourceUrl,
    now,
    id
  );

  return getCaptureById(id);
}

export function setCapturesStatus(ids: number[], status: CaptureStatus): void {
  if (!ids.length) return;
  const db = getDb();
  const now = new Date().toISOString();
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(`UPDATE captures SET status = ?, updated_at = ? WHERE id IN (${placeholders})`).run(
    status,
    now,
    ...ids
  );
}

export function deleteCapture(id: number): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM captures WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function countPendingCaptures(): number {
  const db = getDb();
  const row = db
    .prepare("SELECT COUNT(*) as cnt FROM captures WHERE status = 'pending'")
    .get() as { cnt: number };
  return row.cnt;
}

export function getCapturesForTask(taskId: number): Capture[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.* FROM captures c
       INNER JOIN task_captures tc ON tc.capture_id = c.id
       WHERE tc.task_id = ?
       ORDER BY c.created_at ASC`
    )
    .all(taskId) as unknown as CaptureRow[];
  return rows.map(mapRow);
}

export function linkCapturesToTask(taskId: number, captureIds: number[]): void {
  if (!captureIds.length) return;
  const db = getDb();
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO task_captures (task_id, capture_id) VALUES (?, ?)'
  );
  for (const captureId of captureIds) {
    stmt.run(taskId, captureId);
  }
}
