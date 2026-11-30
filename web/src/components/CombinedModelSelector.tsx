import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Plus, RefreshCw, Search, X } from 'lucide-react';
import type {
  AgentModelOption,
  AgentProviderId,
  AgentProviderInfo,
  ConcreteAgentProviderId,
} from '../../../shared/types';
import { isImeComposing } from '../../lib/dates';
import { useI18n } from '../i18n';
import { resolveModelDisplayInfo } from '../provider-selection/preferences';
import { ProviderIcon } from './icons/ProviderIcons';
import { AgentStatusDot } from './ui/AgentStatusDot';

export interface CombinedModelSelectorProps {
  providers: AgentProviderInfo[];
  selectedProvider: AgentProviderId;
  selectedModel: string | null;
  onSelect: (provider: AgentProviderId, modelId: string | null) => void;
  onRefreshProviders?: () => void;
  placement?: 'top' | 'bottom';
  variant?: 'composer' | 'toolbar' | 'glass';
  disabled?: boolean;
}

interface SearchModelEntry {
  provider: AgentProviderInfo;
  model: AgentModelOption;
}

/**
 * Paseo-inspired CombinedModelSelector:
 * - Two-pane desktop popover (left provider rail + right model list), collapsing into
 *   a unified cross-provider search list when typing.
 * - Uses native Popover API + CSS Anchor Positioning (@supports) with fixed-viewport fallback.
 * - Keyboard navigation: ArrowUp / ArrowDown / Enter / Escape (clears search before closing).
 */
