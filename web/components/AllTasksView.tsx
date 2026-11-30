import React, { useId, useMemo, useState } from 'react';
import { ListTodo } from 'lucide-react';
import type { CaptureSource, Task, TaskPriority, TaskStatus } from '../../shared/types';
import { getPriorityMeta, getSourceMeta, getStatusMeta } from '../lib/dates';
import { useI18n } from '../src/i18n';
import { TaskRow } from './TaskRow';

interface AllTasksViewProps {
  tasks: Task[];
  onToggleDone: (task: Task) => void;
  onOpenTask: (task: Task) => void;
}

export function AllTasksView({ tasks, onToggleDone, onOpenTask }: AllTasksViewProps) {
  const { locale, t } = useI18n();
  const statusMeta = useMemo(() => getStatusMeta(locale), [locale]);
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<TaskStatus | 'open' | 'all'>('open');
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | 'all'>('all');
  const [sourceFilter, setSourceFilter] = useState<CaptureSource | 'all'>('all');

  const qId = useId();
  const statusId = useId();
  const priorityId = useId();
  const sourceId = useId();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks.filter((item) => {
      if (statusFilter === 'open' && item.status === 'done') return false;
      if (statusFilter !== 'all' && statusFilter !== 'open' && item.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (sourceFilter !== 'all' && !item.sourceLinks.some((l) => l.source === sourceFilter)) {
        return false;
      }
      if (q) {
        const hay = `${item.title} ${item.description} ${item.notes} ${item.tags.join(' ')} ${
          item.sourceSummary ?? ''
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [tasks, query, statusFilter, priorityFilter, sourceFilter]);

  return (
    <div>
      <search className="card" style={{ padding: '0.9rem 1rem', marginBottom: '1.15rem' }}>
        <form
          onSubmit={(e) => e.preventDefault()}
          style={{
            display: 'grid',
            gridTemplateColumns: 'minmax(200px, 2fr) repeat(3, minmax(130px, 1fr))',
            gap: '0.65rem',
          }}
        >
          <div>
            <label htmlFor={qId}>{t('all.searchLabel')}</label>
            <input
              id={qId}
              name="q"
              type="search"
              placeholder={t('all.searchPlaceholder')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>

          <div>
            <label htmlFor={statusId}>{t('all.statusLabel')}</label>
            <select
              id={statusId}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as TaskStatus | 'open' | 'all')}
            >
              <option value="open">{t('all.openOnly')}</option>
              <option value="all">{t('all.allStatus')}</option>
              {(['todo', 'in_progress', 'waiting', 'done'] as TaskStatus[]).map((st) => (
                <option key={st} value={st}>
                  {statusMeta[st].label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={priorityId}>{t('all.priorityLabel')}</label>
            <select
              id={priorityId}
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value as TaskPriority | 'all')}
            >
              <option value="all">{t('all.allPriority')}</option>
              {(['urgent', 'high', 'medium', 'low'] as TaskPriority[]).map((p) => (
                <option key={p} value={p}>
                  {priorityMeta[p].label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor={sourceId}>{t('all.sourceLabel')}</label>
            <select
              id={sourceId}
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value as CaptureSource | 'all')}
            >
              <option value="all">{t('all.allSources')}</option>
              {(['telegram', 'notion', 'verbal', 'mcp', 'manual'] as CaptureSource[]).map((s) => (
                <option key={s} value={s}>
                  {sourceMeta[s].label}
                </option>
              ))}
            </select>
          </div>
        </form>
      </search>

      <div className="section-header">
        <h2>{t('all.resultsCount', { count: filtered.length })}</h2>
      </div>

      {filtered.length > 0 ? (
        <ul className="task-list">
          {filtered.map((task) => (
            <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
          ))}
        </ul>
      ) : (
        <div className="empty-state">
          <ListTodo size={26} aria-hidden="true" />
          <p>{t('all.empty')}</p>
        </div>
      )}
    </div>
  );
}
