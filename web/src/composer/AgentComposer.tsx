import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioLines,
  Brain,
  Check,
  ChevronDown,
  Eye,
  Inbox,
  ListTodo,
  Mic,
  MicOff,
  Plus,
  Shield,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react';
import type {
  AgentAccessMode,
  AgentContextUsage,
  AgentEffortLevel,
  AgentProviderId,
  AgentProviderInfo,
} from '../../../shared/types';
import { isImeComposing } from '../../lib/dates';
import { CombinedModelSelector } from '../components/CombinedModelSelector';
import { ContextWindowMeter } from '../components/ContextWindowMeter';
import { useI18n, type TranslationKey } from '../i18n';

interface AgentComposerProps {
  provider: AgentProviderId;
  selectedModel: string | null;
  effort: AgentEffortLevel;
  accessMode: AgentAccessMode;
  fastMode: boolean;
  contextUsage: AgentContextUsage | null;
  handoffNotice?: string | null;
  providers: AgentProviderInfo[];
  isRunning: boolean;
  onSelectModel: (p: AgentProviderId, modelId: string | null) => void;
  onChangeEffort: (effort: AgentEffortLevel) => void;
  onChangeAccessMode: (mode: AgentAccessMode) => void;
  onToggleFastMode: () => void;
  onRefreshProviders?: () => void;
  onOpenQuickCapture?: () => void;
  onSend: (prompt: string) => void;
  onStop: () => void;
}

type OpenMiniMenu = 'plus' | 'effort' | 'access' | 'skills' | null;

const EFFORT_OPTIONS: Array<{ id: AgentEffortLevel; label: string; hintKey: TranslationKey }> = [
  { id: 'low', label: 'Low', hintKey: 'composer.effortLow' },
  { id: 'medium', label: 'Medium', hintKey: 'composer.effortMedium' },
  { id: 'high', label: 'High', hintKey: 'composer.effortHigh' },
  { id: 'xhigh', label: 'XHigh', hintKey: 'composer.effortXhigh' },
];

const ACCESS_OPTIONS: Array<{
  id: AgentAccessMode;
  labelKey: TranslationKey;
  hintKey: TranslationKey;
  Icon: typeof ShieldOff;
}> = [
  { id: 'full_access', labelKey: 'composer.accessFull', hintKey: 'composer.accessFullHint', Icon: ShieldOff },
  { id: 'auto_edit', labelKey: 'composer.accessAutoEdit', hintKey: 'composer.accessAutoEditHint', Icon: ShieldCheck },
  { id: 'plan', labelKey: 'composer.accessPlan', hintKey: 'composer.accessPlanHint', Icon: Eye },
  { id: 'default', labelKey: 'composer.accessDefault', hintKey: 'composer.accessDefaultHint', Icon: Shield },
];

const SLASH_COMMANDS: Array<{
  cmd: string;
  labelKey: TranslationKey;
  promptKey: TranslationKey;
  Icon: typeof Sparkles;
}> = [
  { cmd: '/triage', labelKey: 'composer.cmdTriageLabel', promptKey: 'composer.cmdTriagePrompt', Icon: Sparkles },
  { cmd: '/brief', labelKey: 'composer.cmdBriefLabel', promptKey: 'composer.cmdBriefPrompt', Icon: Inbox },
  { cmd: '/tasks', labelKey: 'composer.cmdTasksLabel', promptKey: 'composer.cmdTasksPrompt', Icon: ListTodo },
  { cmd: '/overdue', labelKey: 'composer.cmdOverdueLabel', promptKey: 'composer.cmdOverduePrompt', Icon: Zap },
];

type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

/**
 * Paseo-style docked bottom composer matching the clean borderless toolbar layout:
 * [ + ] [ Model ⌄ ] [ Brain Medium ⌄ ] [ Shield Full access ⌄ ] [ ⚡ ] [ Sliders ]   ...   [ Mic ] [ AudioLines / Send ]
 */
