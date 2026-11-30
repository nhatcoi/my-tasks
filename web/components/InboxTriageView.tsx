import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  CheckCheck,
  Copy,
  Edit3,
  ExternalLink,
  GitMerge,
  Inbox,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Capture,
  CaptureStatus,
  IntegrationStatus,
  Proposal,
  TaskPriority,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  formatRelativeTime,
  getDueBadgeInfo,
  getPriorityMeta,
  getSourceMeta,
} from '../lib/dates';
import { useI18n } from '../src/i18n';
import { resolveApiUrl } from '../src/lib/daemon';

interface InboxTriageViewProps {
  captures: Capture[];
  proposals: Proposal[];
  status: IntegrationStatus | null;
  captureFilter: CaptureStatus | 'all';
  onChangeCaptureFilter: (f: CaptureStatus | 'all') => void;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenSettings: () => void;
}

export function InboxTriageView({
  captures,
  proposals,
  status,
  captureFilter,
  onChangeCaptureFilter,
  onRefresh,
  onNotify,
  onOpenSettings,
}: InboxTriageViewProps) {
  const { locale, t } = useI18n();
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const sourceMeta = useMemo(() => getSourceMeta(locale), [locale]);

  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [triaging, setTriaging] = useState(false);
  const [syncingNotion, setSyncingNotion] = useState(false);
  const [editingProposalId, setEditingProposalId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<{
    title: string;
    description: string;
    dueAt: string;
    priority: TaskPriority;
    tagsRaw: string;
  }>({ title: '', description: '', dueAt: '', priority: 'medium', tagsRaw: '' });

  const toggleSelect = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleRunTriage = async () => {
    setTriaging(true);
    try {
      const res = await api.runAiTriage(selectedIds.length ? selectedIds : undefined);
      setSelectedIds([]);
      onNotify(res.summary);
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    } finally {
      setTriaging(false);
    }
  };

  const handleSyncNotion = async () => {
    setSyncingNotion(true);
    try {
      const res = await api.syncNotion();
      onNotify(
        t('inbox.notionSyncToast', {
          scanned: res.scannedPages,
          created: res.createdCaptures.length,
        })
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    } finally {
      setSyncingNotion(false);
    }
  };

  const handleCopyMcpPrompt = async () => {
    try {
      await navigator.clipboard.writeText(t('inbox.mcpPromptText'));
      onNotify(t('inbox.mcpCopied'));
    } catch {
      onNotify(t('common.copyFailed'), true);
    }
  };

  const handleDirectToTask = async (cap: Capture) => {
    try {
      const res = await api.captureToTask(cap.id);
      onNotify(t('inbox.toTaskToast', { capId: cap.id, taskId: res.task.id }));
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const handleDeleteCapture = async (id: number) => {
    try {
      await api.deleteCapture(id);
      setSelectedIds((prev) => prev.filter((x) => x !== id));
      onNotify(t('inbox.deletedCaptureToast', { id }));
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const startEditProposal = (p: Proposal) => {
    setEditingProposalId(p.id);
    setEditDraft({
      title: p.title,
      description: p.description,
      dueAt: p.dueAt ?? '',
      priority: p.priority,
      tagsRaw: p.tags.join(', '),
    });
  };

  const handleApproveProposal = async (p: Proposal, useDraft = false) => {
    try {
      const overrides = useDraft
        ? {
            title: editDraft.title.trim() || p.title,
            description: editDraft.description,
            dueAt: editDraft.dueAt || null,
            priority: editDraft.priority,
            tags: editDraft.tagsRaw
              .split(',')
              .map((tag) => tag.trim())
              .filter(Boolean),
          }
        : undefined;
      const res = await api.approveProposal(p.id, overrides);
      setEditingProposalId(null);
      onNotify(
        p.action === 'merge'
          ? t('inbox.mergedToast', { id: res.task.id, title: res.task.title })
          : t('inbox.approvedToast', { id: res.task.id, title: res.task.title })
      );
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const handleApproveAll = async () => {
    try {
      const res = await api.approveAllProposals();
      onNotify(t('inbox.approvedAllToast', { count: res.approvedCount }));
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const handleDismissProposal = async (id: number, archiveCaptures: boolean) => {
    try {
      await api.dismissProposal(id, archiveCaptures);
      onNotify(t('inbox.dismissedToast'));
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const pendingCapturesCount = captures.filter((c) => c.status === 'pending').length;

  return (
    <div>
      {/* Action Toolbar */}
      <div
        className="card"
        style={{
          padding: '0.85rem 1rem',
          marginBottom: '1.15rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.75rem',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn--ai"
            disabled={triaging || (selectedIds.length === 0 && pendingCapturesCount === 0)}
            onClick={handleRunTriage}
          >
            <Sparkles size={15} aria-hidden="true" />
            {triaging
              ? t('inbox.triaging')
              : selectedIds.length > 0
              ? t('inbox.aiTriageSelected', { count: selectedIds.length })
              : t('inbox.aiTriageCount', { count: pendingCapturesCount })}
          </button>

          <button
            type="button"
            className="btn"
            disabled={syncingNotion}
            onClick={status?.notion.configured ? handleSyncNotion : onOpenSettings}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {syncingNotion
              ? t('inbox.syncing')
              : status?.notion.configured
              ? t('inbox.syncNotion')
              : t('inbox.connectNotion')}
          </button>

          <button type="button" className="btn" onClick={handleCopyMcpPrompt}>
            <Copy size={14} aria-hidden="true" />
            {t('inbox.copyMcpPrompt')}
          </button>
        </div>

        {!status?.ai.configured && (
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
            {t('inbox.aiNotConfigured')}{' '}
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              style={{ padding: '0 0.25rem', textDecoration: 'underline' }}
              onClick={onOpenSettings}
            >
              {t('inbox.openSettings')}
            </button>
          </span>
        )}
      </div>

      {/* Two-Pane Layout */}
      <div className="triage-grid">
        {/* LEFT: RAW CAPTURES INBOX */}
        <section className="pane-card" aria-label={t('inbox.capturesTitle', { count: captures.length })}>
          <div className="pane-header">
            <h2>
              <Inbox size={16} aria-hidden="true" />
              {t('inbox.capturesTitle', { count: captures.length })}
            </h2>
            <div className="pill-group" role="group" aria-label={t('all.statusLabel')}>
              {(
                [
                  ['pending', t('inbox.filterPending')],
                  ['proposed', t('inbox.filterProposed')],
                  ['processed', t('inbox.filterProcessed')],
                  ['all', t('inbox.filterAll')],
                ] as Array<[CaptureStatus | 'all', string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="pill-btn"
                  aria-pressed={captureFilter === key}
                  onClick={() => onChangeCaptureFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="pane-body">
            {captures.length === 0 ? (
              <div className="empty-state">
                <Inbox size={24} aria-hidden="true" />
                <p>{t('inbox.empty')}</p>
              </div>
            ) : (
              captures.map((cap) => {
                const isSelected = selectedIds.includes(cap.id);
                const meta = sourceMeta[cap.source];
                return (
                  <article
                    key={cap.id}
                    className={`capture-card${isSelected ? ' capture-card--selected' : ''}`}
                  >
                    <div className="capture-top">
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                        {cap.status === 'pending' && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(cap.id)}
                            aria-label={t('inbox.selectNoteAria', { id: cap.id })}
                            style={{ width: 17, height: 17, cursor: 'pointer' }}
                          />
                        )}
                        <span className="task-id">#{cap.id}</span>
                        <span className={`badge ${meta.badgeClass}`}>{meta.label}</span>
                        {cap.sender && (
                          <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{cap.sender}</span>
                        )}
                      </div>
                      <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                        {formatRelativeTime(cap.createdAt, locale)}
                      </span>
                    </div>

                    <p className="capture-text">{cap.content}</p>

                    {cap.mediaPath && (cap.mediaType === 'voice' || cap.mediaType === 'audio') && (
                      <div>
                        <audio
                          controls
                          src={resolveApiUrl(cap.mediaPath)}
                          style={{ width: '100%', height: '36px' }}
                          aria-details={cap.transcript ? `transcript-${cap.id}` : undefined}
                        />
                        {cap.transcript && (
                          <details id={`transcript-${cap.id}`} style={{ marginTop: '0.3rem', fontSize: '0.82rem' }}>
                            <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)' }}>
                              {t('inbox.viewTranscript')}
                            </summary>
                            <p style={{ margin: '0.3rem 0 0', color: 'var(--text-secondary)' }}>
                              {cap.transcript}
                            </p>
                          </details>
                        )}
                      </div>
                    )}

                    {cap.mediaPath && cap.mediaType === 'image' && (
                      <img
                        src={resolveApiUrl(cap.mediaPath)}
                        alt={t('inbox.attachmentAlt', { sender: cap.sender || cap.source })}
                        style={{
                          maxWidth: '100%',
                          maxHeight: '220px',
                          objectFit: 'contain',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                        }}
                      />
                    )}

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                        marginTop: '0.2rem',
                      }}
                    >
                      <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
                        {cap.sourceUrl && (
                          <a
                            href={cap.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn btn--ghost btn--sm"
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            {t('detail.openSource')}
                          </a>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        {cap.status !== 'processed' && (
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => handleDirectToTask(cap)}
                          >
                            {t('inbox.toTask')}
                            <ArrowRight size={13} aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => handleDeleteCapture(cap.id)}
                          aria-label={t('inbox.deleteNoteAria', { id: cap.id })}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>

        {/* RIGHT: AI / MCP PROPOSALS QUEUE */}
        <section className="pane-card" aria-label={t('inbox.proposalsTitle', { count: proposals.length })}>
          <div className="pane-header">
            <h2>
              <Sparkles size={16} aria-hidden="true" />
              {t('inbox.proposalsTitle', { count: proposals.length })}
            </h2>
            {proposals.length >= 2 && (
              <button type="button" className="btn btn--success btn--sm" onClick={handleApproveAll}>
                <CheckCheck size={14} aria-hidden="true" />
                {t('inbox.approveAll')} ({proposals.length})
              </button>
            )}
          </div>

          <div className="pane-body">
            {proposals.length === 0 ? (
              <div className="empty-state">
                <Sparkles size={24} aria-hidden="true" />
                <p>{t('inbox.noProposals')}</p>
                <p>{t('inbox.noProposalsHint')}</p>
              </div>
            ) : (
              proposals.map((p) => {
                const isEditing = editingProposalId === p.id;
                const due = getDueBadgeInfo(p.dueAt, 'todo', locale);

                return (
                  <article key={p.id} className="proposal-card">
                    <div className="capture-top">
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span className={`badge ${p.action === 'merge' ? 'badge--merge' : 'badge--create'}`}>
                          {p.action === 'merge' ? (
                            <>
                              <GitMerge size={12} aria-hidden="true" />
                              {t('inbox.actionMerge', { id: p.targetTaskId ?? '' })}
                            </>
                          ) : (
                            t('inbox.actionCreate')
                          )}
                        </span>
                        <span className={`badge ${priorityMeta[p.priority].badgeClass}`}>
                          {priorityMeta[p.priority].label}
                        </span>
                        {due && (
                          <span className={`badge badge--${due.tone}`}>
                            <Calendar size={12} aria-hidden="true" />
                            {due.label}
                          </span>
                        )}
                        <span className="badge badge--upcoming">
                          {p.createdBy === 'mcp' ? t('inbox.fromMcp') : t('inbox.fromAi')}
                        </span>
                      </div>
                    </div>

                    {p.action === 'merge' && p.targetTaskTitle && (
                      <div style={{ fontSize: '0.8rem', color: 'var(--ai)', fontWeight: 600 }}>
                        {t('inbox.targetTask', { id: p.targetTaskId ?? '', title: p.targetTaskTitle })}
                      </div>
                    )}

                    {isEditing ? (
                      <div className="form-stack" style={{ marginTop: '0.25rem' }}>
                        <div>
                          <label htmlFor={`prop-title-${p.id}`}>{t('quick.taskTitle')}</label>
                          <input
                            id={`prop-title-${p.id}`}
                            type="text"
                            value={editDraft.title}
                            onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                          />
                        </div>
                        <div className="form-row-2">
                          <div>
                            <label htmlFor={`prop-due-${p.id}`}>{t('detail.dueAt')}</label>
                            <input
                              id={`prop-due-${p.id}`}
                              type="datetime-local"
                              value={editDraft.dueAt}
                              onChange={(e) => setEditDraft({ ...editDraft, dueAt: e.target.value })}
                            />
                          </div>
                          <div>
                            <label htmlFor={`prop-prio-${p.id}`}>{t('detail.priority')}</label>
                            <select
                              id={`prop-prio-${p.id}`}
                              value={editDraft.priority}
                              onChange={(e) =>
                                setEditDraft({
                                  ...editDraft,
                                  priority: e.target.value as TaskPriority,
                                })
                              }
                            >
                              {(['urgent', 'high', 'medium', 'low'] as TaskPriority[]).map((pr) => (
                                <option key={pr} value={pr}>
                                  {priorityMeta[pr].label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                        <div>
                          <label htmlFor={`prop-desc-${p.id}`}>{t('detail.description')}</label>
                          <textarea
                            id={`prop-desc-${p.id}`}
                            rows={3}
                            value={editDraft.description}
                            onChange={(e) =>
                              setEditDraft({ ...editDraft, description: e.target.value })
                            }
                          />
                        </div>
                        <div>
                          <label htmlFor={`prop-tags-${p.id}`}>{t('detail.tags')}</label>
                          <input
                            id={`prop-tags-${p.id}`}
                            type="text"
                            value={editDraft.tagsRaw}
                            onChange={(e) => setEditDraft({ ...editDraft, tagsRaw: e.target.value })}
                          />
                        </div>
                      </div>
                    ) : (
                      <>
                        <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 650 }}>{p.title}</h3>
                        {p.description && (
                          <p className="capture-text" style={{ color: 'var(--text-secondary)' }}>
                            {p.description}
                          </p>
                        )}
                      </>
                    )}

                    {p.subtasks.length > 0 && (
                      <ul className="subtask-preview">
                        {p.subtasks.map((s) => (
                          <li key={s.id}>• {s.title}</li>
                        ))}
                      </ul>
                    )}

                    {p.tags.length > 0 && !isEditing && (
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        {p.tags.map((tag) => (
                          <span key={tag} className="tag-chip">
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {p.reasoning && (
                      <div className="proposal-reasoning">
                        <strong>{t('inbox.reasoning')}</strong> {p.reasoning}
                      </div>
                    )}

                    {p.captures && p.captures.length > 0 && (
                      <details style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        <summary style={{ cursor: 'pointer' }}>
                          {t('inbox.linkedNotes', { count: p.captures.length })}
                        </summary>
                        <ul style={{ margin: '0.35rem 0 0', paddingInlineStart: '1.1rem' }}>
                          {p.captures.map((c) => (
                            <li key={c.id} style={{ marginBottom: '0.25rem' }}>
                              <strong>
                                #{c.id} [{sourceMeta[c.source].label}
                                {c.sender ? ` · ${c.sender}` : ''}]:
                              </strong>{' '}
                              {(c.transcript || c.content).slice(0, 140)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: '0.4rem',
                        flexWrap: 'wrap',
                        paddingTop: '0.25rem',
                        borderTop: '1px solid var(--border)',
                      }}
                    >
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => setEditingProposalId(null)}
                          >
                            {t('inbox.cancelEdit')}
                          </button>
                          <button
                            type="button"
                            className="btn btn--success btn--sm"
                            onClick={() => handleApproveProposal(p, true)}
                          >
                            <Check size={14} aria-hidden="true" />
                            {t('inbox.saveApprove')}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => handleDismissProposal(p.id, false)}
                          >
                            <X size={14} aria-hidden="true" />
                            {t('inbox.dismiss')}
                          </button>
                          <button
                            type="button"
                            className="btn btn--sm"
                            onClick={() => startEditProposal(p)}
                          >
                            <Edit3 size={13} aria-hidden="true" />
                            {t('inbox.edit')}
                          </button>
                          <button
                            type="button"
                            className="btn btn--success btn--sm"
                            onClick={() => handleApproveProposal(p, false)}
                          >
                            <Check size={14} aria-hidden="true" />
                            {p.action === 'merge' ? t('inbox.approveMerge') : t('inbox.approveCreate')}
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
