import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Plus, RefreshCw } from 'lucide-react';
import type {
  AgentAccessMode,
  AgentEffortLevel,
  AgentProviderId,
  AgentProviderInfo,
  AgentSession,
  AgentTimelineEvent,
  ConcreteAgentProviderId,
} from '../../../shared/types';
import { ModalDialog } from '../../components/ModalDialog';
import { api } from '../../lib/api';
import { AgentStreamView } from '../agent-stream/AgentStreamView';
import { PROVIDER_DISPLAY_NAME, ProviderIcon } from '../components/icons/ProviderIcons';
import { AgentStatusDot } from '../components/ui/AgentStatusDot';
import { StatusBadge } from '../components/ui/StatusBadge';
import { AgentComposer } from '../composer/AgentComposer';
import { useI18n } from '../i18n';

interface AgentWorkspaceScreenProps {
  session: AgentSession | null;
  providers: AgentProviderInfo[];
  selectedProvider: AgentProviderId;
  selectedModel: string | null;
  effort: AgentEffortLevel;
  accessMode: AgentAccessMode;
  fastMode: boolean;
  onSelectModel: (p: AgentProviderId, modelId: string | null) => void;
  onChangeEffort: (effort: AgentEffortLevel) => void;
  onChangeAccessMode: (mode: AgentAccessMode) => void;
  onToggleFastMode: () => void;
  onRefreshProviders: () => void;
  onOpenQuickCapture: () => void;
  onSessionUpdated: (session: AgentSession) => void;
  onCreateNewSession: (initialPrompt?: string) => Promise<void>;
  onRefreshTasks: () => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

interface HandoffPromptState {
  fromProvider: ConcreteAgentProviderId;
  toProvider: AgentProviderId;
  toConcrete: ConcreteAgentProviderId;
  toModel: string | null;
  pendingPrompt?: string;
}

/**
 * Merges an incoming server event into the session timeline while cleanly replacing
 * any optimistic (negative-id) user_message with the persisted server event.
 */
function mergeIncomingEvent(
  existing: AgentTimelineEvent[],
  incoming: AgentTimelineEvent
): AgentTimelineEvent[] {
  if (existing.some((e) => e.id === incoming.id)) return existing;
  if (incoming.type === 'user_message') {
    const optimisticIdx = existing.findIndex(
      (e) => e.id < 0 && e.type === 'user_message' && e.text === incoming.text
    );
    if (optimisticIdx !== -1) {
      const next = [...existing];
      next[optimisticIdx] = incoming;
      return next;
    }
  }
  return [...existing, incoming];
}

/**
 * Paseo-style CLI Agent Workspace:
 * - Instant optimistic user message rendering (0ms)
 * - Bottom-anchored chat history loading
 * - Live Paseo ContextWindowMeter
 * - Origin provider tagging & explicit cross-provider context handoff choice
 */
export function AgentWorkspaceScreen({
  session,
  providers,
  selectedProvider,
  selectedModel,
  effort,
  accessMode,
  fastMode,
  onSelectModel,
  onChangeEffort,
  onChangeAccessMode,
  onToggleFastMode,
  onRefreshProviders,
  onOpenQuickCapture,
  onSessionUpdated,
  onCreateNewSession,
  onRefreshTasks,
  onNotify,
}: AgentWorkspaceScreenProps) {
  const { t } = useI18n();
  const [liveSession, setLiveSession] = useState<AgentSession | null>(session);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [handoffModal, setHandoffModal] = useState<HandoffPromptState | null>(null);
  const [pendingCarry, setPendingCarry] = useState<{
    sessionId: string;
    forProvider: ConcreteAgentProviderId;
    carry: boolean;
  } | null>(null);

  const activeIdRef = useRef<string | null>(session?.id ?? null);

  // Sync session metadata from parent list without wiping loaded events
  useEffect(() => {
    const nextId = session?.id ?? null;
    if (nextId !== activeIdRef.current) {
      activeIdRef.current = nextId;
      setLiveSession(session);
      setHandoffModal(null);
      setPendingCarry(null);
    } else if (session) {
      setLiveSession((prev) =>
        prev
          ? {
              ...session,
              events: session.events && session.events.length > 0 ? session.events : prev.events,
            }
          : session
      );
    } else {
      setLiveSession(null);
    }
  }, [session]);

  // Fetch full history & subscribe to SSE live event stream for the active session
  useEffect(() => {
    if (!session?.id) {
      setLoadingHistory(false);
      return;
    }

    const sid = session.id;
    let cancelled = false;
    setLoadingHistory(!(session.events && session.events.length > 0));

    api
      .getAgentSession(sid)
      .then(({ session: full }) => {
        if (cancelled) return;
        setLiveSession((prev) => {
          // Preserve any optimistic user message still in flight
          const optimistic = (prev?.id === sid ? prev.events ?? [] : []).filter((e) => e.id < 0);
          let mergedEvents = full.events ?? [];
          for (const opt of optimistic) {
            const alreadyPersisted = mergedEvents.some(
              (e) => e.type === 'user_message' && e.text === opt.text
            );
            if (!alreadyPersisted) mergedEvents = [...mergedEvents, opt];
          }
          return { ...full, events: mergedEvents };
        });
        setLoadingHistory(false);
      })
      .catch(() => {
        if (!cancelled) setLoadingHistory(false);
      });

    const es = new EventSource(api.getAgentStreamUrl(sid));

    es.addEventListener('event', (msg) => {
      try {
        const packet = JSON.parse((msg as MessageEvent).data) as { event: AgentTimelineEvent };
        setLiveSession((prev) => {
          if (!prev || prev.id !== sid) return prev;
          return {
            ...prev,
            events: mergeIncomingEvent(prev.events ?? [], packet.event),
          };
        });
      } catch {
        // ignore parse glitch
      }
    });

    es.addEventListener('status', (msg) => {
      try {
        const packet = JSON.parse((msg as MessageEvent).data) as { session: AgentSession };
        setLiveSession((prev) => {
          const merged = prev
            ? { ...packet.session, events: prev.events ?? [] }
            : packet.session;
          onSessionUpdated(merged);
          return merged;
        });
        if (packet.session.status === 'completed') {
          onRefreshTasks();
        }
      } catch {
        // ignore
      }
    });

    return () => {
      cancelled = true;
      es.close();
    };
  }, [session?.id, onRefreshTasks, onSessionUpdated]);

  const resolveConcrete = useCallback(
    (p: AgentProviderId): ConcreteAgentProviderId | null => {
      if (p !== 'auto') return p;
      return providers.find((item) => item.installed)?.id ?? null;
    },
    [providers]
  );

  const currentConcreteProvider: ConcreteAgentProviderId | null =
    liveSession?.resolvedProvider ?? liveSession?.originProvider ?? null;

  const hasHistory = useMemo(
    () =>
      (liveSession?.events ?? []).some(
        (e) => e.type === 'user_message' || e.type === 'assistant_text'
      ),
    [liveSession?.events]
  );

  // Intercept model/provider switches on an existing conversation to ask about context handoff
  const handleComposerSelectModel = useCallback(
    (nextProvider: AgentProviderId, nextModel: string | null) => {
      const nextConcrete = resolveConcrete(nextProvider);
      if (
        liveSession &&
        hasHistory &&
        currentConcreteProvider &&
        nextConcrete &&
        nextConcrete !== currentConcreteProvider
      ) {
        setHandoffModal({
          fromProvider: currentConcreteProvider,
          toProvider: nextProvider,
          toConcrete: nextConcrete,
          toModel: nextModel,
        });
        return;
      }
      setPendingCarry(null);
      onSelectModel(nextProvider, nextModel);
    },
    [currentConcreteProvider, hasHistory, liveSession, onSelectModel, resolveConcrete]
  );

  const dispatchSend = useCallback(
    async (
      prompt: string,
      opts?: {
        provider?: AgentProviderId;
        model?: string | null;
        carryContext?: boolean;
      }
    ) => {
      const targetProvider = opts?.provider ?? selectedProvider;
      const targetModel = opts?.model !== undefined ? opts.model : selectedModel;
      const optimisticId = -Date.now();
      const nowIso = new Date().toISOString();

      // Draft view (no existing session yet) -> show optimistic bubble immediately
      if (!liveSession) {
        const draftSession: AgentSession = {
          id: 'draft',
          title: prompt.slice(0, 56),
          provider: targetProvider,
          originProvider: resolveConcrete(targetProvider),
          resolvedProvider: resolveConcrete(targetProvider),
          model: targetModel,
          contextUsage: null,
          cwd: '~',
          status: 'running',
          externalSessionId: null,
          requiresAttention: false,
          lastError: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          events: [
            {
              id: optimisticId,
              sessionId: 'draft',
              type: 'user_message',
              text: prompt,
              createdAt: nowIso,
            },
          ],
        };
        setLiveSession(draftSession);
        await onCreateNewSession(prompt);
        return;
      }

      const sid = liveSession.id;
      const optimisticEvent: AgentTimelineEvent = {
        id: optimisticId,
        sessionId: sid,
        type: 'user_message',
        text: prompt,
        createdAt: nowIso,
      };

      // Optimistic 0ms update BEFORE HTTP roundtrip
      setLiveSession((prev) =>
        prev && prev.id === sid
          ? {
              ...prev,
              status: 'running',
              lastError: null,
              events: [...(prev.events ?? []), optimisticEvent],
            }
          : prev
      );
      setPendingCarry(null);

      try {
        const res = await api.sendAgentPrompt(sid, prompt, {
          provider: targetProvider,
          model: targetModel,
          effort,
          accessMode,
          attachTasksContext: !fastMode,
          carryContext: opts?.carryContext,
        });
        setLiveSession((prev) => {
          if (!prev || prev.id !== sid) return res.session;
          // Merge server events with any SSE events that arrived during the HTTP roundtrip
          let merged = res.session.events ?? [];
          for (const ev of prev.events ?? []) {
            if (ev.id > 0) merged = mergeIncomingEvent(merged, ev);
          }
          return { ...res.session, events: merged };
        });
        onSessionUpdated(res.session);
      } catch (err) {
        // Revert optimistic bubble on failure
        setLiveSession((prev) =>
          prev && prev.id === sid
            ? {
                ...prev,
                status: 'idle',
                events: (prev.events ?? []).filter((e) => e.id !== optimisticId),
              }
            : prev
        );
        onNotify(err instanceof Error ? err.message : t('agent.sendError'), true);
      }
    },
    [
      accessMode,
      effort,
      fastMode,
      liveSession,
      onCreateNewSession,
      onNotify,
      onSessionUpdated,
      resolveConcrete,
      selectedModel,
      selectedProvider,
      t,
    ]
  );

  const handleSend = useCallback(
    async (prompt: string) => {
      const targetConcrete = resolveConcrete(selectedProvider);
      const isCrossProvider = Boolean(
        liveSession &&
          hasHistory &&
          currentConcreteProvider &&
          targetConcrete &&
          targetConcrete !== currentConcreteProvider
      );

      if (isCrossProvider && targetConcrete && currentConcreteProvider) {
        if (pendingCarry && pendingCarry.sessionId === liveSession!.id && pendingCarry.forProvider === targetConcrete) {
          await dispatchSend(prompt, { carryContext: pendingCarry.carry });
          return;
        }
        // User switched provider earlier (e.g. from Home) and now sends here -> ask first!
        setHandoffModal({
          fromProvider: currentConcreteProvider,
          toProvider: selectedProvider,
          toConcrete: targetConcrete,
          toModel: selectedModel,
          pendingPrompt: prompt,
        });
        return;
      }

      await dispatchSend(prompt);
    },
    [
      currentConcreteProvider,
      dispatchSend,
      hasHistory,
      liveSession,
      pendingCarry,
      resolveConcrete,
      selectedModel,
      selectedProvider,
    ]
  );

  const confirmHandoffChoice = (carry: boolean) => {
    if (!handoffModal) return;
    const choice = handoffModal;
    setHandoffModal(null);
    onSelectModel(choice.toProvider, choice.toModel);

    if (choice.pendingPrompt) {
      void dispatchSend(choice.pendingPrompt, {
        provider: choice.toProvider,
        model: choice.toModel,
        carryContext: carry,
      });
    } else if (liveSession) {
      setPendingCarry({
        sessionId: liveSession.id,
        forProvider: choice.toConcrete,
        carry,
      });
    }
  };

  const handleStop = async () => {
    if (!liveSession || liveSession.id === 'draft') return;
    try {
      const res = await api.stopAgentSession(liveSession.id);
      setLiveSession((prev) =>
        prev ? { ...res.session, events: prev.events ?? res.session.events } : res.session
      );
      onSessionUpdated(res.session);
      onNotify(t('agent.stoppedToast'));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : t('agent.stopError'), true);
    }
  };