export function CombinedModelSelector({
  providers,
  selectedProvider,
  selectedModel,
  onSelect,
  onRefreshProviders,
  placement = 'top',
  variant = 'composer',
  disabled = false,
}: CombinedModelSelectorProps) {
  const { t } = useI18n();
  const uid = useId().replace(/:/g, '');
  const popoverId = `model-picker-${uid}`;
  const anchorName = `--model-anchor-${uid}`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [customModel, setCustomModel] = useState('');
  const [activeRail, setActiveRail] = useState<AgentProviderId>(selectedProvider);
  const [activeIndex, setActiveIndex] = useState(0);

  const supportsPopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const display = useMemo(
    () => resolveModelDisplayInfo(providers, selectedProvider, selectedModel),
    [providers, selectedProvider, selectedModel]
  );

  // Keep left rail synced to selected provider when opening
  const syncFallbackPosition = useCallback(() => {
    const trigger = triggerRef.current;
    const panel = popoverRef.current;
    if (!trigger || !panel) return;

    const supportsAnchor =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('position-area: block-end');
    if (supportsAnchor && supportsPopover) {
      panel.style.left = '';
      panel.style.top = '';
      return;
    }

    const rect = trigger.getBoundingClientRect();
    const panelW = Math.min(520, window.innerWidth - 24);
    const panelH = Math.min(360, window.innerHeight - 32);
    const gap = 8;

    let top = placement === 'top' ? rect.top - panelH - gap : rect.bottom + gap;
    if (top < 12) top = rect.bottom + gap;
    if (top + panelH > window.innerHeight - 12) {
      top = Math.max(12, rect.top - panelH - gap);
    }

    let left = rect.left;
    if (left + panelW > window.innerWidth - 12) {
      left = Math.max(12, window.innerWidth - panelW - 12);
    }

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }, [placement, supportsPopover]);

  const openPopover = useCallback(() => {
    if (disabled) return;
    setActiveRail(
      selectedProvider === 'auto'
        ? (providers.find((p) => p.installed)?.id ?? 'auto')
        : selectedProvider
    );
    setQuery('');
    setCustomModel('');
    setActiveIndex(0);

    const panel = popoverRef.current;
    if (supportsPopover && panel && typeof panel.showPopover === 'function') {
      try {
        panel.showPopover();
      } catch {
        setIsOpen(true);
      }
    } else {
      setIsOpen(true);
    }
    requestAnimationFrame(() => {
      syncFallbackPosition();
      searchRef.current?.focus();
    });
  }, [disabled, providers, selectedProvider, supportsPopover, syncFallbackPosition]);

  const closePopover = useCallback(() => {
    const panel = popoverRef.current;
    if (supportsPopover && panel && typeof panel.hidePopover === 'function') {
      try {
        panel.hidePopover();
      } catch {
        setIsOpen(false);
      }
    } else {
      setIsOpen(false);
    }
  }, [supportsPopover]);

  const togglePopover = useCallback(() => {
    if (isOpen) closePopover();
    else openPopover();
  }, [closePopover, isOpen, openPopover]);

  // Listen for native Popover API `toggle` events (handles light-dismiss & Esc natively)
  useEffect(() => {
    const panel = popoverRef.current;
    if (!panel || !supportsPopover) return;
    const onToggle = (ev: Event) => {
      const nextOpen = (ev as ToggleEvent).newState === 'open';
      setIsOpen(nextOpen);
      if (nextOpen) {
        requestAnimationFrame(() => {
          syncFallbackPosition();
          searchRef.current?.focus();
        });
      }
    };
    panel.addEventListener('toggle', onToggle);
    return () => panel.removeEventListener('toggle', onToggle);
  }, [supportsPopover, syncFallbackPosition]);

  // Reposition fallback on resize/scroll while open
  useEffect(() => {
    if (!isOpen) return;
    const onReposition = () => syncFallbackPosition();
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }, [isOpen, syncFallbackPosition]);

  // Click-outside fallback when native Popover API is unavailable
  useEffect(() => {
    if (!isOpen || supportsPopover) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setIsOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [isOpen, supportsPopover]);

  const trimmedQuery = query.trim().toLowerCase();
  const isSearching = trimmedQuery.length > 0;

  const installedProviders = useMemo(() => providers.filter((p) => p.installed), [providers]);

  const activeProviderInfo = useMemo(
    () => (activeRail === 'auto' ? null : providers.find((p) => p.id === activeRail) ?? null),
    [activeRail, providers]
  );

  // Cross-provider search matches
  const searchEntries = useMemo<SearchModelEntry[]>(() => {
    if (!isSearching) return [];
    const out: SearchModelEntry[] = [];
    for (const p of providers) {
      if (!p.installed) continue;
      for (const m of p.models) {
        const hay = `${p.name} ${p.id} ${m.label} ${m.id} ${m.description ?? ''}`.toLowerCase();
        if (hay.includes(trimmedQuery)) {
          out.push({ provider: p, model: m });
        }
      }
    }
    return out;
  }, [isSearching, providers, trimmedQuery]);

  // Current right-pane selectable models (for keyboard arrow navigation)
  const visibleModels = useMemo<Array<{ provider: AgentProviderId; modelId: string | null }>>(() => {
    if (isSearching) {
      return searchEntries.map((e) => ({ provider: e.provider.id, modelId: e.model.id }));
    }
    if (activeRail === 'auto') {
      return [{ provider: 'auto', modelId: null }];
    }
    if (!activeProviderInfo) return [];
    return activeProviderInfo.models.map((m) => ({ provider: activeProviderInfo.id, modelId: m.id }));
  }, [activeProviderInfo, activeRail, isSearching, searchEntries]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, activeRail]);

  const handlePick = useCallback(
    (provider: AgentProviderId, modelId: string | null) => {
      onSelect(provider, modelId);
      closePopover();
    },
    [closePopover, onSelect]
  );

  const handleApplyCustomModel = (e: React.FormEvent) => {
    e.preventDefault();
    const id = customModel.trim();
    if (!id || activeRail === 'auto') return;
    handlePick(activeRail, id);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return;
    if (e.key === 'Escape') {
      if (query.trim()) {
        e.preventDefault();
        e.stopPropagation();
        setQuery('');
        searchRef.current?.focus();
        return;
      }
      e.preventDefault();
      closePopover();
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'ArrowDown' && visibleModels.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % visibleModels.length);
      return;
    }
    if (e.key === 'ArrowUp' && visibleModels.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + visibleModels.length) % visibleModels.length);
      return;
    }
    if (e.key === 'Enter' && document.activeElement === searchRef.current && visibleModels.length > 0) {
      e.preventDefault();
      const picked = visibleModels[activeIndex] ?? visibleModels[0];
      if (picked) handlePick(picked.provider, picked.modelId);
    }
  };

  const triggerClass =
    variant === 'glass'
      ? `copilot-ghost-pill paseo-model-trigger paseo-model-trigger--glass${isOpen ? ' is-open' : ''}`
      : variant === 'toolbar'
      ? `paseo-toolbar-chip paseo-model-trigger paseo-model-trigger--toolbar${isOpen ? ' is-open' : ''}`
      : `paseo-model-trigger paseo-model-trigger--composer${isOpen ? ' is-open' : ''}`;

  const popoverStyle: React.CSSProperties = {
    ...(supportsPopover ? ({ positionAnchor: anchorName } as React.CSSProperties) : {}),
    ...(!supportsPopover ? { display: isOpen ? 'flex' : 'none' } : {}),
  };

  const triggerStyle: React.CSSProperties = supportsPopover
    ? ({ anchorName } as React.CSSProperties)
    : {};

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        className={triggerClass}
        style={triggerStyle}
        aria-expanded={isOpen}
        aria-controls={popoverId}
        aria-label={t('model.triggerAria', {
          current: `${display.providerLabel}${display.modelLabel ? ` · ${display.modelLabel}` : ''}`,
        })}
        onClick={togglePopover}
      >
        <ProviderIcon provider={selectedProvider} size={15} />
        <span className="paseo-model-trigger-label">{display.triggerLabel}</span>
        {variant !== 'toolbar' && selectedProvider !== 'auto' && display.modelLabel && (
          <span className="paseo-model-trigger-provider">{display.providerLabel.split(' ')[0]}</span>
        )}
        <ChevronDown
          size={13}
          aria-hidden="true"
          className={`paseo-model-trigger-caret${isOpen ? ' is-open' : ''}`}
        />
      </button>

      <div
        ref={popoverRef}
        id={popoverId}
        {...(supportsPopover ? ({ popover: 'auto' } as Record<string, string>) : {})}
        className={`paseo-model-popover paseo-model-popover--${placement}${
          !supportsPopover ? ' paseo-model-popover--fallback' : ''
        }`}
        style={popoverStyle}
        onKeyDown={handleKeyDown}
        aria-label={t('model.popoverAria')}
      >
        {/* Top Inline Search Header (Paseo style) */}
        <div className="paseo-model-search-bar">
          <Search size={14} className="paseo-model-search-icon" aria-hidden="true" />
          <input
            ref={searchRef}
            type="text"
            className="paseo-model-search-input"
            placeholder={t('model.searchPlaceholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('model.searchAria')}
            autoComplete="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="paseo-model-icon-btn"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              aria-label={t('model.clearSearchAria')}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
          {onRefreshProviders && (
            <button
              type="button"
              className="paseo-model-icon-btn"
              onClick={onRefreshProviders}
              aria-label={t('model.refreshAria')}
              title={t('model.refreshTitle')}
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Body: Unified Search Results OR Paseo Two-Pane Rail + List */}
        {isSearching ? (
          <div className="paseo-model-search-list">
            {searchEntries.length === 0 ? (
              <div className="paseo-model-empty">
                {t('model.noMatches', { query: query.trim() })}
              </div>
            ) : (
              searchEntries.map((entry, idx) => {
                const isSelected =
                  selectedProvider === entry.provider.id && selectedModel === entry.model.id;
                return (
                  <button
                    key={`${entry.provider.id}:${entry.model.id}`}
                    type="button"
                    className={`paseo-model-row${idx === activeIndex ? ' is-active' : ''}${
                      isSelected ? ' is-selected' : ''
                    }`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => handlePick(entry.provider.id, entry.model.id)}
                  >
                    <ProviderIcon provider={entry.provider.id} size={15} />
                    <span className="paseo-model-row-text">
                      <span className="paseo-model-row-title">{entry.model.label}</span>
                      <span className="paseo-model-row-sub">
                        {entry.provider.name}
                        {entry.model.id !== entry.model.label ? ` · ${entry.model.id}` : ''}
                      </span>
                    </span>
                    <span className="paseo-model-row-check">
                      {isSelected && <Check size={14} aria-hidden="true" />}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        ) : (
          <div className="paseo-model-panes">
            {/* Left Rail: Providers */}
            <div className="paseo-model-rail" aria-label={t('model.providersAria')}>
              <button
                type="button"
                className={`paseo-model-rail-item${activeRail === 'auto' ? ' is-active' : ''}`}
                onClick={() => setActiveRail('auto')}
              >
                <ProviderIcon provider="auto" size={14} />
                <span className="paseo-model-rail-name">Auto</span>
                <AgentStatusDot status={installedProviders.length ? 'online' : 'offline'} size={6} />
              </button>

              <div className="paseo-model-rail-divider" aria-hidden="true" />

              {providers.map((p) => {
                const isCurrentProvider = selectedProvider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`paseo-model-rail-item${activeRail === p.id ? ' is-active' : ''}${
                      !p.installed ? ' is-disabled' : ''
                    }`}
                    onClick={() => setActiveRail(p.id)}
                  >
                    <ProviderIcon provider={p.id} size={14} />
                    <span className="paseo-model-rail-name">
                      {p.name}
                      {isCurrentProvider && <span className="paseo-model-rail-dot" aria-hidden="true" />}
                    </span>
                    <AgentStatusDot status={p.installed ? 'online' : 'offline'} size={6} />
                  </button>
                );
              })}
            </div>

            {/* Right Pane: Models for Active Rail Provider */}
            <div className="paseo-model-list-pane">
              {activeRail === 'auto' ? (
                <>
                  <div className="paseo-model-pane-head">
                    <span className="paseo-model-pane-title">{t('model.autoTitle')}</span>
                    <span className="paseo-model-pane-meta">
                      {t('model.cliReady', { count: installedProviders.length })}
                    </span>
                  </div>
                  <div className="paseo-model-list-scroll">
                    <button
                      type="button"
                      className={`paseo-model-row${selectedProvider === 'auto' ? ' is-selected' : ''}`}
                      onClick={() => handlePick('auto', null)}
                    >
                      <ProviderIcon provider="auto" size={15} />
                      <span className="paseo-model-row-text">
                        <span className="paseo-model-row-title">{t('model.autoPick')}</span>
                        <span className="paseo-model-row-sub">
                          {installedProviders[0]
                            ? t('model.autoPrefer', { name: installedProviders[0].name })
                            : t('model.noCliFound')}
                        </span>
                      </span>
                      <span className="paseo-model-row-check">
                        {selectedProvider === 'auto' && <Check size={14} aria-hidden="true" />}
                      </span>
                    </button>
                  </div>
                </>
              ) : activeProviderInfo ? (
                <>
                  <div className="paseo-model-pane-head">
                    <span className="paseo-model-pane-title">{activeProviderInfo.name}</span>
                    <span className="paseo-model-pane-meta">
                      {activeProviderInfo.installed
                        ? activeProviderInfo.version?.split(' ')[0] || `${activeProviderInfo.models.length} models`
                        : t('model.notInstalled')}
                    </span>
                  </div>

                  {!activeProviderInfo.installed ? (
                    <div className="paseo-model-empty">
                      {t('model.notInPath', { cmd: activeProviderInfo.command })}
                    </div>
                  ) : (
                    <>
                      <div className="paseo-model-list-scroll">
                        {activeProviderInfo.models.map((m, idx) => {
                          const isSelected =
                            selectedProvider === activeProviderInfo.id &&
                            (selectedModel === m.id || (!selectedModel && m.isDefault));
                          return (
                            <button
                              key={m.id}
                              type="button"
                              className={`paseo-model-row${idx === activeIndex ? ' is-active' : ''}${
                                isSelected ? ' is-selected' : ''
                              }`}
                              onMouseEnter={() => setActiveIndex(idx)}
                              onClick={() => handlePick(activeProviderInfo.id, m.id)}
                            >
                              <span className="paseo-model-row-text">
                                <span className="paseo-model-row-title">
                                  <span>{m.label}</span>
                                  {m.isDefault && (
                                    <span className="paseo-model-default-tag">{t('model.defaultTag')}</span>
                                  )}
                                </span>
                                {(m.description || m.id !== m.label) && (
                                  <span className="paseo-model-row-sub">
                                    {m.id !== m.label ? m.id : m.description}
                                  </span>
                                )}
                              </span>
                              <span className="paseo-model-row-check">
                                {isSelected && <Check size={14} aria-hidden="true" />}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Custom model ID quick entry */}
                      <form className="paseo-model-custom-row" onSubmit={handleApplyCustomModel}>
                        <input
                          type="text"
                          className="paseo-model-custom-input"
                          placeholder={t('model.customPlaceholder', { cmd: activeProviderInfo.command })}
                          value={customModel}
                          onChange={(e) => setCustomModel(e.target.value)}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        <button
                          type="submit"
                          className="paseo-model-custom-btn"
                          disabled={!customModel.trim()}
                          aria-label={t('model.customApplyAria')}
                        >
                          <Plus size={13} aria-hidden="true" />
                          {t('common.use')}
                        </button>
                      </form>
                    </>
                  )}
                </>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

export type { ConcreteAgentProviderId };
