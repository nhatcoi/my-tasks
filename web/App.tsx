import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import type {
  AgentAccessMode,
  AgentCreatePreferences,
  AgentEffortLevel,
  AgentProviderId,
  AgentProviderInfo,
  AgentSession,
  Capture,
  CaptureStatus,
  DailyBrief,
  IntegrationStatus,
  Proposal,
  Task,
  TaskStatus,
} from '../shared/types';
import { AiTaskAgentView } from './components/AiTaskAgentView';
import { AllTasksView } from './components/AllTasksView';
import { KanbanView } from './components/KanbanView';
import { QuickCaptureModal } from './components/QuickCaptureModal';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { TaskDetailModal } from './components/TaskDetailModal';
import { TodayView } from './components/TodayView';
import { UpcomingView } from './components/UpcomingView';
import { api } from './lib/api';
import { formatTodayHeading } from './lib/dates';
import { applyThemePreference, readStoredTheme } from './lib/theme';
import {
  loadLocalAgentPreferences,
  mergeAgentSelection,
  mergeProviderOptions,
  normalizeAgentPreferences,
  resolveOptionsForProvider,
  resolveSelectedModelForProvider,
  saveLocalAgentPreferences,
} from './src/provider-selection/preferences';
import { AgentWorkspaceScreen } from './src/screens/AgentWorkspaceScreen';
import { CopilotHomeScreen } from './src/screens/CopilotHomeScreen';
import { AppSidebar, type AppView } from './src/sidebar/AppSidebar';
import {
  applyWallpaperPreset,
  readCustomWallpaper,
  readStoredWallpaper,
  type WallpaperPreset,
} from './src/styles/theme';
import { resolveAssetUrl } from './src/lib/daemon';
import {
  HOME_LAYOUT_STORAGE_KEY,
  loadHomeLayout,
  type HomeLayoutConfig,
} from './src/lib/home-layout';
import { useI18n, type TranslationKey } from './src/i18n';

const VIEW_TITLE_KEYS: Record<AppView, TranslationKey> = {
  home: 'view.homeTitle',
  agent: 'view.agentTitle',
  today: 'view.todayTitle',
  inbox: 'view.inboxTitle',
  upcoming: 'view.upcomingTitle',
  kanban: 'view.kanbanTitle',
  all: 'view.allTitle',
};

const WALLPAPER_ORDER: WallpaperPreset[] = ['alpine', 'aurora', 'dusk', 'nordic', 'minimal'];

