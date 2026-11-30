import React, { useId, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Flame,
  Inbox,
  Send,
  Sparkles,
} from 'lucide-react';
import type { CaptureSource, DailyBrief, Task } from '../../shared/types';
import { api } from '../lib/api';
import { getSourceMeta, isImeComposing } from '../lib/dates';
import { useI18n } from '../src/i18n';
import { TaskRow } from './TaskRow';

interface TodayViewProps {
  brief: DailyBrief;
  onToggleDone: (task: Task) => void;
  onOpenTask: (task: Task) => void;
  onGoInbox: () => void;
  onRefresh: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

export function TodayView({
  brief,
  onToggleDone,
  onOpenTask,
  onGoInbox,
  onRefresh,
  onNotify,
}: TodayViewProps) {
  const { locale, t } = useI18n();
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);
  const [quickSource, setQuickSource] = useState<CaptureSource>('verbal');
  const [quickText, setQuickText] = useState('');
  const [quickSender, setQuickSender] = useState('');
  const [saving, setSaving] = useState(false);
  const inputId = useId();
  const senderId = useId();

  const totalTodayBucket =
    brief.counts.overdue + brief.counts.dueToday + brief.counts.completedToday;
  const donePct =
    totalTodayBucket > 0 ? Math.round((brief.counts.completedToday / totalTodayBucket) * 100) : 0;

  const submitQuickCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickText.trim()) return;
    setSaving(true);
    try {
      const res = await api.createCapture({
        source: quickSource,
        content: quickText.trim(),
        sender: quickSender.trim() || undefined,
      });
      setQuickText('');
      setQuickSender('');
      onNotify(t('today.savedCaptureToast', { id: res.capture.id }));
      onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('today.saveCaptureError'), true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      {/* 4 Key Counters */}
      <div className="stats-row">
        <div className="stat-card">
          <div className="stat-label">{t('today.overdue')}</div>
          <div className={`stat-value${brief.counts.overdue > 0 ? ' stat-value--danger' : ''}`}>
            {brief.counts.overdue}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('today.dueToday')}</div>
          <div className={`stat-value${brief.counts.dueToday > 0 ? ' stat-value--warn' : ''}`}>
            {brief.counts.dueToday}
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('today.inProgress')}</div>
          <div className="stat-value">{brief.counts.inProgress}</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">{t('today.doneToday')}</div>
          <div className="stat-value stat-value--ok">{brief.counts.completedToday}</div>
        </div>
      </div>

      {totalTodayBucket > 0 && (
        <div className="progress-bar-wrap">
          <span>{t('today.progress')}</span>
          <progress value={brief.counts.completedToday} max={totalTodayBucket} />
          <strong>
            {brief.counts.completedToday}/{totalTodayBucket} ({donePct}%)
          </strong>
        </div>
      )}

      {/* Pending Inbox / AI Proposals Callout */}
      {(brief.counts.pendingInbox > 0 || brief.counts.pendingProposals > 0) && (
        <div className="banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <Sparkles size={18} style={{ color: 'var(--ai)' }} aria-hidden="true" />
            <span>
              {t('today.pendingBanner', {
                captures: brief.counts.pendingInbox,
                proposals: brief.counts.pendingProposals,
              })}
            </span>
          </div>
          <button type="button" className="btn btn--ai btn--sm" onClick={onGoInbox}>
            {t('today.openInboxTriage')}
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Inline Quick Capture for Verbal / Chat Notes */}
      <form className="card quick-strip" onSubmit={submitQuickCapture} aria-label={t('today.quickCaptureAria')}>
        <div className="quick-strip-top">
          <div className="pill-group" role="group" aria-label={t('today.sourceAria')}>
            {(['verbal', 'telegram', 'notion', 'manual'] as CaptureSource[]).map((src) => (
              <button
                key={src}
                type="button"
                className="pill-btn"
                aria-pressed={quickSource === src}
                onClick={() => setQuickSource(src)}
              >
                {sourceMeta[src].label}
              </button>
            ))}
          </div>
          <div style={{ width: 'min(220px, 100%)' }}>
            <label htmlFor={senderId} className="visually-hidden">
              {t('today.senderAria')}
            </label>
            <input
              id={senderId}
              name="sender"
              type="text"
              placeholder={t('today.senderPlaceholder')}
              value={quickSender}
              onChange={(e) => setQuickSender(e.target.value)}
              style={{ padding: '0.32rem 0.6rem', fontSize: '0.82rem' }}
            />
          </div>
        </div>

        <div className="quick-strip-row">
          <label htmlFor={inputId} className="visually-hidden">
            {t('today.contentAria')}
          </label>
          <textarea
            id={inputId}
            name="content"
            rows={2}
            placeholder={t('today.contentPlaceholder')}
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isImeComposing(e)) {
                e.preventDefault();
                (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
              }
            }}
          />
          <button
            type="submit"
            className="btn btn--primary"
            disabled={saving || !quickText.trim()}
            style={{ minBlockSize: '44px' }}
          >
            <Send size={15} aria-hidden="true" />
            {t('today.saveInbox')}
          </button>
        </div>
      </form>

      {/* Overdue Section */}
      {brief.overdue.length > 0 && (
        <section className="section-block">
          <div className="section-header">
            <h2 className="is-danger">
              <AlertTriangle size={15} aria-hidden="true" />
              {t('today.overdue')} ({brief.overdue.length})
            </h2>
          </div>
          <ul className="task-list">
            {brief.overdue.map((task) => (
              <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
            ))}
          </ul>
        </section>
      )}

      {/* Due Today */}
      <section className="section-block">
        <div className="section-header">
          <h2>
            <Flame size={15} aria-hidden="true" />
            {t('today.dueTodaySection')} ({brief.dueToday.length})
          </h2>
        </div>
        {brief.dueToday.length > 0 ? (
          <ul className="task-list">
            {brief.dueToday.map((task) => (
              <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
            ))}
          </ul>
        ) : (
          <div className="empty-state">
            <CheckCircle2 size={24} aria-hidden="true" />
            <p>{t('today.noDueToday')}</p>
          </div>
        )}
      </section>

      {/* In Progress */}
      {brief.inProgress.length > 0 && (
        <section className="section-block">
          <div className="section-header">
            <h2>
              <Clock size={15} aria-hidden="true" />
              {t('today.inProgressSection')} ({brief.inProgress.length})
            </h2>
          </div>
          <ul className="task-list">
            {brief.inProgress.map((task) => (
              <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
            ))}
          </ul>
        </section>
      )}

      {/* Upcoming in 3 days */}
      {brief.upcomingSoon.length > 0 && (
        <section className="section-block">
          <div className="section-header">
            <h2>
              <Inbox size={15} aria-hidden="true" />
              {t('today.upcomingSoonSection')} ({brief.upcomingSoon.length})
            </h2>
          </div>
          <ul className="task-list">
            {brief.upcomingSoon.map((task) => (
              <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
            ))}
          </ul>
        </section>
      )}

      {/* Completed Today */}
      {brief.completedToday.length > 0 && (
        <section className="section-block">
          <details>
            <summary
              style={{
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: '0.88rem',
                color: 'var(--text-secondary)',
                marginBottom: '0.55rem',
              }}
            >
              {t('today.doneTodaySection', { count: brief.completedToday.length })}
            </summary>
            <ul className="task-list">
              {brief.completedToday.map((task) => (
                <TaskRow key={task.id} task={task} onToggleDone={onToggleDone} onOpen={onOpenTask} />
              ))}
            </ul>
          </details>
        </section>
      )}
    </div>
  );
}