  const effectiveSession: AgentSession = liveSession ?? {
    id: 'draft',
    title: t('agent.newSessionTitle'),
    provider: selectedProvider,
    originProvider: resolveConcrete(selectedProvider),
    resolvedProvider: null,
    model: selectedModel,
    contextUsage: null,
    cwd: '~',
    status: 'idle',
    externalSessionId: null,
    requiresAttention: false,
    lastError: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    events: [],
  };

  const originProv = effectiveSession.originProvider ?? effectiveSession.resolvedProvider ?? effectiveSession.provider;
  const activeProv = effectiveSession.resolvedProvider ?? effectiveSession.provider;
  const switchedFromOrigin =
    Boolean(effectiveSession.originProvider) &&
    Boolean(effectiveSession.resolvedProvider) &&
    effectiveSession.originProvider !== effectiveSession.resolvedProvider;

  const activeModelDisplay = effectiveSession.model || selectedModel;
  const headerBadgeLabel = switchedFromOrigin
    ? `${PROVIDER_DISPLAY_NAME[originProv]} → ${PROVIDER_DISPLAY_NAME[activeProv]}${
        activeModelDisplay ? ` · ${activeModelDisplay}` : ''
      }`
    : activeModelDisplay && activeProv !== 'auto'
    ? `${PROVIDER_DISPLAY_NAME[originProv]} · ${activeModelDisplay}`
    : PROVIDER_DISPLAY_NAME[originProv];

