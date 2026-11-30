import React from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Inbox,
  Kanban,
  ListTodo,
  Plus,
  Settings,
  Sun,
} from 'lucide-react';
import type { DailyBrief, IntegrationStatus } from '../../shared/types';

export type NavTab = 'today' | 'inbox' | 'upcoming' | 'kanban' | 'all';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenQuickCapture: () => void;
  onOpenSettings: () => void;
  brief: DailyBrief | null;
  status: IntegrationStatus | null;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export function Sidebar({
  activeTab,
  onSelectTab,
  onOpenQuickCapture,
  onOpenSettings,
  brief,
  status,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const todayBadge = (brief?.counts.overdue ?? 0) + (brief?.counts.dueToday ?? 0);
  const inboxBadge = (brief?.counts.pendingInbox ?? 0) + (brief?.counts.pendingProposals ?? 0);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeVariant?: 'alert' | 'ai';
  }> = [
    {
      id: 'today',
      label: 'Hôm nay',
      icon: <Sun size={17} aria-hidden="true" />,
      badge: todayBadge || undefined,
      badgeVariant: (brief?.counts.overdue ?? 0) > 0 ? 'alert' : undefined,
    },
    {
      id: 'inbox',
      label: 'Inbox & AI Triage',
      icon: <Inbox size={17} aria-hidden="true" />,
      badge: inboxBadge || undefined,
      badgeVariant: inboxBadge > 0 ? 'ai' : undefined,
    },
    {
      id: 'upcoming',
      label: 'Sắp tới',
      icon: <CalendarClock size={17} aria-hidden="true" />,
    },
    {
      id: 'kanban',
      label: 'Bảng Kanban',
      icon: <Kanban size={17} aria-hidden="true" />,
    },
    {
      id: 'all',
      label: 'Tất cả công việc',
      icon: <ListTodo size={17} aria-hidden="true" />,
      badge: brief?.counts.totalOpen || undefined,
    },
  ];

  const handleNav = (tab: NavTab) => {
    onSelectTab(tab);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="mobile-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside className={`sidebar${mobileOpen ? ' sidebar--open' : ''}`} aria-label="Thanh bên">
        <div className="brand-row">
          <div className="brand-title">
            <span className="brand-mark" aria-hidden="true">
              <CheckCircle2 size={17} />
            </span>
            <span>My Tasks</span>
          </div>
        </div>

        <button
          type="button"
          className="btn btn--primary"
          onClick={() => {
            onCloseMobile();
            onOpenQuickCapture();
          }}
          style={{ width: '100%', justifyContent: 'space-between' }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
            <Plus size={16} aria-hidden="true" />
            Ghi nhận việc mới
          </span>
          <span className="kbd">Ctrl+K</span>
        </button>

        <nav aria-label="Điều hướng chính">
          <ul className="nav-list">
            {navItems.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  className="nav-btn"
                  aria-current={activeTab === item.id ? 'page' : undefined}
                  onClick={() => handleNav(item.id)}
                >
                  <span className="nav-btn-left">
                    {item.icon}
                    <span>{item.label}</span>
                  </span>
                  {item.badge !== undefined && (
                    <span
                      className={`nav-badge${
                        item.badgeVariant === 'alert'
                          ? ' nav-badge--alert'
                          : item.badgeVariant === 'ai'
                          ? ' nav-badge--ai'
                          : ''
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <div className="status-grid" aria-label="Trạng thái tích hợp">
            <div className="status-chip">
              <span
                className={`dot ${
                  status?.telegram.running
                    ? 'dot--ok'
                    : status?.telegram.error
                    ? 'dot--err'
                    : status?.telegram.configured
                    ? 'dot--warn'
                    : ''
                }`}
              />
              <span>Telegram</span>
            </div>
            <div className="status-chip">
              <span className={`dot ${status?.notion.configured ? 'dot--ok' : ''}`} />
              <span>Notion</span>
            </div>
            <div className="status-chip">
              <span className={`dot ${status?.ai.configured ? 'dot--ok' : ''}`} />
              <span>AI API</span>
            </div>
            <div className="status-chip">
              <span className="dot dot--ok" />
              <span>MCP Live</span>
            </div>
          </div>

          <button
            type="button"
            className="btn"
            style={{ width: '100%' }}
            onClick={() => {
              onCloseMobile();
              onOpenSettings();
            }}
          >
            <Settings size={15} aria-hidden="true" />
            Cài đặt & Kết nối
          </button>
        </div>
      </aside>
    </>
  );
}
