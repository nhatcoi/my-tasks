import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Calendar,
  CheckCircle2,
  Inbox,
  LayoutGrid,
  Newspaper,
  Palette,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AgentProviderId,
  AgentProviderInfo,
  DailyBrief,
  NewsCategory,
  NewsItem,
  QuickShortcut,
  Task,
  TaskStatus,
} from '../../../shared/types';
import { ModalDialog } from '../../components/ModalDialog';
import { api } from '../../lib/api';
import {
  formatRelativeTime,
  formatTodayHeading,
  getDueBadgeInfo,
  getPriorityMeta,
  getStatusMeta,
} from '../../lib/dates';
import { CombinedModelSelector } from '../components/CombinedModelSelector';
import { ShortcutIcon } from '../components/icons/ShortcutIcon';
import { AgentStatusDot } from '../components/ui/AgentStatusDot';
import { CopilotOmnibar } from '../composer/CopilotOmnibar';
import { useI18n, type TranslationKey } from '../i18n';
import type { HomeLayoutConfig } from '../lib/home-layout';
import { loadShortcuts, saveShortcuts } from '../lib/shortcuts';
import type { WallpaperPreset } from '../styles/theme';

interface CopilotHomeScreenProps {
  brief: DailyBrief | null;
  tasks: Task[];
  providers: AgentProviderInfo[];
  selectedProvider: AgentProviderId;
  selectedModel: string | null;
  onSelectModel: (p: AgentProviderId, modelId: string | null) => void;
  onRefreshProviders: () => void;
  wallpaper: WallpaperPreset;
  homeLayout: HomeLayoutConfig;
  onCycleWallpaper: () => void;
  daemonOnline: boolean;
  onLaunchAgentPrompt: (prompt: string) => void;
  onToggleTaskDone: (task: Task) => void;
  onMoveTaskStatus: (task: Task, status: TaskStatus) => void;
  onOpenTask: (task: Task) => void;
  onOpenQuickCapture: () => void;
  onOpenQuickTask: () => void;
  onOpenToday: () => void;
  onOpenInbox: () => void;
  onOpenSettings: () => void;
  onToggleSidebar: () => void;
  onSaveArticleToInbox: (item: NewsItem) => void;
}

function getGreetingKey(): TranslationKey {
  const hr = new Date().getHours();
  if (hr < 12) return 'home.goodMorning';
  if (hr < 18) return 'home.goodAfternoon';
  return 'home.goodEvening';
}

