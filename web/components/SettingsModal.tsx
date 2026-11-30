import React, { useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  ImagePlus,
  LogOut,
  QrCode,
  RefreshCw,
  Save,
  Send,
  Trash2,
} from 'lucide-react';
import type {
  AgentProviderInfo,
  AiProvider,
  IntegrationStatus,
  McpRegistrySnapshot,
  NewsCategory,
  NewsFeedSource,
  TelegramQrLoginState,
} from '../../shared/types';
import { api } from '../lib/api';
import {
  applyThemePreference,
  readStoredTheme,
  type ThemePreference,
} from '../lib/theme';
import { ProviderIcon } from '../src/components/icons/ProviderIcons';
import { AgentStatusDot } from '../src/components/ui/AgentStatusDot';
import { useI18n, type Locale, type TranslationKey } from '../src/i18n';
import { getDaemonBaseUrl, setDaemonBaseUrl } from '../src/lib/daemon';
import {
  DEFAULT_HOME_LAYOUT,
  HOME_LAYOUT_ITEMS,
  saveHomeLayout,
  type HomeLayoutConfig,
} from '../src/lib/home-layout';
import {
  applyPaseoTint,
  applyWallpaperPreset,
  compressWallpaperFile,
  PASEO_TINT_PRESETS,
  readCustomWallpaper,
  readStoredTint,
  readStoredWallpaper,
  saveCustomWallpaper,
  WALLPAPER_PRESETS,
  type PaseoTint,
  type WallpaperPreset,
} from '../src/styles/theme';
import { ModalDialog } from './ModalDialog';

export type SettingsTab = 'appearance' | 'agents' | 'mcp';

interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  onClose: () => void;
  status: IntegrationStatus | null;
  providers: AgentProviderInfo[];
  onRefreshProviders: () => Promise<void>;
  onWallpaperChange: (w: WallpaperPreset, customUrl?: string) => void;
  homeLayout: HomeLayoutConfig;
  onHomeLayoutChange: (cfg: HomeLayoutConfig) => void;
  onUpdated: (msg: string) => void;
}

const WALLPAPER_LABEL_KEYS: Record<Exclude<WallpaperPreset, 'custom'>, TranslationKey> = {
  alpine: 'settings.wpAlpine',
  aurora: 'settings.wpAurora',
  dusk: 'settings.wpDusk',
  nordic: 'settings.wpNordic',
  minimal: 'settings.wpMinimal',
};

function QrMatrixSvg({ matrix }: { matrix: number[][] }) {
  const n = matrix.length;
  return (
    <svg
      viewBox={`0 0 ${n} ${n}`}
      width={168}
      height={168}
      style={{ background: '#ffffff', borderRadius: 10, padding: 8, display: 'block' }}
      role="img"
      aria-label="Telegram QR Login"
    >
      {matrix.map((row, y) =>
        row.map((cell, x) =>
          cell ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#09090b" /> : null
        )
      )}
    </svg>
  );
}