export function AgentComposer({
  provider,
  selectedModel,
  effort,
  accessMode,
  fastMode,
  contextUsage,
  handoffNotice,
  providers,
  isRunning,
  onSelectModel,
  onChangeEffort,
  onChangeAccessMode,
  onToggleFastMode,
  onRefreshProviders,
  onOpenQuickCapture,
  onSend,
  onStop,
}: AgentComposerProps) {
  const { locale, t } = useI18n();
  const [text, setText] = useState('');
  const [openMenu, setOpenMenu] = useState<OpenMiniMenu>(null);
  const [dictating, setDictating] = useState(false);

  const textareaId = useId();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dockRef = useRef<HTMLDivElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);

  const activeEffort = EFFORT_OPTIONS.find((e) => e.id === effort) ?? EFFORT_OPTIONS[1];
  const activeAccess = ACCESS_OPTIONS.find((m) => m.id === accessMode) ?? ACCESS_OPTIONS[0];
  const AccessIcon = activeAccess.Icon;

  // Slash command inline autocomplete when typing `/` at start
  const slashQuery = text.startsWith('/') ? text.slice(1).trim().toLowerCase() : null;
  const matchingSlash =
    slashQuery !== null
      ? SLASH_COMMANDS.filter(
          (c) =>
            c.cmd.toLowerCase().includes(`/${slashQuery}`) ||
            t(c.labelKey).toLowerCase().includes(slashQuery)
        )
      : [];

  // Close floating mini-menus on outside click or Escape
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (!dockRef.current?.contains(ev.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu]);

  // Roving tabindex fallback for toolbar ONLY when native focusgroup is unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getItems = () =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>(':scope > [role="group"] > button, :scope > [role="group"] > .paseo-toolbar-anchor > button')).filter(
        (b) => !b.disabled
      );

    const items = getItems();
    items.forEach((b, i) => {
      b.tabIndex = i === 0 ? 0 : -1;
    });

    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLButtonElement | null;
      const curItems = getItems();
      if (target && curItems.includes(target)) {
        curItems.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(ev.key)) return;
      const curItems = getItems();
      const idx = curItems.indexOf(document.activeElement as HTMLButtonElement);
      if (idx < 0 || curItems.length === 0) return;

      const rtl = getComputedStyle(bar).direction === 'rtl';
      let nextIdx = idx;
      if (ev.key === 'Home') nextIdx = 0;
      else if (ev.key === 'End') nextIdx = curItems.length - 1;
      else if (ev.key === 'ArrowRight') nextIdx = (idx + (rtl ? -1 : 1) + curItems.length) % curItems.length;
      else if (ev.key === 'ArrowLeft') nextIdx = (idx + (rtl ? 1 : -1) + curItems.length) % curItems.length;

      ev.preventDefault();
      curItems[nextIdx]?.focus();
    };

    bar.addEventListener('focusin', onFocusIn);
    bar.addEventListener('keydown', onKeyDown);
    return () => {
      bar.removeEventListener('focusin', onFocusIn);
      bar.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  // Auto-resize textarea height cleanly
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 36), 180)}px`;
  }, [text]);

  const toggleVoice = () => {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      textareaRef.current?.focus();
      return;
    }
    if (dictating) {
      recRef.current?.stop();
      setDictating(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = locale === 'vi' ? 'vi-VN' : 'en-US';
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (ev) => {
      const txt = ev.results[0]?.[0]?.transcript ?? '';
      if (txt) setText((prev) => (prev ? `${prev} ${txt}` : txt));
    };
    rec.onend = () => setDictating(false);
    rec.onerror = () => setDictating(false);
    recRef.current = rec;
    rec.start();
    setDictating(true);
  };

  const submit = (overrideText?: string) => {
    const clean = (overrideText ?? text).trim();
    if (!clean || isRunning) return;
    setText('');
    setOpenMenu(null);
    const matched = SLASH_COMMANDS.find((c) => c.cmd === clean);
    onSend(matched ? t(matched.promptKey) : clean);
  };

  const hasText = text.trim().length > 0;

  return (
    <div className="paseo-composer-dock" ref={dockRef}>
      {handoffNotice && (
        <div className="paseo-handoff-pill" role="status">
          <span>{handoffNotice}</span>
        </div>
      )}
      <div className="paseo-composer-box paseo-composer-box--paseo">
        {/* Inline slash-command suggestions when typing "/" */}
        {matchingSlash.length > 0 && (
          <div className="paseo-slash-tray" aria-label={t('composer.skillsHead')}>
            {matchingSlash.map((item) => {
              const Icon = item.Icon;
              return (
                <button
                  key={item.cmd}
                  type="button"
                  className="paseo-mini-option"
                  onClick={() => submit(t(item.promptKey))}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span className="paseo-mini-option-main">
                    <span className="paseo-mini-option-title">{item.cmd}</span>
                    <span className="paseo-mini-option-hint">{t(item.labelKey)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <label htmlFor={textareaId} className="visually-hidden">
          {t('composer.inputAria')}
        </label>
        <textarea
          ref={textareaRef}
          id={textareaId}
          className="paseo-composer-textarea"
          rows={1}
          placeholder={t('composer.placeholder')}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !isImeComposing(e)) {
              e.preventDefault();
              submit();
            }
          }}
        />

        {/* Paseo-style bottom borderless toolbar */}
        <div
          ref={toolbarRef}
          className="paseo-composer-bar"
          role="toolbar"
          aria-label={t('composer.toolbarAria')}
          aria-controls={textareaId}
          {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
        >
          <div className="paseo-toolbar-group" role="group" aria-label={t('composer.groupConfigAria')}>
            {/* + Quick Actions */}
            <div className="paseo-toolbar-anchor">
              <button
                type="button"
                className={`paseo-toolbar-icon-btn${openMenu === 'plus' ? ' is-open' : ''}`}
                aria-label={t('composer.plusAria')}
                aria-expanded={openMenu === 'plus'}
                title={t('composer.plusTitle')}
                onClick={() => setOpenMenu((m) => (m === 'plus' ? null : 'plus'))}
              >
                <Plus size={16} strokeWidth={1.9} aria-hidden="true" />
              </button>

              {openMenu === 'plus' && (
                <div className="paseo-mini-popover" aria-label={t('composer.plusTitle')}>
                  {SLASH_COMMANDS.map((item) => {
                    const Icon = item.Icon;
                    return (
                      <button
                        key={item.cmd}
                        type="button"
                        className="paseo-mini-option"
                        disabled={isRunning}
                        onClick={() => submit(t(item.promptKey))}
                      >
                        <Icon size={14} aria-hidden="true" />
                        <span className="paseo-mini-option-main">
                          <span className="paseo-mini-option-title">{t(item.labelKey)}</span>
                          <span className="paseo-mini-option-hint">{item.cmd}</span>
                        </span>
                      </button>
                    );
                  })}
                  {onOpenQuickCapture && (
                    <button
                      type="button"
                      className="paseo-mini-option"
                      onClick={() => {
                        setOpenMenu(null);
                        onOpenQuickCapture();
                      }}
                    >
                      <Plus size={14} aria-hidden="true" />
                      <span className="paseo-mini-option-main">
                        <span className="paseo-mini-option-title">{t('composer.quickCapture')}</span>
                        <span className="paseo-mini-option-hint">Ctrl+K</span>
                      </span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Paseo Combined Model Selector (borderless toolbar variant) */}
            <CombinedModelSelector
              providers={providers}
              selectedProvider={provider}
              selectedModel={selectedModel}
              onSelect={onSelectModel}
              onRefreshProviders={onRefreshProviders}
              placement="top"
              variant="toolbar"
            />

            {/* Reasoning Effort Selector ([Brain] Medium ⌄) */}
            <div className="paseo-toolbar-anchor">
              <button
                type="button"
                className={`paseo-toolbar-chip${openMenu === 'effort' ? ' is-open' : ''}`}
                aria-expanded={openMenu === 'effort'}
                aria-label={t('composer.effortAria', { label: activeEffort.label })}
                title={t('composer.effortAria', { label: activeEffort.label })}
                onClick={() => setOpenMenu((m) => (m === 'effort' ? null : 'effort'))}
              >
                <Brain size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>{activeEffort.label}</span>
                <ChevronDown size={13} aria-hidden="true" className="paseo-toolbar-caret" />
              </button>

              {openMenu === 'effort' && (
                <div className="paseo-mini-popover" aria-label={t('composer.effortHead')}>
                  <div className="paseo-mini-head">{t('composer.effortHead')}</div>
                  {EFFORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`paseo-mini-option${opt.id === effort ? ' is-selected' : ''}`}
                      onClick={() => {
                        onChangeEffort(opt.id);
                        setOpenMenu(null);
                      }}
                    >
                      <span className="paseo-mini-option-main">
                        <span className="paseo-mini-option-title">{opt.label}</span>
                        <span className="paseo-mini-option-hint">{t(opt.hintKey)}</span>
                      </span>
                      {opt.id === effort && (
                        <Check size={14} className="paseo-mini-check" aria-hidden="true" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Access / Permission Mode Selector ([ShieldOff] Full access ⌄) */}
            <div className="paseo-toolbar-anchor">
              <button
                type="button"
                className={`paseo-toolbar-chip${openMenu === 'access' ? ' is-open' : ''}`}
                aria-expanded={openMenu === 'access'}
                aria-label={t('composer.accessAria', { label: t(activeAccess.labelKey) })}
                title={t('composer.accessAria', { label: t(activeAccess.labelKey) })}
                onClick={() => setOpenMenu((m) => (m === 'access' ? null : 'access'))}
              >
                <AccessIcon size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>{t(activeAccess.labelKey)}</span>
                <ChevronDown size={13} aria-hidden="true" className="paseo-toolbar-caret" />
              </button>

              {openMenu === 'access' && (
                <div className="paseo-mini-popover paseo-mini-popover--wide" aria-label={t('composer.accessHead')}>
                  <div className="paseo-mini-head">{t('composer.accessHead')}</div>
                  {ACCESS_OPTIONS.map((opt) => {
                    const OptIcon = opt.Icon;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className={`paseo-mini-option${opt.id === accessMode ? ' is-selected' : ''}`}
                        onClick={() => {
                          onChangeAccessMode(opt.id);
                          setOpenMenu(null);
                        }}
                      >
                        <OptIcon size={14} aria-hidden="true" />
                        <span className="paseo-mini-option-main">
                          <span className="paseo-mini-option-title">{t(opt.labelKey)}</span>
                          <span className="paseo-mini-option-hint">{t(opt.hintKey)}</span>
                        </span>
                        {opt.id === accessMode && (
                          <Check size={14} className="paseo-mini-check" aria-hidden="true" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Fast / Lightweight context toggle ([Zap]) */}
            <button
              type="button"
              className="paseo-toolbar-icon-btn"
              aria-pressed={fastMode}
              aria-label={t('composer.fastAria')}
              title={fastMode ? t('composer.fastOnTitle') : t('composer.fastOffTitle')}
              onClick={onToggleFastMode}
            >
              <Zap size={15} strokeWidth={1.8} aria-hidden="true" />
            </button>

            {/* Quick Skills / Commands ([SlidersHorizontal]) */}
            <div className="paseo-toolbar-anchor">
              <button
                type="button"
                className={`paseo-toolbar-icon-btn${openMenu === 'skills' ? ' is-open' : ''}`}
                aria-label={t('composer.skillsAria')}
                aria-expanded={openMenu === 'skills'}
                title={t('composer.skillsTitle')}
                onClick={() => setOpenMenu((m) => (m === 'skills' ? null : 'skills'))}
              >
                <SlidersHorizontal size={15} strokeWidth={1.8} aria-hidden="true" />
              </button>

              {openMenu === 'skills' && (
                <div className="paseo-mini-popover paseo-mini-popover--wide" aria-label={t('composer.skillsHead')}>
                  <div className="paseo-mini-head">{t('composer.skillsHead')}</div>
                  {SLASH_COMMANDS.map((item) => {
                    const Icon = item.Icon;
                    return (
                      <button
                        key={item.cmd}
                        type="button"
                        className="paseo-mini-option"
                        disabled={isRunning}
                        onClick={() => submit(t(item.promptKey))}
                      >
                        <Icon size={14} aria-hidden="true" />
                        <span className="paseo-mini-option-main">
                          <span className="paseo-mini-option-title">{item.cmd}</span>
                          <span className="paseo-mini-option-hint">{t(item.labelKey)}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          <div className="paseo-toolbar-group" role="group" aria-label={t('composer.groupSendAria')}>
            {/* Paseo Context Window Ring + Popover */}
            <ContextWindowMeter usage={contextUsage} />

            {/* Voice Dictation ([Mic]) */}
            <button
              type="button"
              className="paseo-toolbar-icon-btn"
              aria-pressed={dictating}
              aria-label={dictating ? t('composer.voiceStopAria') : t('composer.voiceStartAria')}
              title={dictating ? t('composer.voiceListening') : t('composer.voiceReady')}
              onClick={toggleVoice}
            >
              {dictating ? (
                <MicOff size={16} strokeWidth={1.8} aria-hidden="true" />
              ) : (
                <Mic size={16} strokeWidth={1.8} aria-hidden="true" />
              )}
            </button>

            {/* Rightmost Send / Stop / Voice-Waveform disc */}
            {isRunning ? (
              <button
                type="button"
                className="paseo-toolbar-disc paseo-toolbar-disc--stop"
                onClick={onStop}
                aria-label={t('composer.stopAria')}
                title={t('composer.stopTitle')}
              >
                <Square size={12} fill="currentColor" aria-hidden="true" />
              </button>
            ) : hasText ? (
              <button
                type="button"
                className="paseo-toolbar-disc"
                onClick={() => submit()}
                aria-label={t('composer.sendAria')}
                title={t('composer.sendTitle')}
              >
                <ArrowUp size={15} strokeWidth={2.2} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="paseo-toolbar-icon-btn"
                onClick={toggleVoice}
                aria-label={t('composer.voiceChatAria')}
                title={t('composer.voiceReady')}
              >
                <AudioLines size={16} strokeWidth={1.85} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
