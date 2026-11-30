import React, { useMemo } from 'react';
import { Calendar, CheckSquare, ExternalLink, MessageSquare } from 'lucide-react';
import type { Task } from '../../shared/types';
import { getDueBadgeInfo, getPriorityMeta, getSourceMeta, getStatusMeta } from '../lib/dates';
import { useI18n } from '../src/i18n';

interface TaskRowProps {
  task: Task;
  onToggleDone: (task: Task) => void;
  onOpen: (task: Task) => void;
}

export function TaskRow({ task, onToggleDone, onOpen }: TaskRowProps) {
  const { locale, t } = useI18n();
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const statusMeta = useMemo(() => getStatusMeta(locale), [locale]);
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);

  const due = getDueBadgeInfo(task.dueAt, task.status, locale);
  const doneCount = task.subtasks.filter((s) => s.done).length;
  const totalSubs = task.subtasks.length;
  const primarySource = task.sourceLinks[0]?.source;
  const isDone = task.status === 'done';

  return (
    <li
      className={`task-row${due?.tone === 'overdue' ? ' task-row--overdue' : ''}${
        isDone ? ' task-row--done' : ''
      }`}
    >
      <input
        type="checkbox"
        className="task-check"
        checked={isDone}
        onChange={() => onToggleDone(task)}
        aria-label={
          isDone
            ? t('taskRow.toggleUndone', { title: task.title })
            : t('taskRow.toggleDone', { title: task.title })
        }
      />

      <button type="button" className="task-main-btn" onClick={() => onOpen(task)}>
        <div className="task-title">
          <span className="task-id">#{task.id}</span>
          <span>{task.title}</span>
        </div>

        {task.description && <div className="task-excerpt">{task.description}</div>}

        <div className="task-meta">
          {due && (
            <span className={`badge badge--${due.tone}`}>
              <Calendar size={12} aria-hidden="true" />
              {due.label}
            </span>
          )}

          <span className={`badge ${priorityMeta[task.priority].badgeClass}`}>
            {priorityMeta[task.priority].label}
          </span>

          {task.status === 'in_progress' && (
            <span className="badge badge--mcp">{statusMeta.in_progress.label}</span>
          )}
          {task.status === 'waiting' && (
            <span className="badge badge--today">{statusMeta.waiting.label}</span>
          )}

          {task.sourceSummary && (
            <span
              className={`badge ${
                primarySource ? sourceMeta[primarySource].badgeClass : 'badge--manual'
              }`}
            >
              <MessageSquare size={11} aria-hidden="true" />
              {task.sourceSummary}
            </span>
          )}

          {totalSubs > 0 && (
            <span className="badge badge--upcoming">
              <CheckSquare size={11} aria-hidden="true" />
              {doneCount}/{totalSubs}
            </span>
          )}

          {task.tags.map((tag) => (
            <span key={tag} className="tag-chip">
              #{tag}
            </span>
          ))}
        </div>
      </button>

      <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
        {task.sourceLinks.find((l) => l.url) && (
          <a
            href={task.sourceLinks.find((l) => l.url)!.url}
            target="_blank"
            rel="noreferrer"
            className="btn btn--ghost btn--icon"
            aria-label={t('taskRow.openSource', { title: task.title })}
          >
            <ExternalLink size={15} aria-hidden="true" />
          </a>
        )}
      </div>
    </li>
  );
}