export function App() {
  const { locale, t } = useI18n();
  const isSidePanel = typeof window !== 'undefined' && window.location.hash === '#sidepanel';
  const [activeView, setActiveView] = useState<AppView>(isSidePanel ? 'today' : 'home');
  const [sidebarExpanded, setSidebarExpanded] = useState(false);
  const [wallpaper, setWallpaper] = useState<WallpaperPreset>(() => readStoredWallpaper());
  const [customWallpaper, setCustomWallpaper] = useState<string>(() => readCustomWallpaper());
  const [homeLayout, setHomeLayout] = useState<HomeLayoutConfig>(() => loadHomeLayout());

  // Core data
  const [daemonOnline, setDaemonOnline] = useState(true);
  const [brief, setBrief] = useState<DailyBrief | null>(null);
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [captures, setCaptures] = useState<Capture[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [captureFilter, setCaptureFilter] = useState<CaptureStatus | 'all'>('pending');

  // Local Agent CLI Daemon state (Paseo-style + remembered provider & per-provider model)
  const [providers, setProviders] = useState<AgentProviderInfo[]>([]);
  const [agentPrefs, setAgentPrefs] = useState<AgentCreatePreferences>(() =>
    loadLocalAgentPreferences()
  );
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  const selectedProvider = agentPrefs.provider;
  const selectedModel = useMemo(
    () => resolveSelectedModelForProvider(agentPrefs, providers, selectedProvider),
    [agentPrefs, providers, selectedProvider]
  );
  const { effort: selectedEffort, accessMode: selectedAccessMode, fastMode: selectedFastMode } =
    useMemo(
      () => resolveOptionsForProvider(agentPrefs, providers, selectedProvider),
      [agentPrefs, providers, selectedProvider]
    );

  // Modals & toast
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickMode, setQuickMode] = useState<'capture' | 'task'>('capture');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('appearance');
  const openSettings = useCallback((tab: SettingsTab = 'appearance') => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const [detailTaskId, setDetailTaskId] = useState<number | null>(null);
  const [toast, setToast] = useState<{ text: string; isError: boolean } | null>(null);

  const notify = useCallback((text: string, isError = false) => {
    setToast({ text, isError });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(t);
  }, [toast]);

  // Sync theme & remembered model across tabs via storage event
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'color-scheme') {
        applyThemePreference(readStoredTheme());
      } else if (e.key === 'my-tasks.agent-preferences.v1') {
        setAgentPrefs(loadLocalAgentPreferences());
      } else if (e.key === HOME_LAYOUT_STORAGE_KEY) {
        setHomeLayout(loadHomeLayout());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    document.title = `${t(VIEW_TITLE_KEYS[activeView])} | My Tasks`;
  }, [activeView, t]);

  // Global shortcut: Ctrl/Cmd + K to open Quick Capture
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setQuickMode('capture');
        setQuickOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshProviders = useCallback(async (force = false) => {
    try {
      const { providers: list } = await api.listAgentProviders(force);
      setProviders(list);
    } catch {
      // daemon may be offline
    }
  }, []);

  // Hydrate remembered provider + per-provider models from backend SQLite on startup
  useEffect(() => {
    api
      .getAgentPreferences()
      .then(({ preferences }) => {
        const normalized = normalizeAgentPreferences(preferences);
        setAgentPrefs((local) => {
          // Prefer server prefs if set, while preserving any extra local per-provider entries
          const merged: AgentCreatePreferences = {
            provider:
              normalized.provider !== 'auto' || Object.keys(normalized.providerPreferences).length > 0
                ? normalized.provider
                : local.provider,
            providerPreferences: {
              ...local.providerPreferences,
              ...normalized.providerPreferences,
            },
          };
          saveLocalAgentPreferences(merged);
          return merged;
        });
      })
      .catch(() => {});
  }, []);

  const handleSelectModel = useCallback(
    (provider: AgentProviderId, modelId: string | null) => {
      setAgentPrefs((prev) => {
        const next = mergeAgentSelection(prev, provider, modelId);
        saveLocalAgentPreferences(next);
        api
          .saveAgentPreferences({
            provider: next.provider,
            model: modelId,
            providerPreferences: next.providerPreferences,
          })
          .catch(() => {});
        return next;
      });

      // Also update active idle/completed session config if currently in Agent view
      if (activeSessionId && activeView === 'agent') {
        const cur = sessions.find((s) => s.id === activeSessionId);
        if (cur && cur.status !== 'running') {
          api
            .updateAgentSession(activeSessionId, { provider, model: modelId })
            .then(({ session }) => {
              setSessions((prev) => [session, ...prev.filter((s) => s.id !== session.id)]);
            })
            .catch(() => {});
        }
      }
    },
    [activeSessionId, activeView, sessions]
  );

  const handleUpdateProviderOptions = useCallback(
    (patch: { effort?: AgentEffortLevel; accessMode?: AgentAccessMode; fastMode?: boolean }) => {
      setAgentPrefs((prev) => {
        const next = mergeProviderOptions(prev, prev.provider, providers, patch);
        saveLocalAgentPreferences(next);
        api
          .saveAgentPreferences({
            provider: next.provider,
            effort: patch.effort,
            accessMode: patch.accessMode,
            fastMode: patch.fastMode,
            providerPreferences: next.providerPreferences,
          })
          .catch(() => {});
        return next;
      });
    },
    [providers]
  );

  const refreshAll = useCallback(async () => {
    try {
      const [briefData, statusData, tasksData, capturesData, proposalsData, sessionsData] =
        await Promise.all([
          api.getBrief(),
          api.getStatus(),
          api.listTasks({ status: 'all' }),
          api.listCaptures({ status: captureFilter }),
          api.listProposals('pending'),
          api.listAgentSessions(40),
        ]);
      setDaemonOnline(true);
      setBrief(briefData);
      setStatus(statusData);
      setTasks(tasksData.tasks);
      setCaptures(capturesData.captures);
      setProposals(proposalsData.proposals);
      setSessions(sessionsData.sessions);
      setActiveSessionId((prev) => prev ?? sessionsData.sessions[0]?.id ?? null);
      if (providers.length === 0) {
        refreshProviders(false);
      }
    } catch {
      setDaemonOnline(false);
    }
  }, [captureFilter, providers.length, refreshProviders]);

  useEffect(() => {
    refreshAll();
    refreshProviders(false);
  }, [refreshAll, refreshProviders]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshAll();
      }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const handleToggleDone = async (task: Task) => {
    const nextStatus: TaskStatus = task.status === 'done' ? 'todo' : 'done';
    try {
      await api.updateTask(task.id, { status: nextStatus });
      notify(
        nextStatus === 'done'
          ? t('task.completedToast', { id: task.id, title: task.title })
          : t('task.reopenedToast', { id: task.id, title: task.title })
      );
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : t('task.updateStatusError'), true);
    }
  };

  const handleMoveStatus = async (task: Task, nextStatus: TaskStatus) => {
    try {
      await api.updateTask(task.id, { status: nextStatus });
      await refreshAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : t('task.updateStatusError'), true);
    }
  };

  const handleCreateAgentSession = async (initialPrompt?: string) => {
    try {
      const res = await api.createAgentSession({
        provider: selectedProvider,
        model: selectedModel,
        effort: selectedEffort,
        accessMode: selectedAccessMode,
        attachTasksContext: !selectedFastMode,
        prompt: initialPrompt,
      });
      setSessions((prev) => [res.session, ...prev.filter((s) => s.id !== res.session.id)]);
      setActiveSessionId(res.session.id);
      setActiveView('agent');
      if (res.error) notify(res.error, true);
    } catch (err) {
      notify(err instanceof Error ? err.message : t('agent.startError'), true);
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await api.deleteAgentSession(sessionId);
      setSessions((prev) => {
        const next = prev.filter((s) => s.id !== sessionId);
        if (activeSessionId === sessionId) {
          setActiveSessionId(next[0]?.id ?? null);
        }
        return next;
      });
    } catch {
      // ignore
    }
  };

  const handleCycleWallpaper = () => {
    const idx = WALLPAPER_ORDER.indexOf(wallpaper);
    const next = WALLPAPER_ORDER[(idx + 1) % WALLPAPER_ORDER.length];
    setWallpaper(next);
    applyWallpaperPreset(next);
  };

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? null;
  const isGlassTheme = wallpaper !== 'minimal';

  const backdropStyle =
    wallpaper === 'alpine'
      ? { backgroundImage: `url("${resolveAssetUrl('wallpapers/alpine-twilight.jpg')}")` }
      : wallpaper === 'custom' && customWallpaper
      ? { backgroundImage: `url("${customWallpaper}")` }
      : undefined;

  const backdropModClass =
    wallpaper === 'aurora'
      ? ' copilot-backdrop--aurora'
      : wallpaper === 'dusk'
      ? ' copilot-backdrop--dusk'
      : wallpaper === 'nordic'
      ? ' copilot-backdrop--nordic'
      : wallpaper === 'minimal'
      ? ' copilot-backdrop--minimal'
      : '';

  return (
    <div className={`paseo-app-root${isGlassTheme ? ' paseo-app-root--glass' : ''}`}>
      {/* Global Full-Bleed Wallpaper Layer shared across ALL screens */}
      {isGlassTheme && (
        <>
          <div
            className={`app-global-backdrop${backdropModClass}`}
            style={backdropStyle}
            aria-hidden="true"
          />
          <div
            className={`app-global-veil${activeView !== 'home' ? ' app-global-veil--workspace' : ''}`}
            aria-hidden="true"
          />
        </>
      )}

      <a href="#main-heading" className="skip-link visually-hidden">
        {t('common.skipToMain')}
      </a>

      <AppSidebar
        activeView={activeView}
        expanded={sidebarExpanded}
        glassRail={isGlassTheme}
        onToggleExpand={() => setSidebarExpanded((v) => !v)}
        onSelectView={setActiveView}
        onNewAgentSession={() => handleCreateAgentSession()}
        onOpenQuickCapture={() => {
          setQuickMode('capture');
          setQuickOpen(true);
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        brief={brief}
        status={status}
        daemonOnline={daemonOnline}
        sessions={sessions}
        activeSessionId={activeSessionId}
        onSelectSession={(id) => {
          setActiveSessionId(id);
          setActiveView('agent');
        }}
        onDeleteSession={handleDeleteSession}
      />

      <div className={`paseo-stage${sidebarExpanded ? ' paseo-stage--with-sidebar' : ''}`}>
        {activeView === 'home' ? (
          <CopilotHomeScreen
            brief={brief}
            tasks={tasks}
            providers={providers}
            selectedProvider={selectedProvider}
            selectedModel={selectedModel}
            onSelectModel={handleSelectModel}
            onRefreshProviders={() => refreshProviders(true)}
            wallpaper={wallpaper}
            homeLayout={homeLayout}
            onCycleWallpaper={handleCycleWallpaper}
            daemonOnline={daemonOnline}
            onLaunchAgentPrompt={(prompt) => handleCreateAgentSession(prompt)}
            onToggleTaskDone={handleToggleDone}
            onMoveTaskStatus={handleMoveStatus}
            onOpenTask={(t) => setDetailTaskId(t.id)}
            onOpenQuickCapture={() => {
              setQuickMode('capture');
              setQuickOpen(true);
            }}
            onOpenQuickTask={() => {
              setQuickMode('task');
              setQuickOpen(true);
            }}
            onOpenToday={() => setActiveView('today')}
            onOpenInbox={() => setActiveView('inbox')}
            onOpenSettings={() => setSettingsOpen(true)}
            onToggleSidebar={() => setSidebarExpanded((v) => !v)}
            onSaveArticleToInbox={async (item) => {
              try {
                await api.createCapture({
                  source: 'manual',
                  sender: item.source,
                  content: `${t('home.saveArticlePrefix', { title: item.title })}\n${item.summary}`,
                  sourceUrl: item.url,
                });
                notify(t('task.savedNewsToast', { title: `${item.title.slice(0, 48)}...` }));
                await refreshAll();
              } catch (err) {
                notify(err instanceof Error ? err.message : t('common.error'), true);
              }
            }}
          />
        ) : activeView === 'agent' ? (
          <AgentWorkspaceScreen
            session={activeSession}
            providers={providers}
            selectedProvider={selectedProvider}
            selectedModel={selectedModel}
            effort={selectedEffort}
            accessMode={selectedAccessMode}
            fastMode={selectedFastMode}
            onSelectModel={handleSelectModel}
            onChangeEffort={(effort) => handleUpdateProviderOptions({ effort })}
            onChangeAccessMode={(accessMode) => handleUpdateProviderOptions({ accessMode })}
            onToggleFastMode={() => handleUpdateProviderOptions({ fastMode: !selectedFastMode })}
            onRefreshProviders={() => refreshProviders(true)}
            onOpenQuickCapture={() => {
              setQuickMode('capture');
              setQuickOpen(true);
            }}
            onSessionUpdated={(updated) =>
              setSessions((prev) => [updated, ...prev.filter((s) => s.id !== updated.id)])
            }
            onCreateNewSession={handleCreateAgentSession}
            onRefreshTasks={refreshAll}
            onNotify={notify}
          />
        ) : (
          <div className="main-area" style={{ minHeight: '100dvh' }}>
            <header className="topbar">
              <div className="topbar-left">
                <div>
                  <h1 id="main-heading" tabIndex={-1}>
                    {t(VIEW_TITLE_KEYS[activeView])}
                  </h1>
                  {activeView === 'today' && (
                    <div className="topbar-subtitle">{formatTodayHeading(locale)}</div>
                  )}
                </div>
              </div>

              <div className="topbar-actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--icon"
                  onClick={refreshAll}
                  aria-label={t('topbar.refreshData')}
                >
                  <RefreshCw size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => {
                    setQuickMode('task');
                    setQuickOpen(true);
                  }}
                >
                  <Plus size={15} aria-hidden="true" />
                  {t('topbar.newTask')}
                </button>
              </div>
            </header>

            <main className="page-content">
              {!daemonOnline ? (
                <div className="empty-state">
                  <p>
                    <strong>{t('daemon.offlineTitle')}</strong>
                  </p>
                  <p>{t('daemon.offlineBody')}</p>
                </div>
              ) : (
                <>
                  {activeView === 'today' && brief && (
                    <TodayView
                      brief={brief}
                      onToggleDone={handleToggleDone}
                      onOpenTask={(t) => setDetailTaskId(t.id)}
                      onGoInbox={() => setActiveView('inbox')}
                      onRefresh={refreshAll}
                      onNotify={notify}
                    />
                  )}

                  {activeView === 'inbox' && (
                    <AiTaskAgentView
                      captures={captures}
                      proposals={proposals}
                      status={status}
                      providers={providers}
                      defaultProvider={selectedProvider}
                      defaultModel={selectedModel}
                      captureFilter={captureFilter}
                      onChangeCaptureFilter={setCaptureFilter}
                      onRefreshProviders={() => refreshProviders(true)}
                      onRefresh={refreshAll}
                      onOpenSession={(sid) => {
                        setActiveSessionId(sid);
                        setActiveView('agent');
                        refreshAll();
                      }}
                      onNotify={notify}
                      onOpenMcpSettings={() => openSettings('mcp')}
                    />
                  )}

                  {activeView === 'upcoming' && (
                    <UpcomingView
                      tasks={tasks}
                      onToggleDone={handleToggleDone}
                      onOpenTask={(t) => setDetailTaskId(t.id)}
                    />
                  )}

                  {activeView === 'kanban' && (
                    <KanbanView
                      tasks={tasks}
                      onMoveStatus={handleMoveStatus}
                      onOpenTask={(t) => setDetailTaskId(t.id)}
                    />
                  )}

                  {activeView === 'all' && (
                    <AllTasksView
                      tasks={tasks}
                      onToggleDone={handleToggleDone}
                      onOpenTask={(t) => setDetailTaskId(t.id)}
                    />
                  )}
                </>
              )}
            </main>
          </div>
        )}
      </div>

      {/* Modals */}
      <QuickCaptureModal
        open={quickOpen}
        defaultMode={quickMode}
        onClose={() => setQuickOpen(false)}
        onSaved={(msg) => {
          notify(msg);
          refreshAll();
        }}
      />

      <TaskDetailModal
        taskId={detailTaskId}
        onClose={() => setDetailTaskId(null)}
        onUpdated={(msg) => {
          notify(msg);
          refreshAll();
        }}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        status={status}
        providers={providers}
        onRefreshProviders={() => refreshProviders(true)}
        onWallpaperChange={(w, customUrl) => {
          setWallpaper(w);
          if (customUrl !== undefined) setCustomWallpaper(customUrl);
        }}
        homeLayout={homeLayout}
        onHomeLayoutChange={setHomeLayout}
        onUpdated={(msg) => {
          notify(msg);
          refreshAll();
        }}
      />

      {/* Centralized status announcer & visual toast */}
      <div aria-live="polite" aria-atomic="true">
        {toast && !toast.isError && <div className="toast-banner">{toast.text}</div>}
      </div>
      <div aria-live="assertive" aria-atomic="true">
        {toast && toast.isError && (
          <div className="toast-banner toast-banner--error">{toast.text}</div>
        )}
      </div>
    </div>
  );
}