  const handoffNotice =
    pendingCarry && liveSession && pendingCarry.sessionId === liveSession.id
      ? pendingCarry.carry
        ? t('agent.handoffBannerCarry', {
            to: PROVIDER_DISPLAY_NAME[pendingCarry.forProvider],
            from: PROVIDER_DISPLAY_NAME[currentConcreteProvider ?? originProv],
          })
        : t('agent.handoffBannerFresh', {
            to: PROVIDER_DISPLAY_NAME[pendingCarry.forProvider],
          })
      : null;

  return (
    <div className="paseo-workspace">
      <header className="paseo-header">
        <div className="paseo-header-left">
          <AgentStatusDot
            status={effectiveSession.status}
            requiresAttention={effectiveSession.requiresAttention}
            size={8}
          />
          <ProviderIcon provider={originProv} size={16} />
          <h1 className="paseo-header-title" id="main-heading" tabIndex={-1}>
            {effectiveSession.title}
          </h1>
          <StatusBadge
            label={headerBadgeLabel}
            variant={effectiveSession.status === 'running' ? 'accent' : 'muted'}
            size="xs"
          />
          {effectiveSession.cwd && effectiveSession.cwd !== '~' && (
            <span
              className="paseo-truncate"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 12,
                color: 'var(--fg-extra-muted)',
                fontFamily: 'var(--font-mono)',
                maxWidth: 240,
              }}
            >
              <FolderOpen size={12} aria-hidden="true" />
              {effectiveSession.cwd.split('/').slice(-2).join('/')}
            </span>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <StatusBadge label="MCP my-tasks" variant="success" size="xs" />
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={onRefreshTasks}
            aria-label={t('agent.syncTasksAria')}
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => onCreateNewSession()}
          >
            <Plus size={13} aria-hidden="true" />
            {t('agent.newSessionBtn')}
          </button>
        </div>
      </header>

