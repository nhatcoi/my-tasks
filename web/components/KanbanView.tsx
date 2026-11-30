import React, { useMemo, useState } from 'react';
import { Calendar, CheckSquare } from 'lucide-react';
import type { Task, TaskStatus } from '../../shared/types';
import { getDueBadgeInfo, getPriorityMeta, getStatusMeta } from '../lib/dates';
import { useI18n } from '../src/i18n';

interface KanbanViewProps {
  tasks: Task[];
  onMoveStatus: (task: Task, nextStatus: TaskStatus) => void;
  onOpenTask: (task: Task) => void;
}

const COLUMNS: TaskStatus[] = ['todo', 'in_progress', 'waiting', 'done'];

export function KanbanView({ tasks, onMoveStatus, onOpenTask }: KanbanViewProps) {
  const { locale, t } = useI18n();
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const statusMeta = useMemo(() => getStatusMeta(locale), [locale]);
  const [dragTaskId, setDragTaskId] = useState<number | null>(null);
  const [overCol, setOverCol] = useState<TaskStatus | null>(null);

  const handleDrop = (targetStatus: TaskStatus) => {
    setOverCol(null);
    if (dragTaskId === null) return;
    const task = tasks.find((item) => item.id === dragTaskId);
    setDragTaskId(null);
    if (task && task.status !== targetStatus) {
      onMoveStatus(task, targetStatus);
    }
  };

  return (
    <div className="kanban-grid">
      {COLUMNS.map((colStatus) => {
        const colTasks = tasks.filter((item) => item.status === colStatus);
        return (
          <section
            key={colStatus}
            className={`kanban-col${overCol === colStatus ? ' kanban-col--over' : ''}`}
            aria-label={t('kanban.colAria', { label: statusMeta[colStatus].label })}
            onDragOver={(e) => {
              e.preventDefault();
              setOverCol(colStatus);
            }}
            onDragLeave={() => setOverCol((prev) => (prev === colStatus ? null : prev))}
            onDrop={(e) => {
              e.preventDefault();
              handleDrop(colStatus);
            }}
          >
            <div className="kanban-col-header">
              <h2>{statusMeta[colStatus].label}</h2>
              <span className="nav-badge">{colTasks.length}</span>
            </div>

            <div className="kanban-cards">
              {colTasks.length === 0 ? (
                <div
                  style={{
                    fontSize: '0.8rem',
                    color: 'var(--text-muted)',
                    textAlign: 'center',
                    padding: '1.5rem 0.5rem',
                  }}
                >
                  {t('kanban.dropHere')}
                </div>
              ) : (
                colTasks.map((task) => {
                  const due = getDueBadgeInfo(task.dueAt, task.status, locale);
                  const doneSubs = task.subtasks.filter((s) => s.done).length;
                  return (
                    <article
                      key={task.id}
                      className="kanban-card"
                      draggable
                      onDragStart={() => setDragTaskId(task.id)}
                      onDragEnd={() => {
                        setDragTaskId(null);
                        setOverCol(null);
                      }}
                    >
                      <button
                        type="button"
                        className="task-main-btn"
                        onClick={() => onOpenTask(task)}
                      >
                        <div className="task-title" style={{ fontSize: '0.9rem' }}>
                          <span className="task-id">#{task.id}</span>
                          <span>{task.title}</span>
                        </div>
                      </button>

                      <div className="task-meta" style={{ marginTop: 0 }}>
                        <span className={`badge ${priorityMeta[task.priority].badgeClass}`}>
                          {priorityMeta[task.priority].label}
                        </span>
                        {due && (
                          <span className={`badge badge--${due.tone}`}>
                            <Calendar size={11} aria-hidden="true" />
                            {due.label}
                          </span>
                        )}
                        {task.subtasks.length > 0 && (
                          <span className="badge badge--upcoming">
                            <CheckSquare size={11} aria-hidden="true" />
                            {doneSubs}/{task.subtasks.length}
                          </span>
                        )}
                      </div>

                      <div>
                        <label
                          htmlFor={`kanban-move-${task.id}`}
                          className="visually-hidden"
                        >
                          {t('kanban.moveTaskAria', { title: task.title })}
                        </label>
                        <select
                          id={`kanban-move-${task.id}`}
                          value={task.status}
                          onChange={(e) => onMoveStatus(task, e.target.value as TaskStatus)}
                          style={{ padding: '0.25rem 0.45rem', fontSize: '0.78rem' }}
                        >
                          {COLUMNS.map((st) => (
                            <option key={st} value={st}>
                              {statusMeta[st].label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
