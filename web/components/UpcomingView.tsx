import React from 'react';
import { Calendar } from 'lucide-react';
import type { Task } from '../../shared/types';
import { addDays, getTodayIsoDate } from '../lib/dates';
import { useI18n } from '../src/i18n';
import { TaskRow } from './TaskRow';

interface UpcomingViewProps {
  tasks: Task[];
  onToggleDone: (task: Task) => void;
  onOpenTask: (task: Task) => void;
}

export function UpcomingView({ tasks, onToggleDone, onOpenTask }: UpcomingViewProps) {
  const { t } = useI18n();
  const openTasks = tasks.filter((task) => task.status !== 'done');
  const today = getTodayIsoDate();
  const tomorrow = addDays(today, 1);
  const endOfWeek = addDays(today, 7);

  const buckets: Array<{ id: string; title: string; danger?: boolean; items: Task[] }> = [
    { id: 'overdue', title: t('upcoming.overdue'), danger: true, items: [] },
    { id: 'today', title: t('upcoming.today'), items: [] },
    { id: 'tomorrow', title: t('upcoming.tomorrow'), items: [] },
    { id: 'week', title: t('upcoming.next7Days'), items: [] },
    { id: 'later', title: t('upcoming.later'), items: [] },
    { id: 'nodate', title: t('upcoming.noDue'), items: [] },
  ];

  for (const task of openTasks) {
    if (!task.dueAt) {
      buckets[5].items.push(task);
      continue;
    }
    const d = task.dueAt.slice(0, 10);
    if (d < today) buckets[0].items.push(task);
    else if (d === today) buckets[1].items.push(task);
    else if (d === tomorrow) buckets[2].items.push(task);
    else if (d <= endOfWeek) buckets[3].items.push(task);
    else buckets[4].items.push(task);
  }

  const nonEmpty = buckets.filter((b) => b.items.length > 0);

  if (!nonEmpty.length) {
    return (
      <div className="empty-state">
        <Calendar size={26} aria-hidden="true" />
        <p>{t('upcoming.empty')}</p>
      </div>
    );
  }

  return (
    <div>
      {nonEmpty.map((bucket) => (
        <section key={bucket.id} className="section-block">
          <div className="section-header">
            <h2 className={bucket.danger ? 'is-danger' : undefined}>
              {bucket.title} ({bucket.items.length})
            </h2>
          </div>
          <ul className="task-list">
            {bucket.items.map((task) => (
              <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