      <AgentStreamView
        session={effectiveSession}
        loadingHistory={loadingHistory}
        onSuggestPrompt={(p) => handleSend(p)}
      />

      <AgentComposer
        provider={selectedProvider}
        selectedModel={selectedModel}
        effort={effort}
        accessMode={accessMode}
        fastMode={fastMode}
        contextUsage={effectiveSession.contextUsage}
        handoffNotice={handoffNotice}
        providers={providers}
        isRunning={effectiveSession.status === 'running'}
        onSelectModel={handleComposerSelectModel}
        onChangeEffort={onChangeEffort}
        onChangeAccessMode={onChangeAccessMode}
        onToggleFastMode={onToggleFastMode}
        onRefreshProviders={onRefreshProviders}
        onOpenQuickCapture={onOpenQuickCapture}
        onSend={handleSend}
        onStop={handleStop}
      />

      {/* Cross-provider Context Handoff Confirmation */}
      <ModalDialog
        open={Boolean(handoffModal)}
        onClose={() => setHandoffModal(null)}
        title={
          handoffModal
            ? t('agent.handoffTitle', {
                from: PROVIDER_DISPLAY_NAME[handoffModal.fromProvider],
                to: PROVIDER_DISPLAY_NAME[handoffModal.toConcrete],
              })
            : ''
        }
        footer={
          <>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => setHandoffModal(null)}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => confirmHandoffChoice(false)}
            >
              {t('agent.handoffFresh')}
            </button>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => confirmHandoffChoice(true)}
            >
              {t('agent.handoffCarry')}
            </button>
          </>
        }
      >
        {handoffModal && (
          <p style={{ margin: 0, fontSize: 14, color: 'var(--fg-muted)', lineHeight: 1.55 }}>
            {t('agent.handoffBody', {
              from: PROVIDER_DISPLAY_NAME[handoffModal.fromProvider],
              to: PROVIDER_DISPLAY_NAME[handoffModal.toConcrete],
            })}
          </p>
        )}
      </ModalDialog>
    </div>
  );
}
