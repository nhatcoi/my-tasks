import React from 'react';
import {
  Bot,
  CalendarClock,
  CheckCircle2,
  Home,
  Kanban,
  ListTodo,
  PanelLeft,
  Plus,
  Settings,
  Sun,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { AgentSession, DailyBrief, IntegrationStatus } from '../../../shared/types';
import { ProviderIcon } from '../components/icons/ProviderIcons';
import { AgentStatusDot } from '../components/ui/AgentStatusDot';
import { useI18n } from '../i18n';

export type AppView = 'home' | 'agent' | 'today' | 'inbox' | 'upcoming' | 'kanban' | 'all';

interface AppSidebarProps {
  activeView: AppView;
  expanded: boolean;
  glassRail: boolean;
  onToggleExpand: () => void;
  onSelectView: (view: AppView) => void;
  onNewAgentSession: () => void;
  onOpenQuickCapture: () => void;
  onOpenSettings: () => void;
  brief: DailyBrief | null;
  status: IntegrationStatus | null;
  daemonOnline: boolean;
  sessions: AgentSession[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
}

/**
 * Single unified smoothly-expanding sidebar:
 * - Collapsed (54px): exact Copilot slim icon rail.
 * - Expanded (264px): keeps the exact same frosted glass aesthetic over Copilot Home
 *   (or Paseo surfaceSidebar on workspace views), revealing labels, badges, and Agent CLI sessions.
 */
export function AppSidebar({
  activeView,
  expanded,
  glassRail,
  onToggleExpand,
  onSelectView,
  onNewAgentSession,
  onOpenQuickCapture,
  onOpenSettings,
  brief,
  status,
  daemonOnline,
  sessions,
  activeSessionId,
  onSelectSession,
  onDeleteSession,
}: AppSidebarProps) {
  const { t } = useI18n();
  const overdueOrToday = (brief?.counts.overdue ?? 0) + (brief?.counts.dueToday ?? 0);
  const inboxCount = (brief?.counts.pendingInbox ?? 0) + (brief?.counts.pendingProposals ?? 0);
  const runningAgents = sessions.filter((s) => s.status === 'running').length;

  const navItems: Array<{
    id: AppView;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    dotColor?: string;
    collapsedVisible?: boolean;
  }> = [
    {
      id: 'home',
      label: t('nav.home'),
      icon: <Home size={17} strokeWidth={1.6} aria-hidden="true" />,
      collapsedVisible: true,
    },
    {
      id: 'agent',
      label: t('nav.agent'),
      icon: <Terminal size={17} strokeWidth={1.6} aria-hidden="true" />,
      badge: runningAgents || undefined,
      dotColor: runningAgents > 0 ? 'var(--dot-running)' : undefined,
      collapsedVisible: true,
    },
    {
      id: 'today',
      label: t('nav.today'),
      icon: <Sun size={17} strokeWidth={1.6} aria-hidden="true" />,
      badge: overdueOrToday || undefined,
      dotColor: (brief?.counts.overdue ?? 0) > 0 ? 'var(--dot-danger)' : undefined,
      collapsedVisible: true,
    },
    {
      id: 'inbox',
      label: t('nav.inbox'),
      icon: <Bot size={17} strokeWidth={1.6} aria-hidden="true" />,
      badge: inboxCount || undefined,
      dotColor: inboxCount > 0 ? 'var(--dot-warning)' : undefined,
      collapsedVisible: true,
    },
    {
      id: 'upcoming',
      label: t('nav.upcoming'),
      icon: <CalendarClock size={17} strokeWidth={1.6} aria-hidden="true" />,
      collapsedVisible: false,
    },
    {
      id: 'kanban',
      label: t('nav.kanban'),
      icon: <Kanban size={17} strokeWidth={1.6} aria-hidden="true" />,
      collapsedVisible: true,
    },
    {
      id: 'all',
      label: t('nav.all'),
      icon: <ListTodo size={17} strokeWidth={1.6} aria-hidden="true" />,
      badge: brief?.counts.totalOpen || undefined,
      collapsedVisible: false,
    },
  ];

  const shellClass = [
    'unified-sidebar',
    expanded ? 'unified-sidebar--expanded' : 'unified-sidebar--collapsed',
    glassRail ? 'unified-sidebar--glass' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <aside className={shellClass} aria-label={t('sidebar.aria')}>
      {/* Top row: Toggle + Brand (when expanded) */}
      <div className="us-top-row">
        <button
          type="button"
          className="rail-btn"
          onClick={onToggleExpand}
          aria-expanded={expanded}
          aria-label={expanded ? t('sidebar.collapse') : t('sidebar.expand')}
        >
          <PanelLeft size={18} strokeWidth={1.6} aria-hidden="true" />
        </button>

        {expanded && (
          <div className="us-brand">
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>My Tasks</span>
          </div>
        )}
      </div>

      {/* Primary Quick Capture CTA */}
      <div className="us-cta-wrap">
        <button
          type="button"
          className={expanded ? 'us-primary-pill' : 'rail-btn rail-btn--primary'}
          onClick={onOpenQuickCapture}
          aria-label={t('sidebar.newNoteAria')}
        >
          <Plus size={17} strokeWidth={2.2} aria-hidden="true" />
          {expanded && (
            <>
              <span>{t('sidebar.newNote')}</span>
              <span className="us-kbd">Ctrl+K</span>
            </>
          )}
        </button>
      </div>

      {/* Primary Navigation */}
      <nav className="us-nav" aria-label={t('sidebar.workspace')}>
        {expanded && <div className="us-section-label">{t('sidebar.workspace')}</div>}
        {navItems
          .filter((item) => expanded || item.collapsedVisible)
          .map((item) =>
            expanded ? (
              <button
                key={item.id}
                type="button"
                className="us-nav-row"
                aria-current={activeView === item.id ? 'page' : undefined}
                onClick={() => onSelectView(item.id)}
              >
                <span className="us-nav-row-left">
                  {item.icon}
                  <span className="paseo-truncate">{item.label}</span>
                </span>
                {item.badge !== undefined && <span className="us-badge">{item.badge}</span>}
              </button>
            ) : (
              <button
                key={item.id}
                type="button"
                className="rail-btn"
                aria-current={activeView === item.id ? 'page' : undefined}
                aria-label={item.label}
                title={item.label}
                onClick={() => onSelectView(item.id)}
              >
                {item.icon}
                {item.dotColor && (
                  <span
                    className="rail-badge-dot"
                    style={{ background: item.dotColor }}
                    aria-hidden="true"
                  />
                )}
              </button>
            )
          )}
      </nav>

      {/* Paseo Agent CLI Sessions List (visible when expanded) */}
      {expanded ? (
        <div className="us-sessions-wrap">
          <div className="us-section-label">
            <span>
              {t('sidebar.sessions')} ({sessions.length})
            </span>
            <button
              type="button"
              className="us-icon-mini"
              onClick={onNewAgentSession}
              aria-label={t('sidebar.newSession')}
              title={t('sidebar.newSession')}
            >
              <Plus size={13} aria-hidden="true" />
            </button>
          </div>

          <div className="us-sessions-list">
            {sessions.length === 0 ? (
              <div className="us-empty-hint">{t('sidebar.emptySessions')}</div>
            ) : (
              sessions.map((s) => {
                const isSelected = activeView === 'agent' && activeSessionId === s.id;
                return (
                  <div
                    key={s.id}
                    className={`us-nav-row us-session-row${isSelected ? ' us-nav-row--active' : ''}`}
                  >
                    <button
                      type="button"
                      className="us-session-btn"
                      onClick={() => onSelectSession(s.id)}
                      title={
                        s.originProvider && s.resolvedProvider && s.originProvider !== s.resolvedProvider
                          ? `${s.title} (${s.originProvider} → ${s.resolvedProvider})`
                          : s.title
                      }
                    >
                      <AgentStatusDot
                        status={s.status}
                        requiresAttention={s.requiresAttention}
                        size={6}
                      />
                      <ProviderIcon
                        provider={s.originProvider ?? s.resolvedProvider ?? s.provider}
                        size={13}
                      />
                      <span className="paseo-truncate">{s.title}</span>
                    </button>
                    <button
                      type="button"
                      className="us-icon-mini us-session-del"
                      onClick={() => onDeleteSession(s.id)}
                      aria-label={t('sidebar.deleteSession', { title: s.title })}
                    >
                      <Trash2 size={12} aria-hidden="true" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : (
        <div className="rail-spacer" />
      )}

      {/* Footer: Settings */}
      <div className="us-footer">
        {expanded ? (
          <div className="us-footer-actions">
            <button type="button" className="us-nav-row" onClick={onOpenSettings}>
              <span className="us-nav-row-left">
                <Settings size={16} strokeWidth={1.6} aria-hidden="true" />
                <span>{t('sidebar.settings')}</span>
              </span>
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="rail-btn"
            onClick={onOpenSettings}
            aria-label={t('sidebar.settings')}
            title={t('sidebar.settings')}
          >
            <Settings size={17} strokeWidth={1.6} aria-hidden="true" />
          </button>
        )}
      </div>
    </aside>
  );
}
