import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Bot,
  CalendarClock,
  Check,
  Edit3,
  ExternalLink,
  FileText,
  Inbox,
  Play,
  Plus,
  Radio,
  Send,
  Settings,
  Sparkles,
  Trash2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentProviderId,
  AgentProviderInfo,
  Capture,
  CaptureStatus,
  IntegrationStatus,
  McpRegistrySnapshot,
  Proposal,
  TaskAgent,
  TaskAgentIntegrationsStatus,
  TaskAgentRun,
  WorkerPreflightResult,
} from '../../shared/types';
import { api } from '../lib/api';
import { formatRelativeTime, isImeComposing } from '../lib/dates';
import { CombinedModelSelector } from '../src/components/CombinedModelSelector';
import { AgentStatusDot } from '../src/components/ui/AgentStatusDot';
import { useI18n } from '../src/i18n';
import { InboxTriageView } from './InboxTriageView';

interface AiTaskAgentViewProps {
  captures: Capture[];
  proposals: Proposal[];
  status: IntegrationStatus | null;
  providers: AgentProviderInfo[];
  defaultProvider: AgentProviderId;
  defaultModel: string | null;
  captureFilter: CaptureStatus | 'all';
  onChangeCaptureFilter: (f: CaptureStatus | 'all') => void;
  onRefreshProviders: () => void;
  onRefresh: () => Promise<void>;
  onOpenSession: (sessionId: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
  onOpenMcpSettings: () => void;
}

export function AiTaskAgentView({
  captures,
  proposals,
  status,
  providers,
  defaultProvider,
  defaultModel,
  captureFilter,
  onChangeCaptureFilter,
  onRefreshProviders,
  onRefresh,
  onOpenSession,
  onNotify,
  onOpenMcpSettings,
}: AiTaskAgentViewProps) {
  const { locale, t } = useI18n();

  const [subTab, setSubTab] = useState<'workers' | 'inbox'>('workers');
  const [agents, setAgents] = useState<TaskAgent[]>([]);
  const [runs, setRuns] = useState<TaskAgentRun[]>([]);
  const [integrations, setIntegrations] = useState<TaskAgentIntegrationsStatus | null>(null);
  const [registry, setRegistry] = useState<McpRegistrySnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  // Single Prompt Composer state
  const [prompt, setPrompt] = useState('');
  const [selectedMcps, setSelectedMcps] = useState<string[]>([]);
  const [provider, setProvider] = useState<AgentProviderId>(defaultProvider);
  const [model, setModel] = useState<string | null>(defaultModel);
  const [deploying, setDeploying] = useState(false);

  // Pre-flight validation & follow-up clarification state
  const [preflight, setPreflight] = useState<WorkerPreflightResult | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});

  // Quick inline prompt edit on an existing worker
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editPrompt, setEditPrompt] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);

  useEffect(() => {
    setProvider(defaultProvider);
    setModel(defaultModel);
  }, [defaultProvider, defaultModel]);

  useEffect(() => {
    if (typeof HTMLInputElement !== 'undefined' && !('switch' in HTMLInputElement.prototype)) {
      import('input-switch-polyfill').catch(() => {});
    }
  }, []);

  const loadTaskAgents = useCallback(async () => {
    try {
      const data = await api.listTaskAgents();
      setAgents(data.agents);
      setRuns(data.runs);
      setIntegrations(data.integrations);
      setRegistry(data.registry);
    } catch {
      // daemon may be offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadTaskAgents();
    const timer = setInterval(loadTaskAgents, 8_000);
    return () => clearInterval(timer);
  }, [loadTaskAgents]);

  const toggleMcpChip = (mcpId: string) => {
    setSelectedMcps((prev) =>
      prev.includes(mcpId) ? prev.filter((x) => x !== mcpId) : [...prev, mcpId]
    );
  };

  const submitDeploy = async (promptToSend: string, skipQuestions = false) => {
    const clean = promptToSend.trim();
    if (!clean || deploying) return;
    setDeploying(true);
    try {
      const res = await api.deployWorkerFromPrompt({
        prompt: clean,
        enabledMcpIds: selectedMcps.length ? selectedMcps : undefined,
        provider,
        model,
        runImmediately: true,
        skipQuestions,
      });

      if (!res.ok) {
        setPreflight(res.preflight);
        setAnswers({});
        return;
      }

      setPreflight(null);
      setAnswers({});
      setPrompt('');
      onNotify(t('ta.workerDeployedToast', { name: res.agent.name }));
      await loadTaskAgents();
      await onRefresh();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    } finally {
      setDeploying(false);
    }
  };

  const handleAnswerAndDeploy = async () => {
    if (!preflight) return;
    const extras: string[] = [];
    for (const q of preflight.questions) {
      const val = (answers[q.id] || '').trim();
      if (!val) continue;
      if (q.field === 'assigners') extras.push(`Assigner/Scope: ${val}`);
      else if (q.field === 'notionPageUrls') extras.push(`Notion target: ${val}`);
      else if (q.field === 'notionWatchUsers') extras.push(`Watch user: ${val}`);
      else extras.push(val);
    }
    const mergedPrompt = extras.length ? `${prompt.trim()}\n${extras.join('\n')}` : prompt.trim();
    setPrompt(mergedPrompt);
    await submitDeploy(mergedPrompt, true);
  };

  const handleToggleEnabled = async (agent: TaskAgent, enabled: boolean) => {
    try {
      const res = await api.updateTaskAgent(agent.id, { enabled });
      setAgents((prev) => prev.map((a) => (a.id === agent.id ? res.agent : a)));
      await loadTaskAgents();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const handleRunNow = async (agent: TaskAgent) => {
    setRunningId(agent.id);
    try {
      const res = await api.runTaskAgent(agent.id, { triggerType: 'manual' });
      onNotify(t('ta.startedRunToast', { name: agent.name }));
      await loadTaskAgents();
      await onRefresh();
      if (res.sessionId) {
        onOpenSession(res.sessionId);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    } finally {
      setRunningId(null);
    }
  };

  const handleSaveInlineEdit = async (agent: TaskAgent) => {
    const clean = editPrompt.trim();
    if (!clean) return;
    setSavingEdit(true);
    try {
      const res = await api.updateTaskAgent(agent.id, {
        replanFromPrompt: true,
        prompt: clean,
        enabledMcpIds: agent.mcpServers.filter((s) => s.enabled).map((s) => s.id),
      });
      setAgents((prev) => prev.map((a) => (a.id === agent.id ? res.agent : a)));
      setEditingId(null);
      onNotify(t('ta.savedToast', { name: res.agent.name }));
      await loadTaskAgents();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteAgent = async (agent: TaskAgent) => {
    if (!window.confirm(t('ta.deleteConfirm', { name: agent.name }))) return;
    try {
      await api.deleteTaskAgent(agent.id);
      setAgents((prev) => prev.filter((a) => a.id !== agent.id));
      onNotify(t('ta.deletedToast', { name: agent.name }));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('common.error'), true);
    }
  };

  const pendingInboxTotal =
    captures.filter((c) => c.status === 'pending').length + proposals.length;

  const configuredMcps = registry?.servers ?? [];
  const tgListenerLive = Boolean(integrations?.telegramUserMcp.listenerActive);

  const formatTriggerLabel = (agent: TaskAgent) => {
    if (agent.triggerMode === 'schedule') {
      return t('ta.intervalEvery', { min: agent.scheduleIntervalMin });
    }
    if (agent.triggerMode === 'event') {
      if (agent.eventSource === 'telegram_message') {
        return tgListenerLive && agent.enabled
          ? t('ta.tgListenerLive')
          : `${t('ta.modeEvent')} · TelegramMCP`;
      }
      if (agent.eventSource === 'notion_mention') return `${t('ta.modeEvent')} · NotionMCP`;
      if (agent.eventSource === 'inbox_capture') return `${t('ta.modeEvent')} · Inbox`;
      return `${t('ta.modeEvent')} · Webhook`;
    }
    return t('ta.modeManual');
  };

  return (
    <div className="ta-simple-root">
      {/* 1. SINGLE TOP LAYER: CONNECTED MCP SERVERS FROM SETTINGS -> MCP */}
      <div className="ta-conn-strip card">
        <div className="ta-conn-items">
          {/* Always-on built-in my-tasks MCP */}
          <div className="ta-conn-chip is-selected is-fixed">
            <span className="ta-conn-chip-main">
              <AgentStatusDot status="online" size={7} />
              <span className="ta-conn-name">my-tasks</span>
            </span>
          </div>

          {/* Only MCP servers configured in Settings -> MCP */}
          {configuredMcps.map((srv) => {
            const isPicked = selectedMcps.includes(srv.id);
            return (
              <div
                key={srv.id}
                className={`ta-conn-chip${isPicked ? ' is-selected' : ''}${
                  !srv.enabled ? ' is-disabled' : ''
                }`}
              >
                <button
                  type="button"
                  className="ta-conn-chip-main"
                  onClick={() => toggleMcpChip(srv.id)}
                  aria-pressed={isPicked}
                  title={srv.id}
                >
                  <AgentStatusDot status={srv.connected ? 'online' : 'offline'} size={7} />
                  {srv.managed === 'telegram' ? (
                    <Send size={13} aria-hidden="true" />
                  ) : srv.managed === 'notion' ? (
                    <FileText size={13} aria-hidden="true" />
                  ) : (
                    <Wrench size={13} aria-hidden="true" />
                  )}
                  <span className="ta-conn-name">{srv.id}</span>
                  {srv.accountLabel && <span className="ta-conn-sub">{srv.accountLabel}</span>}
                  {!srv.connected && (
                    <span className="ta-conn-sub">
                      {srv.enabled ? t('mcp.loginRequired') : t('ta.paused')}
                    </span>
                  )}
                </button>
              </div>
            );
          })}

          <button
            type="button"
            className="ta-starter-pill"
            onClick={onOpenMcpSettings}
            title={t('mcp.manageMcps')}
          >
            <Plus size={12} aria-hidden="true" />
            MCP
          </button>
        </div>

        {/* Workers | Inbox toggle */}
        <div className="pill-group" role="tablist" aria-label="AI Task Agent views">
          <button
            type="button"
            role="tab"
            className="pill-btn"
            aria-selected={subTab === 'workers'}
            aria-pressed={subTab === 'workers'}
            onClick={() => setSubTab('workers')}
          >
            <Bot size={13} aria-hidden="true" />
            {t('ta.tabWorkers', { count: agents.length })}
          </button>
          <button
            type="button"
            role="tab"
            className="pill-btn"
            aria-selected={subTab === 'inbox'}
            aria-pressed={subTab === 'inbox'}
            onClick={() => setSubTab('inbox')}
          >
            <Inbox size={13} aria-hidden="true" />
            {t('ta.tabInbox', { count: pendingInboxTotal })}
          </button>
        </div>
      </div>

      {subTab === 'inbox' ? (
        <InboxTriageView
          captures={captures}
          proposals={proposals}
          status={status}
          captureFilter={captureFilter}
          onChangeCaptureFilter={onChangeCaptureFilter}
          onRefresh={onRefresh}
          onNotify={onNotify}
          onOpenSettings={onOpenMcpSettings}
        />
      ) : (
        <>
          {/* 2. SINGLE HERO PROMPT COMPOSER */}
          <div className="ta-prompt-shell card">
            <textarea
              className="ta-prompt-textarea"
              rows={3}
              value={prompt}
              placeholder={t('ta.promptPlaceholder')}
              aria-label={t('ta.promptPlaceholder')}
              onChange={(e) => {
                setPrompt(e.target.value);
                if (preflight) setPreflight(null);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isImeComposing(e)) {
                  e.preventDefault();
                  void submitDeploy(prompt, false);
                }
              }}
            />

            <div className="ta-prompt-toolbar">
              <div className="ta-prompt-left">
                <CombinedModelSelector
                  providers={providers}
                  selectedProvider={provider}
                  selectedModel={model}
                  onSelect={(p, m) => {
                    setProvider(p);
                    setModel(m);
                  }}
                  onRefreshProviders={onRefreshProviders}
                  placement="bottom"
                  variant="composer"
                />

                <button
                  type="button"
                  className="ta-starter-pill"
                  onClick={() => {
                    setPrompt(t('ta.starterTelegramPrompt'));
                    setPreflight(null);
                  }}
                >
                  <Send size={11} aria-hidden="true" />
                  TelegramMCP
                </button>

                <button
                  type="button"
                  className="ta-starter-pill"
                  onClick={() => {
                    setPrompt(t('ta.starterNotionPrompt'));
                    setPreflight(null);
                  }}
                >
                  <FileText size={11} aria-hidden="true" />
                  NotionMCP
                </button>
              </div>

              <button
                type="button"
                className="btn btn--primary btn--sm"
                disabled={!prompt.trim() || deploying}
                onClick={() => void submitDeploy(prompt, false)}
              >
                {deploying ? (
                  <>
                    <Sparkles size={13} aria-hidden="true" />
                    {t('ta.deploying')}
                  </>
                ) : (
                  <>
                    <ArrowUp size={14} aria-hidden="true" />
                    {t('ta.deployWorker')}
                  </>
                )}
              </button>
            </div>

            {/* PRE-FLIGHT CHECK: MISSING MCPs OR FOLLOW-UP QUESTIONS */}
            {preflight && (
              <div className="ta-preflight-panel" role="region" aria-label="Job pre-flight check">
                {preflight.missingMcps.length > 0 && (
                  <div className="ta-preflight-block ta-preflight-block--error">
                    <div className="ta-preflight-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <AlertTriangle size={14} aria-hidden="true" />
                        <strong>{t('ta.preflightMcpMissingTitle')}</strong>
                      </span>
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        onClick={onOpenMcpSettings}
                      >
                        <Settings size={12} aria-hidden="true" />
                        {t('ta.openMcpSettings')}
                      </button>
                    </div>
                    <ul className="ta-preflight-list">
                      {preflight.missingMcps.map((m) => (
                        <li key={m.id}>
                          <code>{m.id}</code> — {m.reason}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {preflight.missingMcps.length === 0 && preflight.questions.length > 0 && (
                  <div className="ta-preflight-block">
                    <div className="ta-preflight-head">
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <Sparkles size={14} aria-hidden="true" />
                        <strong>{t('ta.preflightQuestionsTitle')}</strong>
                      </span>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        onClick={() => setPreflight(null)}
                        aria-label={t('common.close')}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </div>

                    <div className="form-stack" style={{ gap: 10 }}>
                      {preflight.questions.map((q) => (
                        <div key={q.id}>
                          <label htmlFor={`pf-${q.id}`} style={{ fontSize: 12.5 }}>
                            {q.question}
                          </label>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <input
                              id={`pf-${q.id}`}
                              type="text"
                              placeholder={q.placeholder}
                              value={answers[q.id] ?? ''}
                              onChange={(e) =>
                                setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              style={{ flex: 1, minWidth: 200 }}
                            />
                            {(q.suggestions ?? []).map((sug) => (
                              <button
                                key={sug}
                                type="button"
                                className="ta-starter-pill"
                                onClick={() =>
                                  setAnswers((prev) => ({ ...prev, [q.id]: sug }))
                                }
                              >
                                {sug}
                              </button>
                            ))}
                          </div>
                        </div>
                      ))}

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => setPreflight(null)}
                        >
                          {t('common.cancel')}
                        </button>
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          disabled={deploying}
                          onClick={() => void handleAnswerAndDeploy()}
                        >
                          <Check size={13} aria-hidden="true" />
                          {t('ta.confirmDeploy')}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3. ACTIVE WORKERS LIST */}
          <div className="ta-workers-section">
            {loading && agents.length === 0 ? (
              <div className="empty-state">{t('common.loading')}</div>
            ) : agents.length === 0 ? (
              <div className="empty-state">
                <Bot size={22} aria-hidden="true" />
                <p>{t('ta.emptyWorkers')}</p>
              </div>
            ) : (
              agents.map((agent) => {
                const isEditing = editingId === agent.id;
                const isRunning = runningId === agent.id || agent.lastRunStatus === 'running';
                const latestRun = runs.find((r) => r.agentId === agent.id);
                const targets = [
                  ...(agent.config.assigners ?? []),
                  ...(agent.config.notionWatchUsers ?? []),
                ].filter((v, i, arr) => arr.indexOf(v) === i);

                return (
                  <article
                    key={agent.id}
                    className={`ta-worker-card card${agent.enabled ? ' is-active' : ''}`}
                  >
                    <div className="ta-worker-head">
                      <div className="ta-worker-identity">
                        <AgentStatusDot
                          status={
                            isRunning
                              ? 'running'
                              : agent.lastRunStatus === 'error'
                              ? 'error'
                              : agent.enabled
                              ? 'online'
                              : 'idle'
                          }
                          size={8}
                        />
                        <h3 className="ta-worker-name">{agent.name}</h3>

                        <span className="ta-mini-pill">
                          {agent.triggerMode === 'event' ? (
                            <Radio size={11} aria-hidden="true" />
                          ) : agent.triggerMode === 'schedule' ? (
                            <CalendarClock size={11} aria-hidden="true" />
                          ) : (
                            <Zap size={11} aria-hidden="true" />
                          )}
                          {formatTriggerLabel(agent)}
                        </span>

                        {agent.mcpServers
                          .filter((s) => s.enabled)
                          .map((s) => (
                            <span key={s.id} className="ta-mini-pill ta-mini-pill--mono">
                              {s.id === 'telegram-user'
                                ? 'TelegramMCP'
                                : s.id === 'notion'
                                ? 'NotionMCP'
                                : s.id}
                            </span>
                          ))}

                        {targets.map((handle) => (
                          <span key={handle} className="ta-mini-pill ta-mini-pill--accent">
                            {handle}
                          </span>
                        ))}
                      </div>

                      <div className="ta-worker-controls">
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={isRunning}
                          onClick={() => handleRunNow(agent)}
                          title={t('ta.runNow')}
                        >
                          <Play size={13} aria-hidden="true" />
                          {isRunning ? t('ta.running') : t('ta.runNow')}
                        </button>

                        {agent.lastSessionId && (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => onOpenSession(agent.lastSessionId!)}
                            title={t('ta.viewSession')}
                          >
                            <ExternalLink size={13} aria-hidden="true" />
                            {t('ta.viewSession')}
                          </button>
                        )}

                        {!isEditing && (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => {
                              setEditingId(agent.id);
                              setEditPrompt(agent.steps.join('\n'));
                            }}
                            aria-label={t('inbox.edit')}
                            title={t('inbox.edit')}
                          >
                            <Edit3 size={13} aria-hidden="true" />
                          </button>
                        )}

                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => handleDeleteAgent(agent)}
                          aria-label={t('common.delete')}
                          title={t('common.delete')}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>

                        <input
                          type="checkbox"
                          {...({ switch: '' } as Record<string, string>)}
                          checked={agent.enabled}
                          aria-label={`${agent.name} active`}
                          onChange={(e) => handleToggleEnabled(agent, e.target.checked)}
                        />
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="ta-worker-edit">
                        <textarea
                          rows={3}
                          value={editPrompt}
                          onChange={(e) => setEditPrompt(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !isImeComposing(e)) {
                              e.preventDefault();
                              void handleSaveInlineEdit(agent);
                            }
                          }}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={() => setEditingId(null)}
                          >
                            <X size={13} aria-hidden="true" />
                            {t('common.cancel')}
                          </button>
                          <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={savingEdit || !editPrompt.trim()}
                            onClick={() => void handleSaveInlineEdit(agent)}
                          >
                            <Check size={13} aria-hidden="true" />
                            {savingEdit ? t('common.saving') : t('common.save')}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="ta-worker-prompt">{agent.steps.join(' ')}</p>
                    )}

                    {(agent.lastRunSummary || latestRun?.startedAt) && (
                      <div className="ta-worker-foot">
                        <span className="paseo-truncate">
                          {agent.lastRunSummary || latestRun?.error || latestRun?.status}
                        </span>
                        {agent.lastRunAt && (
                          <span style={{ flexShrink: 0, opacity: 0.7 }}>
                            {formatRelativeTime(agent.lastRunAt, locale)}
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}
