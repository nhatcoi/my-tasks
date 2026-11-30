import React, { useId, useRef, useState } from 'react';
import { Mic, MicOff, Plus, Search } from 'lucide-react';
import type { AgentProviderId, AgentProviderInfo } from '../../../shared/types';
import { isImeComposing } from '../../lib/dates';
import { ProviderIcon } from '../components/icons/ProviderIcons';
import { useI18n } from '../i18n';
import { getSearchEngineLabel, runBrowserSearchInNewTab } from '../lib/search';
import { resolveModelDisplayInfo } from '../provider-selection/preferences';

interface CopilotOmnibarProps {
  selectedProvider: AgentProviderId;
  selectedModel?: string | null;
  providers?: AgentProviderInfo[];
  onSubmitAgent: (prompt: string) => void;
  onOpenQuickCapture: () => void;
  busy?: boolean;
}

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
 * Dual-mode Pill Search & Agent Bar:
 * - Enter -> Searches using the browser's active default search engine in a NEW TAB.
 * - Ctrl+Enter (or Cmd+Enter) -> Sends directly to the active local Agent CLI.
 */
export function CopilotOmnibar({
  selectedProvider,
  selectedModel = null,
  providers = [],
  onSubmitAgent,
  onOpenQuickCapture,
  busy = false,
}: CopilotOmnibarProps) {
  const { locale, t } = useI18n();
  const [value, setValue] = useState('');
  const [dictating, setDictating] = useState(false);
  const recRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const inputId = useId();

  const display = resolveModelDisplayInfo(providers, selectedProvider, selectedModel);
  const providerLabel =
    selectedProvider !== 'auto' && display.modelLabel
      ? `${display.providerLabel.split(' ')[0]} · ${display.modelLabel}`
      : display.providerLabel;
  const engineLabel = getSearchEngineLabel();

  const toggleVoice = () => {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      onOpenQuickCapture();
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
      if (txt) setValue((prev) => (prev ? `${prev} ${txt}` : txt));
    };
    rec.onend = () => setDictating(false);
    rec.onerror = () => setDictating(false);
    recRef.current = rec;
    rec.start();
    setDictating(true);
  };

  const triggerSearch = () => {
    const clean = value.trim();
    if (!clean) return;
    setValue('');
    runBrowserSearchInNewTab(clean);
  };

  const triggerAgent = () => {
    const clean = value.trim();
    if (!clean || busy) return;
    setValue('');
    onSubmitAgent(clean);
  };

  return (
    <div className="copilot-omnibar-wrap">
      <form
        className="copilot-omnibar"
        onSubmit={(e) => {
          e.preventDefault();
          triggerSearch();
        }}
        aria-label={t('omnibar.formAria')}
      >
        <button
          type="button"
          className="omnibar-plus-btn"
          onClick={onOpenQuickCapture}
          aria-label={t('omnibar.quickCaptureAria')}
          title={t('omnibar.quickCaptureTitle')}
        >
          <Plus size={19} strokeWidth={1.8} aria-hidden="true" />
        </button>

        <label htmlFor={inputId} className="visually-hidden">
          {t('omnibar.formAria')}
        </label>
        <input
          id={inputId}
          type="text"
          className="omnibar-input"
          placeholder={t('omnibar.placeholder', { engine: engineLabel, agent: providerLabel })}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isImeComposing(e)) {
              e.preventDefault();
              if (e.ctrlKey || e.metaKey) {
                triggerAgent();
              } else {
                triggerSearch();
              }
            }
          }}
        />

        <button
          type="button"
          className="omnibar-plus-btn"
          onClick={toggleVoice}
          aria-pressed={dictating}
          aria-label={dictating ? t('omnibar.voiceStop') : t('omnibar.voiceStart')}
          style={dictating ? { color: '#dc2626' } : undefined}
        >
          {dictating ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
        </button>

        <button
          type="button"
          className="omnibar-agent-btn"
          disabled={!value.trim() || busy}
          onClick={triggerAgent}
          title={t('omnibar.askAgentTitle', { agent: providerLabel })}
        >
          <ProviderIcon provider={selectedProvider} size={14} />
          <span>Agent</span>
        </button>

        <button
          type="submit"
          className="omnibar-send-btn"
          disabled={!value.trim()}
          aria-label={t('omnibar.searchNewTabAria', { engine: engineLabel })}
          title={t('omnibar.searchNewTabTitle')}
        >
          <Search size={16} strokeWidth={2.1} aria-hidden="true" />
        </button>
      </form>

      <div className="omnibar-hint">
        <span>
          <kbd className="omnibar-kbd">Enter</kbd> {t('omnibar.hintSearch', { engine: engineLabel })}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          <kbd className="omnibar-kbd">Ctrl+Enter</kbd> {t('omnibar.hintAgent', { agent: providerLabel })}
        </span>
      </div>
    </div>
  );
}
