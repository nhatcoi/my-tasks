import React, { useEffect, useId, useMemo, useState } from 'react';
import { ExternalLink, Plus, Save, Trash2, X } from 'lucide-react';
import type { Subtask, Task, TaskPriority, TaskStatus } from '../../shared/types';
import { api } from '../lib/api';
import {
  addDays,
  formatRelativeTime,
  getPriorityMeta,
  getSourceMeta,
  getStatusMeta,
  getTodayIsoDate,
  isImeComposing,
} from '../lib/dates';
import { useI18n } from '../src/i18n';
import { resolveApiUrl } from '../src/lib/daemon';
import { ModalDialog } from './ModalDialog';

interface TaskDetailModalProps {
  taskId: number | null;
  onClose: () => void;
  onUpdated: (msg: string) => void;
}

export function TaskDetailModal({ taskId, onClose, onUpdated }: TaskDetailModalProps) {
  const { locale, t } = useI18n();
  const statusMeta = useMemo(() => getStatusMeta(locale), [locale]);
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);

  const [task, setTask] = useState<Task | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [priority, setPriority] = useState<TaskPriority>('medium');
  const [dueAt, setDueAt] = useState('');
  const [tagsRaw, setTagsRaw] = useState('');
  const [notes, setNotes] = useState('');
  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const [newSubtask, setNewSubtask] = useState('');

  const titleId = useId();
  const statusId = useId();
  const prioId = useId();
  const dueId = useId();
  const descId = useId();
  const notesId = useId();
  const tagsId = useId();
  const subInputId = useId();

  useEffect(() => {
    if (!taskId) {
      setTask(null);
      return;
    }
    setLoading(true);
    api
      .getTask(taskId)
      .then(({ task: loaded }) => {
        setTask(loaded);
        setTitle(loaded.title);
        setDescription(loaded.description);
        setStatus(loaded.status);
        setPriority(loaded.priority);
        setDueAt(loaded.dueAt ? (loaded.dueAt.length === 10 ? `${loaded.dueAt}T18:00` : loaded.dueAt.slice(0, 16)) : '');
        setTagsRaw(loaded.tags.join(', '));
        setNotes(loaded.notes);
        setSubtasks(loaded.subtasks);
      })
      .finally(() => setLoading(false));
  }, [taskId]);

  const handleAddSubtask = () => {
    const clean = newSubtask.trim();
    if (!clean) return;
    setSubtasks((prev) => [
      ...prev,
      { id: Math.random().toString(36).slice(2, 10), title: clean, done: false },
    ]);
    setNewSubtask('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!task || !title.trim()) return;
    setSaving(true);
    try {
      await api.updateTask(task.id, {
        title: title.trim(),
        description,
        status,
        priority,
        dueAt: dueAt || null,
        tags: tagsRaw
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        subtasks,
        notes,
      });
      onUpdated(t('detail.updatedToast', { id: task.id }));
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    if (!window.confirm(t('detail.deleteConfirm', { id: task.id }))) return;
    await api.deleteTask(task.id);
    onUpdated(t('detail.deletedToast', { id: task.id }));
    onClose();
  };

  const today = getTodayIsoDate();

  return (
    <ModalDialog
      open={taskId !== null}
      onClose={onClose}
      wide
      title={task ? t('detail.title', { id: task.id }) : t('detail.defaultTitle')}
      footer={
        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
          <button type="button" className="btn btn--danger" onClick={handleDelete} disabled={!task}>
            <Trash2 size={14} aria-hidden="true" />
            {t('detail.deleteBtn')}
          </button>
          <div style={{ display: 'flex', gap: '0.45rem' }}>
            <button type="button" className="btn btn--ghost" onClick={onClose}>
              {t('common.close')}
            </button>
            <button
              type="submit"
              form="task-detail-form"
              className="btn btn--primary"
              disabled={saving || !task}
            >
              <Save size={14} aria-hidden="true" />
              {saving ? t('common.saving') : t('detail.saveChanges')}
            </button>
          </div>
        </div>
      }
    >
      {loading || !task ? (
        <p style={{ color: 'var(--text-muted)' }}>{t('detail.loading')}</p>
      ) : (
        <form id="task-detail-form" className="form-stack" onSubmit={handleSave}>
          <div>
            <label htmlFor={titleId}>{t('quick.taskTitle')}</label>
            <input
              id={titleId}
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="form-row-2">
            <div>
              <label htmlFor={statusId}>{t('detail.status')}</label>
              <select
                id={statusId}
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
              >
                {(['todo', 'in_progress', 'waiting', 'done'] as TaskStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {statusMeta[st].label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={prioId}>{t('detail.priority')}</label>
              <select
                id={prioId}
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
              >
                {(['urgent', 'high', 'medium', 'low'] as TaskPriority[]).map((p) => (
                  <option key={p} value={p}>
                    {priorityMeta[p].label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-row-2">
            <div>
              <label htmlFor={dueId}>{t('detail.dueAt')}</label>
              <input
                id={dueId}
                type="datetime-local"
                value={dueAt}
                onChange={(e) => setDueAt(e.target.value)}
              />
              <div className="pill-group" style={{ marginTop: '0.35rem' }}>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setDueAt(`${today}T18:00`)}
                >
                  {t('detail.todayAt18')}
                </button>
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setDueAt(`${addDays(today, 1)}T18:00`)}
                >
                  {t('detail.tomorrowAt18')}
                </button>
                {dueAt && (
                  <button type="button" className="pill-btn" onClick={() => setDueAt('')}>
                    {t('detail.clearDue')}
                  </button>
                )}
              </div>
            </div>

            <div>
              <label htmlFor={tagsId}>{t('detail.tags')}</label>
              <input
                id={tagsId}
                type="text"
                placeholder="backend, sprint-12"
                value={tagsRaw}
                onChange={(e) => setTagsRaw(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label htmlFor={descId}>{t('detail.description')}</label>
            <textarea
              id={descId}
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          {/* Subtasks Checklist */}
          <div>
            <label htmlFor={subInputId}>
              {t('detail.subtasks', {
                done: subtasks.filter((s) => s.done).length,
                total: subtasks.length,
              })}
            </label>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', marginBottom: '0.45rem' }}>
              {subtasks.map((sub) => (
                <div
                  key={sub.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.35rem 0.55rem',
                    borderRadius: '6px',
                    background: 'var(--bg-subtle)',
                  }}
                >
                  <input
                    id={`sub-${sub.id}`}
                    type="checkbox"
                    checked={sub.done}
                    onChange={() =>
                      setSubtasks((prev) =>
                        prev.map((s) => (s.id === sub.id ? { ...s, done: !s.done } : s))
                      )
                    }
                    style={{ width: 17, height: 17, cursor: 'pointer' }}
                  />
                  <label
                    htmlFor={`sub-${sub.id}`}
                    style={{
                      margin: 0,
                      flex: 1,
                      fontWeight: 450,
                      color: sub.done ? 'var(--text-muted)' : 'var(--text-primary)',
                      textDecoration: sub.done ? 'line-through' : 'none',
                      cursor: 'pointer',
                    }}
                  >
                    {sub.title}
                  </label>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setSubtasks((prev) => prev.filter((s) => s.id !== sub.id))}
                    aria-label={t('detail.removeSubtask', { title: sub.title })}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '0.4rem' }}>
              <input
                id={subInputId}
                type="text"
                placeholder={t('detail.addSubtaskPlaceholder')}
                value={newSubtask}
                onChange={(e) => setNewSubtask(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isImeComposing(e)) {
                    e.preventDefault();
                    handleAddSubtask();
                  }
                }}
              />
              <button type="button" className="btn" onClick={handleAddSubtask}>
                <Plus size={14} aria-hidden="true" />
                {t('common.add')}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor={notesId}>{t('detail.notes')}</label>
            <textarea
              id={notesId}
              rows={2}
              placeholder={t('detail.notesPlaceholder')}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {/* Linked Source Provenance (Telegram / Notion / Voice / Verbal) */}
          {task.linkedCaptures && task.linkedCaptures.length > 0 && (
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: '0.85rem' }}>
              <h3 style={{ margin: '0 0 0.5rem', fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                {t('detail.sources')} ({task.linkedCaptures.length})
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {task.linkedCaptures.map((cap) => (
                  <div key={cap.id} className="capture-card">
                    <div className="capture-top">
                      <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                        <span className={`badge ${sourceMeta[cap.source].badgeClass}`}>
                          {sourceMeta[cap.source].label}
                        </span>
                        {cap.sender && <strong style={{ fontSize: '0.8rem' }}>{cap.sender}</strong>}
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                        {formatRelativeTime(cap.createdAt, locale)}
                      </span>
                    </div>
                    <p className="capture-text" style={{ fontSize: '0.84rem' }}>
                      {cap.content}
                    </p>
                    {cap.mediaPath && (cap.mediaType === 'voice' || cap.mediaType === 'audio') && (
                      <audio controls src={resolveApiUrl(cap.mediaPath)} style={{ width: '100%', height: '34px' }} />
                    )}
                    {cap.sourceUrl && (
                      <a
                        href={cap.sourceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn--ghost btn--sm"
                        style={{ alignSelf: 'flex-start' }}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        {t('detail.openSource')}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </form>
      )}
    </ModalDialog>
  );
}