export function SettingsModal({
  open,
  initialTab = 'appearance',
  onClose,
  status,
  providers,
  onRefreshProviders,
  onWallpaperChange,
  homeLayout,
  onHomeLayoutChange,
  onUpdated,
}: SettingsModalProps) {
  const { locale, setLocale, t } = useI18n();
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Appearance
  const [theme, setTheme] = useState<ThemePreference>(() => readStoredTheme());
  const [tint, setTint] = useState<PaseoTint>(() => readStoredTint());
  const [wallpaper, setWallpaper] = useState<WallpaperPreset>(() => readStoredWallpaper());
  const [customWp, setCustomWp] = useState<string>(() => readCustomWallpaper());
  const [customUrlDraft, setCustomUrlDraft] = useState('');
  const [showCustomInput, setShowCustomInput] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Agents & AI API
  const [daemonUrl, setDaemonUrl] = useState<string>(() => getDaemonBaseUrl() || 'http://127.0.0.1:3010');
  const [aiProvider, setAiProvider] = useState<AiProvider>('gemini');
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiModel, setGeminiModel] = useState('gemini-2.5-flash');
  const [openaiKey, setOpenaiKey] = useState('');
  const [openaiBaseUrl, setOpenaiBaseUrl] = useState('https://api.openai.com/v1');
  const [openaiModel, setOpenaiModel] = useState('gpt-4o-mini');
  const [anthropicKey, setAnthropicKey] = useState('');
  const [anthropicModel, setAnthropicModel] = useState('claude-sonnet-4-5');
  const [autoApprove, setAutoApprove] = useState(false);
  const [showSecrets, setShowSecrets] = useState(false);

  // Unified MCP Registry & Managed Installers
  const [mcpRegistry, setMcpRegistry] = useState<McpRegistrySnapshot | null>(null);
  const [mcpJsonDraft, setMcpJsonDraft] = useState('{\n  "mcpServers": {}\n}');
  const [mcpJsonDirty, setMcpJsonDirty] = useState(false);
  const [mcpBusy, setMcpBusy] = useState<string | null>(null);

  // TelegramMCP login state
  const [tgApiId, setTgApiId] = useState('');
  const [tgApiHash, setTgApiHash] = useState('');
  const [tgQr, setTgQr] = useState<TelegramQrLoginState | null>(null);
  const [tg2faPassword, setTg2faPassword] = useState('');

  // NotionMCP OAuth & fallback token state
  const [notionMcpToken, setNotionMcpToken] = useState('');
  const [notionOAuthWaiting, setNotionOAuthWaiting] = useState(false);

  // News sources manager
  const [newsSources, setNewsSources] = useState<NewsFeedSource[]>([]);
  const [newRssName, setNewRssName] = useState('');
  const [newRssUrl, setNewRssUrl] = useState('');
  const [newRssCat, setNewRssCat] = useState<Exclude<NewsCategory, 'all'>>('tech');

  const idPrefix = useId();

  const loadSettings = async () => {
    const [{ settings }, { registry }, { sources }] = await Promise.all([
      api.getSettings(),
      api.getMcpRegistry(),
      api.listNewsSources().catch(() => ({ sources: [] as NewsFeedSource[] })),
    ]);
    setAiProvider(settings.aiProvider);
    setGeminiKey(settings.geminiKeyPreview);
    setGeminiModel(settings.geminiModel);
    setOpenaiKey(settings.openaiKeyPreview);
    setOpenaiBaseUrl(settings.openaiBaseUrl);
    setOpenaiModel(settings.openaiModel);
    setAnthropicKey(settings.anthropicKeyPreview);
    setAnthropicModel(settings.anthropicModel);
    setAutoApprove(settings.autoApproveProposals);
    setMcpRegistry(registry);
    setMcpJsonDraft(registry.rawJson);
    setMcpJsonDirty(false);
    setNewsSources(sources);
  };

  const refreshMcpRegistry = async () => {
    const { registry } = await api.getMcpRegistry();
    setMcpRegistry(registry);
    setMcpJsonDraft(registry.rawJson);
    setMcpJsonDirty(false);
  };

  // Conditionally load input-switch-polyfill only when native <input type="checkbox" switch> is unsupported
  useEffect(() => {
    if (typeof HTMLInputElement !== 'undefined' && !('switch' in HTMLInputElement.prototype)) {
      import('input-switch-polyfill').catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setFeedback(null);
      setTgQr(null);
      setTg2faPassword('');
      setNotionOAuthWaiting(false);
      setTheme(readStoredTheme());
      setTint(readStoredTint());
      setWallpaper(readStoredWallpaper());
      const storedCustom = readCustomWallpaper();
      setCustomWp(storedCustom);
      setCustomUrlDraft(storedCustom.startsWith('http') ? storedCustom : '');
      setShowCustomInput(false);
      setDaemonUrl(getDaemonBaseUrl() || 'http://127.0.0.1:3010');
      loadSettings().catch(() => {});
    } else if (tgQr && (tgQr.status === 'waiting_qr' || tgQr.status === 'needs_password')) {
      api.cancelTelegramQrLogin().catch(() => {});
    }
  }, [open, initialTab]);

  // Poll QR login status while waiting for phone scan
  useEffect(() => {
    if (!open || !tgQr || (tgQr.status !== 'waiting_qr' && tgQr.status !== 'needs_password')) {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const res = await api.getTelegramQrLoginStatus();
        setTgQr(res.qr);
        setMcpRegistry(res.registry);
        if (res.qr.status === 'success') {
          setMcpJsonDraft(res.registry.rawJson);
          setFeedback({
            ok: true,
            text: `TelegramMCP connected (${res.qr.accountLabel || 'OK'}).`,
          });
          onUpdated('TelegramMCP connected.');
        } else if (res.qr.status === 'error' && res.qr.error) {
          setFeedback({ ok: false, text: res.qr.error });
        }
      } catch {
        // ignore transient poll error
      }
    }, 1800);
    return () => clearInterval(timer);
  }, [open, tgQr, onUpdated]);

  // Listen for Notion OAuth popup postMessage + fallback poll while waiting
  useEffect(() => {
    if (!open || !notionOAuthWaiting) return;

    const handleMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        ok?: boolean;
        message?: string;
      } | null;
      if (!data || data.type !== 'my-tasks-notion-oauth') return;
      setNotionOAuthWaiting(false);
      refreshMcpRegistry().catch(() => {});
      setFeedback({ ok: Boolean(data.ok), text: data.message || 'NotionMCP updated.' });
      if (data.ok) {
        onUpdated(data.message || 'NotionMCP connected.');
      }
    };

    window.addEventListener('message', handleMessage);
    const poll = setInterval(async () => {
      try {
        const { registry } = await api.getMcpRegistry();
        if (registry.managed.NotionMCP.connected && registry.managed.NotionMCP.authMode === 'oauth') {
          setNotionOAuthWaiting(false);
          setMcpRegistry(registry);
          setMcpJsonDraft(registry.rawJson);
          setMcpJsonDirty(false);
          const msg = `NotionMCP connected (${registry.managed.NotionMCP.accountLabel || 'OAuth'}).`;
          setFeedback({ ok: true, text: msg });
          onUpdated(msg);
        }
      } catch {
        // ignore transient poll error
      }
    }, 2000);

    return () => {
      window.removeEventListener('message', handleMessage);
      clearInterval(poll);
    };
  }, [open, notionOAuthWaiting, onUpdated]);

  const selectPresetWallpaper = (id: WallpaperPreset) => {
    setWallpaper(id);
    applyWallpaperPreset(id);
    onWallpaperChange(id, customWp);
  };

  const handleUploadWallpaper = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressWallpaperFile(file);
      saveCustomWallpaper(dataUrl);
      setCustomWp(dataUrl);
      setWallpaper('custom');
      applyWallpaperPreset('custom');
      onWallpaperChange('custom', dataUrl);
      setFeedback({ ok: true, text: t('settings.wpUpdated') });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : t('common.error') });
    } finally {
      e.target.value = '';
    }
  };

  const handleApplyWallpaperUrl = () => {
    const url = customUrlDraft.trim();
    if (!/^https?:\/\//i.test(url)) {
      setFeedback({ ok: false, text: t('settings.wpInvalidUrl') });
      return;
    }
    try {
      saveCustomWallpaper(url);
      setCustomWp(url);
      setWallpaper('custom');
      applyWallpaperPreset('custom');
      onWallpaperChange('custom', url);
      setShowCustomInput(false);
      setFeedback({ ok: true, text: t('settings.wpUpdated') });
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : t('common.error') });
    }
  };

  const handleClearCustomWallpaper = () => {
    saveCustomWallpaper('');
    setCustomWp('');
    setCustomUrlDraft('');
    selectPresetWallpaper('alpine');
  };

  const handleSave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      if (daemonUrl.trim() && /^https?:\/\//i.test(daemonUrl.trim())) {
        setDaemonBaseUrl(daemonUrl.trim());
      }
      if (tab === 'mcp' && mcpJsonDirty) {
        const { registry } = await api.saveMcpRegistryJson(mcpJsonDraft);
        setMcpRegistry(registry);
        setMcpJsonDraft(registry.rawJson);
        setMcpJsonDirty(false);
      }
      await api.saveSettings({
        aiProvider,
        geminiApiKey: geminiKey,
        geminiModel,
        openaiApiKey: openaiKey,
        openaiBaseUrl,
        openaiModel,
        anthropicApiKey: anthropicKey,
        anthropicModel,
        autoApproveProposals: autoApprove,
      });
      setFeedback({ ok: true, text: t('common.saved') });
      onUpdated(t('settings.savedToast'));
    } catch (err) {
      setFeedback({ ok: false, text: err instanceof Error ? err.message : t('common.error') });
    } finally {
      setSaving(false);
    }
  };

  const copySnippet = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ ok: true, text: `${t('common.copied')} (${label}).` });
    } catch {
      setFeedback({ ok: false, text: t('common.copyFailed') });
    }
  };

  const httpUrl = status?.mcp.httpUrl || 'http://127.0.0.1:3010/mcp';
  const stdioEntry = status?.mcp.stdioCommand || '/path/to/my-tasks/dist-server/server/mcp/stdio.js';
  const claudeCliSnippet = `claude mcp add --transport http my-tasks ${httpUrl}`;
  const codexCliSnippet = `codex mcp add my-tasks --url ${httpUrl}`;
  const jsonStdioSnippet = JSON.stringify(
    { mcpServers: { 'my-tasks': { command: 'node', args: ['--no-warnings', stdioEntry] } } },
    null,
    2
  );

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={t('settings.title')}
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            {t('common.close')}
          </button>
          <button type="button" className="btn btn--primary" onClick={() => handleSave()} disabled={saving}>
            <Save size={14} aria-hidden="true" />
            {saving ? t('common.saving') : t('common.save')}
          </button>
        </>
      }
    >
      <div className="settings-tabs" role="tablist" aria-label={t('settings.tabsAria')}>
        {(
          [
            ['appearance', t('settings.tabAppearance')],
            ['agents', t('settings.tabAgents')],
            ['mcp', t('settings.tabMcp')],
          ] as Array<[SettingsTab, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            className="settings-tab"
            aria-selected={tab === key}
            onClick={() => {
              setTab(key);
              setFeedback(null);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          role={feedback.ok ? 'status' : 'alert'}
          className={`badge ${feedback.ok ? 'badge--create' : 'badge--overdue'}`}
          style={{
            display: 'block',
            padding: '0.45rem 0.7rem',
            borderRadius: '6px',
            marginBottom: '0.85rem',
            whiteSpace: 'normal',
          }}
        >
          {feedback.text}
        </div>
      )}

      <form className="form-stack" style={{ gap: '0.75rem' }} onSubmit={handleSave}>
        {tab === 'appearance' && (
          <>
            {/* Language */}
            <div className="settings-row">
              <span className="settings-row-label">{t('settings.language')}</span>
              <div className="pill-group" role="group" aria-label={t('settings.languageAria')}>
                {(
                  [
                    ['en', 'English'],
                    ['vi', 'Tiếng Việt'],
                  ] as Array<[Locale, string]>
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className="pill-btn"
                    aria-pressed={locale === val}
                    onClick={() => setLocale(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Theme Mode */}
            <div className="settings-row">
              <span className="settings-row-label">{t('settings.theme')}</span>
              <div className="pill-group" role="group" aria-label={t('settings.themeAria')}>
                {(
                  [
                    ['system', t('settings.themeSystem')],
                    ['light', t('settings.themeLight')],
                    ['dark', t('settings.themeDark')],
                  ] as Array<[ThemePreference, string]>
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    className="pill-btn"
                    aria-pressed={theme === val}
                    onClick={() => {
                      setTheme(val);
                      applyThemePreference(val);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Paseo Tint */}
            <div className="settings-row">
              <span className="settings-row-label">{t('settings.accent')}</span>
              <div className="swatch-row" role="group" aria-label={t('settings.accentAria')}>
                {PASEO_TINT_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="swatch-btn"
                    aria-pressed={tint === preset.id}
                    onClick={() => {
                      setTint(preset.id);
                      applyPaseoTint(preset.id);
                    }}
                  >
                    <span className="swatch-dot" style={{ background: preset.accent }} />
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Wallpaper Visual Picker (Presets + Upload / URL) */}
            <div style={{ paddingTop: 6 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <span className="settings-row-label">{t('settings.wallpaper')}</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImagePlus size={13} aria-hidden="true" />
                    {t('settings.uploadImage')}
                  </button>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => setShowCustomInput((v) => !v)}
                  >
                    {t('settings.pasteUrl')}
                  </button>
                  {customWp && (
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={handleClearCustomWallpaper}
                      aria-label={t('settings.clearCustomWp')}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="visually-hidden"
                onChange={handleUploadWallpaper}
                aria-label={t('settings.chooseImageAria')}
              />

              <div className="wp-grid">
                {WALLPAPER_PRESETS.map((wp) => (
                  <button
                    key={wp.id}
                    type="button"
                    className="wp-card"
                    aria-pressed={wallpaper === wp.id}
                    onClick={() => selectPresetWallpaper(wp.id)}
                  >
                    <span className="wp-thumb" style={{ background: wp.previewCss }} />
                    <span>{t(WALLPAPER_LABEL_KEYS[wp.id])}</span>
                  </button>
                ))}

                <button
                  type="button"
                  className="wp-card"
                  aria-pressed={wallpaper === 'custom'}
                  onClick={() => {
                    if (customWp) {
                      selectPresetWallpaper('custom');
                    } else {
                      fileInputRef.current?.click();
                    }
                  }}
                >
                  <span
                    className="wp-thumb"
                    style={
                      customWp
                        ? { backgroundImage: `url("${customWp}")` }
                        : { background: 'var(--surface2)' }
                    }
                  >
                    {!customWp && <ImagePlus size={16} aria-hidden="true" />}
                  </span>
                  <span>{t('settings.wpCustom')}</span>
                </button>
              </div>

              {showCustomInput && (
                <div className="wp-custom-bar">
                  <label htmlFor={`${idPrefix}-wp-url`} className="visually-hidden">
                    {t('settings.wpUrlAria')}
                  </label>
                  <input
                    id={`${idPrefix}-wp-url`}
                    type="url"
                    placeholder="https://example.com/wallpaper.jpg"
                    value={customUrlDraft}
                    onChange={(e) => setCustomUrlDraft(e.target.value)}
                  />
                  <button type="button" className="btn btn--primary btn--sm" onClick={handleApplyWallpaperUrl}>
                    {t('common.apply')}
                  </button>
                </div>
              )}
            </div>

            {/* Home Layout Visibility Switches */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, marginTop: 4 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 8,
                }}
              >
                <span className="settings-row-label">{t('settings.homeLayout')}</span>
                {Object.values(homeLayout).some((v) => !v) && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      saveHomeLayout(DEFAULT_HOME_LAYOUT);
                      onHomeLayoutChange(DEFAULT_HOME_LAYOUT);
                    }}
                  >
                    {t('settings.showAll')}
                  </button>
                )}
              </div>

              <div className="layout-switch-grid">
                {HOME_LAYOUT_ITEMS.map((item) => (
                  <label key={item.key} className="layout-switch-row">
                    <span>{t(item.labelKey)}</span>
                    <input
                      type="checkbox"
                      {...({ switch: '' } as Record<string, string>)}
                      checked={homeLayout[item.key]}
                      onChange={(e) => {
                        const next: HomeLayoutConfig = {
                          ...homeLayout,
                          [item.key]: e.target.checked,
                        };
                        saveHomeLayout(next);
                        onHomeLayoutChange(next);
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>

            {/* News Sources & Custom RSS Feeds */}
            {homeLayout.showNews && newsSources.length > 0 && (
              <details style={{ borderTop: '1px solid var(--border)', paddingTop: 12, marginTop: 4 }}>
                <summary
                  style={{
                    cursor: 'pointer',
                    fontSize: 13,
                    fontWeight: 600,
                    color: 'var(--fg)',
                    userSelect: 'none',
                  }}
                >
                  {t('settings.newsSourcesTitle')} ({newsSources.filter((s) => s.enabled).length}/
                  {newsSources.length})
                </summary>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 10 }}>
                  {newsSources.map((src) => (
                    <div
                      key={src.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 8,
                        background: 'var(--surface2)',
                        border: '1px solid var(--border)',
                        fontSize: 12.5,
                      }}
                    >
                      <div style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                        <strong style={{ whiteSpace: 'nowrap' }}>{src.name}</strong>
                        <span
                          style={{
                            fontSize: 10.5,
                            textTransform: 'uppercase',
                            padding: '1px 6px',
                            borderRadius: 999,
                            background: 'var(--surface1)',
                            color: 'var(--fg-muted)',
                          }}
                        >
                          {src.category}
                        </span>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {!src.builtin && (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            aria-label={t('common.delete')}
                            onClick={async () => {
                              try {
                                const { sources } = await api.deleteNewsSource(src.id);
                                setNewsSources(sources);
                                window.dispatchEvent(new Event('my-tasks:news-sources-changed'));
                                setFeedback({ ok: true, text: t('settings.newsSourceRemoved') });
                              } catch (err) {
                                setFeedback({
                                  ok: false,
                                  text: err instanceof Error ? err.message : t('common.error'),
                                });
                              }
                            }}
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        )}
                        <input
                          type="checkbox"
                          {...({ switch: '' } as Record<string, string>)}
                          checked={src.enabled}
                          aria-label={src.name}
                          onChange={async (e) => {
                            try {
                              const { sources } = await api.toggleNewsSource(
                                src.id,
                                e.target.checked
                              );
                              setNewsSources(sources);
                              window.dispatchEvent(new Event('my-tasks:news-sources-changed'));
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            }
                          }}
                        />
                      </div>
                    </div>
                  ))}

                  {/* Add custom RSS feed */}
                  <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      placeholder={t('settings.newsAddNamePlaceholder')}
                      value={newRssName}
                      onChange={(e) => setNewRssName(e.target.value)}
                      style={{ flex: '1 1 120px' }}
                    />
                    <input
                      type="url"
                      placeholder={t('settings.newsAddUrlPlaceholder')}
                      value={newRssUrl}
                      onChange={(e) => setNewRssUrl(e.target.value)}
                      style={{ flex: '2 1 200px' }}
                    />
                    <select
                      value={newRssCat}
                      onChange={(e) =>
                        setNewRssCat(e.target.value as Exclude<NewsCategory, 'all'>)
                      }
                      style={{ width: 96 }}
                    >
                      <option value="tech">{t('home.newsCatTech')}</option>
                      <option value="vn">{t('home.newsCatVn')}</option>
                      <option value="world">{t('home.newsCatWorld')}</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={!newRssUrl.trim()}
                      onClick={async () => {
                        setFeedback(null);
                        try {
                          const { sources } = await api.addNewsSource({
                            name: newRssName,
                            url: newRssUrl,
                            category: newRssCat,
                          });
                          setNewsSources(sources);
                          setNewRssName('');
                          setNewRssUrl('');
                          window.dispatchEvent(new Event('my-tasks:news-sources-changed'));
                          setFeedback({ ok: true, text: t('settings.newsSourceAdded') });
                        } catch (err) {
                          setFeedback({
                            ok: false,
                            text: err instanceof Error ? err.message : t('common.error'),
                          });
                        }
                      }}
                    >
                      {t('common.add')}
                    </button>
                  </div>
                </div>
              </details>
            )}
          </>
        )}

        {tab === 'agents' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="settings-row-label">{t('settings.localClis')}</span>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={async () => {
                  await onRefreshProviders();
                  setFeedback({ ok: true, text: t('settings.rescanDone') });
                }}
              >
                <RefreshCw size={13} aria-hidden="true" />
                {t('settings.rescan')}
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {providers.map((p) => (
                <div
                  key={p.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '7px 10px',
                    borderRadius: 8,
                    background: 'var(--surface2)',
                    border: '1px solid var(--border)',
                    fontSize: 13,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <ProviderIcon provider={p.id} size={15} />
                    <strong>{p.name}</strong>
                    {p.version && (
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--fg-extra-muted)' }}>
                        {p.version.split(' ')[0]}
                      </span>
                    )}
                  </span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--fg-muted)' }}>
                    <AgentStatusDot status={p.installed ? 'online' : 'offline'} size={6} />
                    {p.installed ? t('settings.ready') : t('model.notInstalled')}
                  </span>
                </div>
              ))}
            </div>

            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600, color: 'var(--fg-muted)' }}>
                {t('settings.aiApiOptional')}
              </summary>
              <div className="form-stack" style={{ marginTop: 10 }}>
                <div className="pill-group">
                  {(
                    [
                      ['gemini', 'Gemini'],
                      ['openai', 'OpenAI'],
                      ['anthropic', 'Claude'],
                    ] as Array<[AiProvider, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className="pill-btn"
                      aria-pressed={aiProvider === key}
                      onClick={() => setAiProvider(key)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {aiProvider === 'gemini' && (
                  <div className="form-row-2">
                    <div>
                      <label htmlFor={`${idPrefix}-gkey`}>{t('settings.apiKey')}</label>
                      <div className="password-wrap">
                        <input
                          id={`${idPrefix}-gkey`}
                          type={showSecrets ? 'text' : 'password'}
                          value={geminiKey}
                          onChange={(e) => setGeminiKey(e.target.value)}
                          placeholder="AIza..."
                          autoComplete="off"
                        />
                        <button
                          type="button"
                          className="btn btn--icon"
                          aria-pressed={showSecrets}
                          aria-label={showSecrets ? t('settings.hideKey') : t('settings.showKey')}
                          onClick={() => setShowSecrets((v) => !v)}
                        >
                          {showSecrets ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`${idPrefix}-gmod`}>{t('settings.model')}</label>
                      <input
                        id={`${idPrefix}-gmod`}
                        type="text"
                        value={geminiModel}
                        onChange={(e) => setGeminiModel(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {aiProvider === 'openai' && (
                  <>
                    <div className="form-row-2">
                      <div>
                        <label htmlFor={`${idPrefix}-okey`}>{t('settings.apiKey')}</label>
                        <input
                          id={`${idPrefix}-okey`}
                          type={showSecrets ? 'text' : 'password'}
                          value={openaiKey}
                          onChange={(e) => setOpenaiKey(e.target.value)}
                          placeholder="sk-..."
                          autoComplete="off"
                        />
                      </div>
                      <div>
                        <label htmlFor={`${idPrefix}-omod`}>{t('settings.model')}</label>
                        <input
                          id={`${idPrefix}-omod`}
                          type="text"
                          value={openaiModel}
                          onChange={(e) => setOpenaiModel(e.target.value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`${idPrefix}-ourl`}>{t('settings.baseUrl')}</label>
                      <input
                        id={`${idPrefix}-ourl`}
                        type="url"
                        value={openaiBaseUrl}
                        onChange={(e) => setOpenaiBaseUrl(e.target.value)}
                      />
                    </div>
                  </>
                )}

                {aiProvider === 'anthropic' && (
                  <div className="form-row-2">
                    <div>
                      <label htmlFor={`${idPrefix}-akey`}>{t('settings.apiKey')}</label>
                      <input
                        id={`${idPrefix}-akey`}
                        type={showSecrets ? 'text' : 'password'}
                        value={anthropicKey}
                        onChange={(e) => setAnthropicKey(e.target.value)}
                        placeholder="sk-ant-..."
                        autoComplete="off"
                      />
                    </div>
                    <div>
                      <label htmlFor={`${idPrefix}-amod`}>{t('settings.model')}</label>
                      <input
                        id={`${idPrefix}-amod`}
                        type="text"
                        value={anthropicModel}
                        onChange={(e) => setAnthropicModel(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      id={`${idPrefix}-auto`}
                      type="checkbox"
                      checked={autoApprove}
                      onChange={(e) => setAutoApprove(e.target.checked)}
                      style={{ width: 16, height: 16 }}
                    />
                    <label htmlFor={`${idPrefix}-auto`} style={{ margin: 0, fontWeight: 500 }}>
                      {t('settings.autoApprove')}
                    </label>
                  </div>
                  <button
                    type="button"
                    className="btn btn--sm"
                    onClick={async () => {
                      await handleSave();
                      try {
                        const r = await api.testAi();
                        setFeedback({ ok: r.ok, text: r.message });
                      } catch (err) {
                        setFeedback({ ok: false, text: err instanceof Error ? err.message : t('common.error') });
                      }
                    }}
                  >
                    {t('settings.testAi')}
                  </button>
                </div>
              </div>
            </details>
          </>
        )}

        {tab === 'mcp' && (
          <>
            {/* 1. Managed MCP Templates (Installed inside server) */}
            <div className="mcp-managed-list">
              {/* TelegramMCP */}
              <div className="mcp-card">
                <div className="mcp-card-head">
                  <div className="mcp-card-title">
                    <Send size={15} aria-hidden="true" />
                    <strong>TelegramMCP</strong>
                    <span className="ta-status-pill">
                      <AgentStatusDot
                        status={mcpRegistry?.managed.TelegramMCP.connected ? 'online' : 'offline'}
                        size={6}
                      />
                      {mcpRegistry?.managed.TelegramMCP.connected
                        ? mcpRegistry.managed.TelegramMCP.accountLabel || t('mcp.connected')
                        : mcpRegistry?.managed.TelegramMCP.installed
                        ? t('mcp.loginRequired')
                        : t('mcp.notInstalled')}
                    </span>
                  </div>

                  <div className="mcp-card-actions">
                    {!mcpRegistry?.managed.TelegramMCP.installed ? (
                      <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        disabled={mcpBusy !== null}
                        onClick={async () => {
                          setMcpBusy('install-tg');
                          setFeedback(null);
                          try {
                            const r = await api.installTelegramMcp(true);
                            setMcpRegistry(r.registry);
                            setMcpJsonDraft(r.registry.rawJson);
                            setMcpJsonDirty(false);
                            setFeedback({ ok: true, text: r.message });
                            onUpdated(r.message);
                          } catch (err) {
                            setFeedback({
                              ok: false,
                              text: err instanceof Error ? err.message : t('common.error'),
                            });
                          } finally {
                            setMcpBusy(null);
                          }
                        }}
                      >
                        <Download size={13} aria-hidden="true" />
                        {mcpBusy === 'install-tg' ? t('mcp.installing') : t('mcp.install')}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={mcpBusy !== null}
                          onClick={async () => {
                            setMcpBusy('qr-tg');
                            setFeedback(null);
                            try {
                              const r = await api.startTelegramQrLogin({
                                apiId: tgApiId || undefined,
                                apiHash: tgApiHash || undefined,
                              });
                              setTgQr(r.qr);
                              setMcpRegistry(r.registry);
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            } finally {
                              setMcpBusy(null);
                            }
                          }}
                        >
                          <QrCode size={13} aria-hidden="true" />
                          {mcpBusy === 'qr-tg' ? t('common.loading') : t('mcp.qrLogin')}
                        </button>

                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={mcpBusy !== null}
                          onClick={async () => {
                            setMcpBusy('test-tg');
                            try {
                              const r = await api.testTelegramMcp();
                              setMcpRegistry(r.registry);
                              setFeedback({ ok: r.ok, text: r.message });
                              if (r.ok) onUpdated(r.message);
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            } finally {
                              setMcpBusy(null);
                            }
                          }}
                        >
                          <CheckCircle2 size={13} aria-hidden="true" />
                          {t('mcp.verify')}
                        </button>

                        {mcpRegistry.managed.TelegramMCP.connected && (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            disabled={mcpBusy !== null}
                            aria-label={t('mcp.logout')}
                            title={t('mcp.logout')}
                            onClick={async () => {
                              const { registry } = await api.logoutTelegramMcp();
                              setMcpRegistry(registry);
                              setFeedback({ ok: true, text: t('mcp.loggedOut') });
                            }}
                          >
                            <LogOut size={13} aria-hidden="true" />
                          </button>
                        )}

                        <input
                          type="checkbox"
                          {...({ switch: '' } as Record<string, string>)}
                          checked={mcpRegistry.managed.TelegramMCP.enabled}
                          aria-label="Enable TelegramMCP"
                          onChange={async (e) => {
                            try {
                              const { registry } = await api.toggleMcpServer(
                                'TelegramMCP',
                                e.target.checked
                              );
                              setMcpRegistry(registry);
                              setMcpJsonDraft(registry.rawJson);
                              setMcpJsonDirty(false);
                              onUpdated('MCP updated.');
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            }
                          }}
                        />
                      </>
                    )}
                  </div>
                </div>

                {/* Live QR Login Panel */}
                {tgQr && (tgQr.status === 'waiting_qr' || tgQr.status === 'needs_password') && (
                  <div className="mcp-qr-panel">
                    {tgQr.status === 'waiting_qr' && tgQr.qrMatrix && (
                      <>
                        <QrMatrixSvg matrix={tgQr.qrMatrix} />
                        <div style={{ fontSize: 12.5, color: 'var(--fg-muted)', lineHeight: 1.5 }}>
                          <strong style={{ color: 'var(--fg)' }}>{t('mcp.scanQrTitle')}</strong>
                          <p style={{ margin: '4px 0 8px' }}>{t('mcp.scanQrHint')}</p>
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm"
                            onClick={async () => {
                              await api.cancelTelegramQrLogin();
                              setTgQr(null);
                            }}
                          >
                            {t('common.cancel')}
                          </button>
                        </div>
                      </>
                    )}
                    {tgQr.status === 'needs_password' && (
                      <div style={{ display: 'flex', gap: 6, width: '100%' }}>
                        <input
                          type="password"
                          placeholder={t('mcp.tg2faPlaceholder')}
                          value={tg2faPassword}
                          onChange={(e) => setTg2faPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={async () => {
                            await api.submitTelegram2faPassword(tg2faPassword);
                            setTg2faPassword('');
                          }}
                        >
                          {t('common.apply')}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {mcpRegistry?.managed.TelegramMCP.installed &&
                  !mcpRegistry.managed.TelegramMCP.hasCredentials && (
                    <div className="form-row-2" style={{ marginTop: 8 }}>
                      <input
                        type="text"
                        placeholder="TELEGRAM_API_ID (my.telegram.org)"
                        value={tgApiId}
                        onChange={(e) => setTgApiId(e.target.value)}
                      />
                      <input
                        type="password"
                        placeholder="TELEGRAM_API_HASH"
                        value={tgApiHash}
                        onChange={(e) => setTgApiHash(e.target.value)}
                      />
                    </div>
                  )}
              </div>

              {/* NotionMCP */}
              <div className="mcp-card">
                <div className="mcp-card-head">
                  <div className="mcp-card-title">
                    <FileText size={15} aria-hidden="true" />
                    <strong>NotionMCP</strong>
                    <span className="ta-status-pill">
                      <AgentStatusDot
                        status={mcpRegistry?.managed.NotionMCP.connected ? 'online' : 'offline'}
                        size={6}
                      />
                      {mcpRegistry?.managed.NotionMCP.connected
                        ? mcpRegistry.managed.NotionMCP.accountLabel || t('mcp.connected')
                        : t('mcp.notConnected')}
                    </span>
                  </div>

                  <div className="mcp-card-actions">
                    <button
                      type="button"
                      className={`btn btn--sm ${
                        mcpRegistry?.managed.NotionMCP.connected ? '' : 'btn--primary'
                      }`}
                      disabled={mcpBusy !== null}
                      onClick={async () => {
                        setMcpBusy('oauth-nt');
                        setFeedback(null);
                        try {
                          const { authorizeUrl } = await api.startNotionOAuth();
                          setNotionOAuthWaiting(true);
                          const popup = window.open(
                            authorizeUrl,
                            'my-tasks-notion-oauth',
                            'width=640,height=760,scrollbars=yes,resizable=yes'
                          );
                          if (!popup) {
                            window.open(authorizeUrl, '_blank');
                          }
                        } catch (err) {
                          setNotionOAuthWaiting(false);
                          setFeedback({
                            ok: false,
                            text: err instanceof Error ? err.message : t('common.error'),
                          });
                        } finally {
                          setMcpBusy(null);
                        }
                      }}
                    >
                      <ExternalLink size={13} aria-hidden="true" />
                      {mcpBusy === 'oauth-nt'
                        ? t('common.loading')
                        : mcpRegistry?.managed.NotionMCP.connected
                        ? t('mcp.reauthNotionOAuth')
                        : t('mcp.loginNotionOAuth')}
                    </button>

                    {Boolean(mcpRegistry?.config.mcpServers.NotionMCP) && (
                      <>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={mcpBusy !== null}
                          onClick={async () => {
                            setMcpBusy('test-nt');
                            try {
                              const r = await api.testNotionMcp();
                              setMcpRegistry(r.registry);
                              setMcpJsonDraft(r.registry.rawJson);
                              setMcpJsonDirty(false);
                              setFeedback({ ok: r.ok, text: r.message });
                              if (r.ok) onUpdated(r.message);
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            } finally {
                              setMcpBusy(null);
                            }
                          }}
                        >
                          <CheckCircle2 size={13} aria-hidden="true" />
                          {t('mcp.verify')}
                        </button>

                        {mcpRegistry?.managed.NotionMCP.connected &&
                          mcpRegistry.managed.NotionMCP.authMode === 'oauth' && (
                            <button
                              type="button"
                              className="btn btn--ghost btn--sm"
                              disabled={mcpBusy !== null}
                              aria-label={t('mcp.logout')}
                              title={t('mcp.logout')}
                              onClick={async () => {
                                const { registry } = await api.logoutNotionMcp();
                                setMcpRegistry(registry);
                                setMcpJsonDraft(registry.rawJson);
                                setMcpJsonDirty(false);
                                setFeedback({ ok: true, text: t('mcp.notionLoggedOut') });
                                onUpdated(t('mcp.notionLoggedOut'));
                              }}
                            >
                              <LogOut size={13} aria-hidden="true" />
                            </button>
                          )}

                        <input
                          type="checkbox"
                          {...({ switch: '' } as Record<string, string>)}
                          checked={Boolean(mcpRegistry?.managed.NotionMCP.enabled)}
                          aria-label="Enable NotionMCP"
                          onChange={async (e) => {
                            try {
                              const { registry } = await api.toggleMcpServer(
                                'NotionMCP',
                                e.target.checked
                              );
                              setMcpRegistry(registry);
                              setMcpJsonDraft(registry.rawJson);
                              setMcpJsonDirty(false);
                              onUpdated('MCP updated.');
                            } catch (err) {
                              setFeedback({
                                ok: false,
                                text: err instanceof Error ? err.message : t('common.error'),
                              });
                            }
                          }}
                        />
                      </>
                    )}
                  </div>
                </div>

                {notionOAuthWaiting && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'var(--surface2)',
                      fontSize: 12.5,
                      color: 'var(--fg-muted)',
                    }}
                  >
                    <span>{t('mcp.oauthWaiting')}</span>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => setNotionOAuthWaiting(false)}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                )}

                <details style={{ marginTop: 8 }}>
                  <summary
                    style={{
                      cursor: 'pointer',
                      fontSize: 12,
                      color: 'var(--fg-muted)',
                      userSelect: 'none',
                    }}
                  >
                    {t('mcp.notionTokenFallback')}
                  </summary>
                  <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    <input
                      id={`${idPrefix}-nt-mcp-tok`}
                      type="password"
                      placeholder="Notion Integration Token (ntn_...)"
                      value={notionMcpToken}
                      onChange={(e) => setNotionMcpToken(e.target.value)}
                      autoComplete="off"
                    />
                    <button
                      type="button"
                      className="btn btn--sm"
                      disabled={mcpBusy !== null || !notionMcpToken.trim()}
                      onClick={async () => {
                        setMcpBusy('install-nt');
                        setFeedback(null);
                        try {
                          const r = await api.installNotionMcp(notionMcpToken.trim());
                          setMcpRegistry(r.registry);
                          setMcpJsonDraft(r.registry.rawJson);
                          setMcpJsonDirty(false);
                          setNotionMcpToken('');
                          setFeedback({ ok: true, text: r.message });
                          onUpdated(r.message);
                        } catch (err) {
                          setFeedback({
                            ok: false,
                            text: err instanceof Error ? err.message : t('common.error'),
                          });
                        } finally {
                          setMcpBusy(null);
                        }
                      }}
                    >
                      <Download size={13} aria-hidden="true" />
                      {mcpBusy === 'install-nt' ? t('mcp.installing') : t('mcp.connect')}
                    </button>
                  </div>
                </details>
              </div>
            </div>

            {/* 2. Editable mcpServers JSON */}
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 6,
                }}
              >
                <label htmlFor={`${idPrefix}-mcp-json`} style={{ margin: 0 }}>
                  {t('mcp.jsonEditorTitle')}
                </label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => refreshMcpRegistry().catch(() => {})}
                    aria-label={t('common.refresh')}
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn btn--sm"
                    disabled={!mcpJsonDirty || mcpBusy !== null}
                    onClick={async () => {
                      setMcpBusy('save-json');
                      setFeedback(null);
                      try {
                        const { registry } = await api.saveMcpRegistryJson(mcpJsonDraft);
                        setMcpRegistry(registry);
                        setMcpJsonDraft(registry.rawJson);
                        setMcpJsonDirty(false);
                        setFeedback({ ok: true, text: t('mcp.jsonSaved') });
                        onUpdated(t('mcp.jsonSaved'));
                      } catch (err) {
                        setFeedback({
                          ok: false,
                          text: err instanceof Error ? err.message : t('common.error'),
                        });
                      } finally {
                        setMcpBusy(null);
                      }
                    }}
                  >
                    <Save size={12} aria-hidden="true" />
                    {t('mcp.saveJson')}
                  </button>
                </div>
              </div>
              <textarea
                id={`${idPrefix}-mcp-json`}
                rows={7}
                value={mcpJsonDraft}
                onChange={(e) => {
                  setMcpJsonDraft(e.target.value);
                  setMcpJsonDirty(true);
                }}
                spellCheck={false}
                style={{ fontFamily: 'var(--font-mono)', fontSize: 12, lineHeight: 1.5 }}
              />
            </div>

            {/* 3. Expose My Tasks MCP (collapsible) */}
            <details style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <summary style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 600, color: 'var(--fg-muted)' }}>
                {t('mcp.exposeSelfTitle')}
              </summary>
              <div className="form-stack" style={{ marginTop: 10 }}>
                <div>
                  <label htmlFor={`${idPrefix}-daemon`}>{t('settings.daemonUrl')}</label>
                  <input
                    id={`${idPrefix}-daemon`}
                    type="url"
                    value={daemonUrl}
                    onChange={(e) => setDaemonUrl(e.target.value)}
                    placeholder="http://127.0.0.1:3010"
                  />
                </div>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label style={{ margin: 0 }}>{t('settings.mcpHttpLabel')}</label>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => copySnippet(`${claudeCliSnippet}\n${codexCliSnippet}`, 'CLI')}
                    >
                      <Copy size={12} /> {t('common.copy')}
                    </button>
                  </div>
                  <pre className="code-block">{`${claudeCliSnippet}\n${codexCliSnippet}`}</pre>
                </div>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label style={{ margin: 0 }}>{t('settings.mcpStdioLabel')}</label>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => copySnippet(jsonStdioSnippet, 'JSON')}
                    >
                      <Copy size={12} /> {t('common.copy')}
                    </button>
                  </div>
                  <pre className="code-block">{jsonStdioSnippet}</pre>
                </div>
              </div>
            </details>
          </>
        )}
      </form>
    </ModalDialog>
  );
}