export function CopilotHomeScreen({
  brief,
  tasks,
  providers,
  selectedProvider,
  selectedModel,
  onSelectModel,
  onRefreshProviders,
  wallpaper,
  homeLayout,
  onCycleWallpaper,
  daemonOnline,
  onLaunchAgentPrompt,
  onToggleTaskDone,
  onMoveTaskStatus,
  onOpenTask,
  onOpenQuickCapture,
  onOpenQuickTask,
  onOpenToday,
  onOpenInbox,
  onOpenSettings,
  onToggleSidebar,
  onSaveArticleToInbox,
}: CopilotHomeScreenProps) {
  const { locale, t } = useI18n();
  const priorityMeta = useMemo(() => getPriorityMeta(locale), [locale]);
  const statusMeta = useMemo(() => getStatusMeta(locale), [locale]);
  const [taskTab, setTaskTab] = useState<'focus' | 'open'>('focus');

  // Quick shortcuts
  const [shortcuts, setShortcuts] = useState<QuickShortcut[]>(() => loadShortcuts());
  const [addShortcutOpen, setAddShortcutOpen] = useState(false);
  const [scTitle, setScTitle] = useState('');
  const [scUrl, setScUrl] = useState('');
  const scTitleId = useId();
  const scUrlId = useId();

  // Bottom News Feed
  const [newsCategory, setNewsCategory] = useState<NewsCategory>('all');
  const [newsItems, setNewsItems] = useState<NewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const loadNews = useCallback(async (cat: NewsCategory, force = false) => {
    setNewsLoading(true);
    try {
      const res = await api.getNews(cat, force);
      setNewsItems(res.items);
    } catch {
      // daemon may be offline
    } finally {
      setNewsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!homeLayout.showNews) return;
    loadNews(newsCategory, false);
  }, [newsCategory, loadNews, homeLayout.showNews]);

  useEffect(() => {
    const onSourcesChanged = () => {
      if (homeLayout.showNews) {
        setFailedImages({});
        loadNews(newsCategory, true);
      }
    };
    window.addEventListener('my-tasks:news-sources-changed', onSourcesChanged);
    return () => window.removeEventListener('my-tasks:news-sources-changed', onSourcesChanged);
  }, [homeLayout.showNews, newsCategory, loadNews]);

  const installedProviders = providers.filter((p) => p.installed);

  // Tasks displayed in the top live tracker table
  const visibleTasks = useMemo(() => {
    if (taskTab === 'focus' && brief) {
      const seen = new Set<number>();
      const merged: Task[] = [];
      for (const list of [brief.overdue, brief.dueToday, brief.inProgress, brief.upcomingSoon]) {
        for (const t of list) {
          if (!seen.has(t.id)) {
            seen.add(t.id);
            merged.push(t);
          }
        }
      }
      if (merged.length > 0) return merged.slice(0, 6);
    }
    return tasks.filter((t) => t.status !== 'done').slice(0, 6);
  }, [taskTab, brief, tasks]);

  const handleAddShortcut = (e: React.FormEvent) => {
    e.preventDefault();
    const title = scTitle.trim();
    let url = scUrl.trim();
    if (!title || !url) return;
    if (!/^https?:\/\//i.test(url)) url = `https://${url}`;

    const palette = ['#20744a', '#3b6fcf', '#d97757', '#7c3aed', '#0284c7', '#e11d48'];
    const next: QuickShortcut[] = [
      ...shortcuts,
      {
        id: `sc-${Date.now()}`,
        title,
        url,
        color: palette[shortcuts.length % palette.length],
      },
    ];
    setShortcuts(next);
    saveShortcuts(next);
    setScTitle('');
    setScUrl('');
    setAddShortcutOpen(false);
  };

  const removeShortcut = (id: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const next = shortcuts.filter((s) => s.id !== id);
    setShortcuts(next);
    saveShortcuts(next);
  };

  const pendingInboxTotal = (brief?.counts.pendingInbox ?? 0) + (brief?.counts.pendingProposals ?? 0);

  return (
    <div className={`copilot-home${wallpaper === 'minimal' ? ' copilot-home--minimal' : ''}`}>
      {/* Top Subtle Utility Bar */}
      <header className="copilot-topbar">
        <div className="copilot-topbar-left">
          <button
            type="button"
            className="copilot-ghost-pill"
            onClick={onToggleSidebar}
            aria-label={t('home.openSidebar')}
            style={{ padding: '0 10px' }}
          >
            <LayoutGrid size={15} aria-hidden="true" />
          </button>

          {/* Paseo Combined Provider + Model Selector */}
          <CombinedModelSelector
            providers={providers}
            selectedProvider={selectedProvider}
            selectedModel={selectedModel}
            onSelect={onSelectModel}
            onRefreshProviders={onRefreshProviders}
            placement="bottom"
            variant="glass"
          />
        </div>

        <div className="copilot-topbar-right">
          <button type="button" className="copilot-ghost-pill" onClick={onOpenSettings}>
            <AgentStatusDot status={daemonOnline ? 'online' : 'offline'} size={7} />
            <span>
              {daemonOnline
                ? t('home.cliCount', { count: installedProviders.length })
                : t('home.offline')}
            </span>
          </button>

          <button
            type="button"
            className="copilot-ghost-pill"
            onClick={onCycleWallpaper}
            aria-label={t('home.changeWallpaper')}
          >
            <Palette size={15} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="copilot-ghost-pill"
            onClick={onOpenSettings}
            aria-label={t('home.openSettings')}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Main 3-Tier Vertical Home Flow: Top Tasks -> Mid Search + Icons -> Bottom News */}
      <main className={`home-flow${!homeLayout.showNews ? ' home-flow--centered' : ''}`}>
        {!homeLayout.showGreeting && (
          <h1 className="visually-hidden" id="main-heading" tabIndex={-1}>
            My Tasks
          </h1>
        )}

        {/* ======================== 1. TOP: GREETING + LIVE TASK BOARD ======================== */}
        {(homeLayout.showGreeting || homeLayout.showTasks) && (
          <section className="home-section" aria-label={t('settings.layoutTasks')}>
            {homeLayout.showGreeting && (
              <div className="home-greeting-bar">
                <div>
                  <h1 className="home-greeting-title" id="main-heading" tabIndex={-1}>
                    {t(getGreetingKey())}
                  </h1>
                  <div className="home-greeting-date">{formatTodayHeading(locale)}</div>
                </div>

                <div className="home-quick-counters">
                  {(brief?.counts.overdue ?? 0) > 0 && (
                    <button type="button" className="home-stat-pill home-stat-pill--danger" onClick={onOpenToday}>
                      {t('home.overdueCount', { count: brief!.counts.overdue })}
                    </button>
                  )}
                  <button type="button" className="home-stat-pill" onClick={onOpenToday}>
                    {t('home.todayDoneCount', {
                      today: brief?.counts.dueToday ?? 0,
                      done: brief?.counts.completedToday ?? 0,
                    })}
                  </button>
                  <button
                    type="button"
                    className={`home-stat-pill${pendingInboxTotal > 0 ? ' home-stat-pill--accent' : ''}`}
                    onClick={onOpenInbox}
                  >
                    <Inbox size={13} aria-hidden="true" />
                    {t('home.inboxCount', { count: pendingInboxTotal })}
                  </button>
                </div>
              </div>
            )}

            {/* Live Task Tracker Table */}
            {homeLayout.showTasks && (
              <div className="home-glass-panel">
                <div className="home-panel-head">
                  <div className="home-panel-tabs" role="tablist" aria-label={t('settings.layoutTasks')}>
                    <button
                      type="button"
                      role="tab"
                      className="home-mini-tab"
                      aria-selected={taskTab === 'focus'}
                      onClick={() => setTaskTab('focus')}
                    >
                      {t('home.focusTab', {
                        count:
                          (brief?.counts.overdue ?? 0) +
                          (brief?.counts.dueToday ?? 0) +
                          (brief?.counts.inProgress ?? 0),
                      })}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      className="home-mini-tab"
                      aria-selected={taskTab === 'open'}
                      onClick={() => setTaskTab('open')}
                    >
                      {t('home.openTab', { count: brief?.counts.totalOpen ?? 0 })}
                    </button>
                  </div>

                  <div className="home-panel-actions">
                    {pendingInboxTotal > 0 && (
                      <button
                        type="button"
                        className="home-mini-btn home-mini-btn--ai"
                        onClick={() => onLaunchAgentPrompt(t('home.triagePrompt'))}
                      >
                        <Sparkles size={12} aria-hidden="true" />
                        {t('home.triageBtn')}
                      </button>
                    )}
                    <button type="button" className="home-mini-btn" onClick={onOpenQuickTask}>
                      <Plus size={13} aria-hidden="true" />
                      {t('home.taskBtn')}
                    </button>
                    <button type="button" className="home-mini-btn" onClick={onOpenToday}>
                      {t('home.allBtn')}
                      <ArrowRight size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {visibleTasks.length === 0 ? (
                  <div className="home-task-empty">
                    <CheckCircle2 size={17} aria-hidden="true" />
                    <span>{t('home.emptyTasks')}</span>
                  </div>
                ) : (
                  <div className="home-task-table-wrap">
                    <table className="home-task-table">
                      <caption className="visually-hidden">{t('settings.layoutTasks')}</caption>
                      <thead>
                        <tr>
                          <th scope="col" style={{ width: 32 }}>
                            <span className="visually-hidden">{t('home.colDone')}</span>
                          </th>
                          <th scope="col">{t('home.colTask')}</th>
                          <th scope="col" style={{ width: 145 }}>{t('home.colDue')}</th>
                          <th scope="col" style={{ width: 92 }}>{t('home.colPriority')}</th>
                          <th scope="col" style={{ width: 122 }}>{t('home.colStatus')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleTasks.map((task) => {
                          const due = getDueBadgeInfo(task.dueAt, task.status, locale);
                          const isDone = task.status === 'done';
                          return (
                            <tr key={task.id} className={due?.tone === 'overdue' ? 'is-overdue' : undefined}>
                              <td>
                                <input
                                  type="checkbox"
                                  checked={isDone}
                                  onChange={() => onToggleTaskDone(task)}
                                  aria-label={t('home.completeTaskAria', { title: task.title })}
                                  style={{ width: 16, height: 16, cursor: 'pointer' }}
                                />
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="home-task-title-btn"
                                  onClick={() => onOpenTask(task)}
                                >
                                  <span className="home-task-id">#{task.id}</span>
                                  <span className="paseo-truncate">{task.title}</span>
                                  {task.sourceSummary && (
                                    <span className="home-task-src">{task.sourceSummary}</span>
                                  )}
                                </button>
                              </td>
                              <td>
                                {due ? (
                                  <span className={`badge badge--${due.tone}`} style={{ fontSize: 11.5 }}>
                                    <Calendar size={11} aria-hidden="true" />
                                    {due.label}
                                  </span>
                                ) : (
                                  <span style={{ opacity: 0.45, fontSize: 12 }}>—</span>
                                )}
                              </td>
                              <td>
                                <span className={`badge ${priorityMeta[task.priority].badgeClass}`} style={{ fontSize: 11.5 }}>
                                  {priorityMeta[task.priority].label}
                                </span>
                              </td>
                              <td>
                                <select
                                  aria-label={t('home.statusTaskAria', { title: task.title })}
                                  className="home-status-select"
                                  value={task.status}
                                  onChange={(e) => onMoveTaskStatus(task, e.target.value as TaskStatus)}
                                >
                                  {(['todo', 'in_progress', 'waiting', 'done'] as TaskStatus[]).map((st) => (
                                    <option key={st} value={st}>
                                      {statusMeta[st].label}
                                    </option>
                                  ))}
                                </select>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* ======================== 2. MIDDLE: SEARCH OMNIBAR + REAL-ICON SHORTCUTS ======================== */}
        {(homeLayout.showSearch || homeLayout.showShortcuts) && (
          <section className="home-mid-section" aria-label={t('home.shortcutsAria')}>
            {homeLayout.showSearch && (
              <CopilotOmnibar
                selectedProvider={selectedProvider}
                selectedModel={selectedModel}
                providers={providers}
                onSubmitAgent={onLaunchAgentPrompt}
                onOpenQuickCapture={onOpenQuickCapture}
              />
            )}

            {homeLayout.showShortcuts && (
              <nav className="shortcuts-dock" aria-label={t('home.shortcutsAria')}>
                {shortcuts.map((sc) => (
                  <a
                    key={sc.id}
                    href={sc.url}
                    target="_blank"
                    rel="noreferrer"
                    className="shortcut-item"
                  >
                    <button
                      type="button"
                      className="shortcut-remove"
                      onClick={(e) => removeShortcut(sc.id, e)}
                      aria-label={t('home.removeShortcut', { title: sc.title })}
                    >
                      <X size={10} aria-hidden="true" />
                    </button>
                    <span className="shortcut-tile">
                      <ShortcutIcon url={sc.url} title={sc.title} color={sc.color} />
                    </span>
                    <span className="shortcut-label">{sc.title}</span>
                  </a>
                ))}

                <button
                  type="button"
                  className="shortcut-item"
                  style={{ background: 'none', border: 'none', padding: 0 }}
                  onClick={() => setAddShortcutOpen(true)}
                >
                  <span className="shortcut-tile shortcut-tile--add">
                    <Plus size={19} aria-hidden="true" />
                  </span>
                  <span className="shortcut-label">{t('common.add')}</span>
                </button>
              </nav>
            )}
          </section>
        )}

        {/* ======================== 3. BOTTOM: NEWS FEED ======================== */}
        {homeLayout.showNews && (
          <section className="home-section" aria-label={t('home.newsTitle')}>
            <div className="home-news-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2 className="home-news-title">
                  <Newspaper size={16} aria-hidden="true" />
                  {t('home.newsTitle')}
                </h2>
                <div className="home-panel-tabs" role="tablist" aria-label={t('home.newsTitle')}>
                  {(
                    [
                      ['all', t('home.newsCatAll')],
                      ['tech', t('home.newsCatTech')],
                      ['vn', t('home.newsCatVn')],
                      ['world', t('home.newsCatWorld')],
                    ] as Array<[NewsCategory, string]>
                  ).map(([cat, label]) => (
                    <button
                      key={cat}
                      type="button"
                      role="tab"
                      className="home-mini-tab"
                      aria-selected={newsCategory === cat}
                      onClick={() => setNewsCategory(cat)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  className="copilot-ghost-pill"
                  style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                  onClick={onOpenSettings}
                  aria-label={t('home.newsSourcesBtn')}
                  title={t('home.newsSourcesBtn')}
                >
                  <SlidersHorizontal size={13} aria-hidden="true" />
                  <span>{t('home.newsSourcesBtn')}</span>
                </button>
                <button
                  type="button"
                  className="copilot-ghost-pill"
                  style={{ height: 30, padding: '0 10px', fontSize: 12 }}
                  disabled={newsLoading}
                  onClick={() => {
                    setFailedImages({});
                    loadNews(newsCategory, true);
                  }}
                  aria-label={t('home.newsRefresh')}
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{newsLoading ? t('common.loading') : t('home.newsRefresh')}</span>
                </button>
              </div>
            </div>

            {newsItems.length === 0 ? (
              <div className="home-glass-panel" style={{ padding: '18px', textAlign: 'center', fontSize: 13 }}>
                {newsLoading ? t('home.newsLoading') : t('home.newsEmpty')}
              </div>
            ) : (() => {
              const allVisual = newsItems.filter((i) => Boolean(i.imageUrl) && !failedImages[i.id]);
              const visualStories = allVisual.slice(0, 5);
              const wireStories = newsItems
                .filter((i) => !i.imageUrl || failedImages[i.id])
                .slice(0, 6);
              const showHero = visualStories.length >= 2;

              return (
                <div className="home-news-layout">
                  {visualStories.length > 0 && (
                    <div className="home-news-grid">
                      {visualStories.map((item, idx) => {
                        const isHero = showHero && idx === 0;
                        const imgSrc = item.imageUrl ? api.getNewsImageUrl(item.imageUrl) : '';
                        return (
                          <article
                            key={item.id}
                            className={`news-card news-card--has-img${isHero ? ' news-card--hero' : ''}`}
                          >
                            <img
                              className="news-card-img"
                              src={imgSrc}
                              alt=""
                              loading={idx < 2 ? 'eager' : 'lazy'}
                              decoding="async"
                              onError={() =>
                                setFailedImages((prev) => ({ ...prev, [item.id]: true }))
                              }
                            />
                            <div className="news-card-scrim" aria-hidden="true" />
                            <header className="news-card-overlay">
                              <div className="news-card-meta">
                                <img
                                  className="news-source-icon"
                                  src={api.getFaviconUrl(item.url)}
                                  alt=""
                                  width={14}
                                  height={14}
                                  loading="lazy"
                                  onError={(e) => {
                                    e.currentTarget.style.display = 'none';
                                  }}
                                />
                                <span className="news-source-name">{item.source}</span>
                                <span aria-hidden="true">·</span>
                                <time dateTime={item.publishedAt}>
                                  {formatRelativeTime(item.publishedAt, locale)}
                                </time>
                              </div>
                              <h3 className="news-card-title">
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="news-card-link"
                                >
                                  {item.title}
                                </a>
                              </h3>
                              {item.summary && (
                                <p className="news-card-summary">{item.summary}</p>
                              )}
                            </header>
                            <button
                              type="button"
                              className="news-save-btn"
                              onClick={() => onSaveArticleToInbox(item)}
                              aria-label={t('home.saveArticleAria', { title: item.title })}
                              title={t('home.saveArticleTitle')}
                            >
                              <BookmarkPlus size={14} aria-hidden="true" />
                            </button>
                          </article>
                        );
                      })}
                    </div>
                  )}

                  {wireStories.length > 0 && (
                    <div className="news-wire-panel home-glass-panel" aria-label={t('home.newsWireTitle')}>
                      <div className="news-wire-head">
                        <span>{t('home.newsWireTitle')}</span>
                        <span className="news-wire-count">{wireStories.length}</span>
                      </div>
                      <ul className="news-wire-list">
                        {wireStories.map((item) => (
                          <li key={item.id}>
                            <article className="news-wire-row">
                              <img
                                className="news-source-icon"
                                src={api.getFaviconUrl(item.url)}
                                alt=""
                                width={15}
                                height={15}
                                loading="lazy"
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                              />
                              <div className="news-wire-main">
                                <h3 className="news-wire-title">
                                  <a
                                    href={item.url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="news-card-link"
                                  >
                                    {item.title}
                                  </a>
                                </h3>
                                <div className="news-wire-meta">
                                  <span>{item.source}</span>
                                  {item.domain && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{item.domain}</span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <time dateTime={item.publishedAt}>
                                    {formatRelativeTime(item.publishedAt, locale)}
                                  </time>
                                  {item.stats && (
                                    <span className="news-wire-stats">{item.stats}</span>
                                  )}
                                </div>
                              </div>
                              <button
                                type="button"
                                className="news-wire-save"
                                onClick={() => onSaveArticleToInbox(item)}
                                aria-label={t('home.saveArticleAria', { title: item.title })}
                                title={t('home.saveArticleTitle')}
                              >
                                <BookmarkPlus size={14} aria-hidden="true" />
                              </button>
                            </article>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })()}
          </section>
        )}
      </main>

      {/* Add Shortcut Modal */}
      <ModalDialog
        open={addShortcutOpen}
        onClose={() => setAddShortcutOpen(false)}
        title={t('home.addShortcutTitle')}
        footer={
          <>
            <button type="button" className="btn btn--ghost" onClick={() => setAddShortcutOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" form="add-shortcut-form" className="btn btn--primary">
              {t('common.save')}
            </button>
          </>
        }
      >
        <form id="add-shortcut-form" className="form-stack" onSubmit={handleAddShortcut}>
          <div>
            <label htmlFor={scTitleId}>{t('home.shortcutName')}</label>
            <input
              id={scTitleId}
              type="text"
              required
              placeholder={t('home.shortcutNamePlaceholder')}
              value={scTitle}
              onChange={(e) => setScTitle(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor={scUrlId}>{t('home.shortcutUrl')}</label>
            <input
              id={scUrlId}
              type="text"
              required
              placeholder="https://..."
              value={scUrl}
              onChange={(e) => setScUrl(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
