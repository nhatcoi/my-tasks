import { getDb, safeJsonParse } from '../db.js';
import { DEFAULT_TIMEZONE } from '../lib/dates.js';
import type {
  AgentAccessMode,
  AgentCreatePreferences,
  AgentEffortLevel,
  AgentProviderId,
  AiProvider,
  AppSettingsPublic,
  AppSettingsUpdate,
  ConcreteAgentProviderId,
} from '../../shared/types.js';

export interface InternalSettings {
  timezone: string;
  aiProvider: AiProvider;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicModel: string;
  autoApproveProposals: boolean;
  telegramBotToken: string;
  telegramAllowedUserIds: string;
  telegramDailyBriefTime: string;
  notionToken: string;
  notionDatabaseIds: string;
  notionLastSyncAt: string | null;
}

const SETTING_KEYS = [
  'timezone',
  'aiProvider',
  'geminiApiKey',
  'geminiModel',
  'openaiApiKey',
  'openaiBaseUrl',
  'openaiModel',
  'anthropicApiKey',
  'anthropicModel',
  'autoApproveProposals',
  'telegramBotToken',
  'telegramAllowedUserIds',
  'telegramDailyBriefTime',
  'notionToken',
  'notionDatabaseIds',
  'notionLastSyncAt',
  'agentPreferencesJson',
] as const;

type SettingKey = (typeof SETTING_KEYS)[number];

function readRawMap(): Record<string, string> {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

export function setSetting(key: SettingKey, value: string): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, now);
}

export function getInternalSettings(): InternalSettings {
  const map = readRawMap();
  const pick = (key: SettingKey, envKey: string, fallback = ''): string => {
    if (Object.prototype.hasOwnProperty.call(map, key)) {
      return map[key];
    }
    return process.env[envKey] ?? fallback;
  };

  const providerRaw = pick('aiProvider', 'AI_PROVIDER', 'gemini');
  const aiProvider: AiProvider =
    providerRaw === 'openai' || providerRaw === 'anthropic' ? providerRaw : 'gemini';

  return {
    timezone: pick('timezone', 'TZ', DEFAULT_TIMEZONE) || DEFAULT_TIMEZONE,
    aiProvider,
    geminiApiKey: pick('geminiApiKey', 'GEMINI_API_KEY', ''),
    geminiModel: pick('geminiModel', 'GEMINI_MODEL', 'gemini-2.5-flash') || 'gemini-2.5-flash',
    openaiApiKey: pick('openaiApiKey', 'OPENAI_API_KEY', ''),
    openaiBaseUrl: pick('openaiBaseUrl', 'OPENAI_BASE_URL', 'https://api.openai.com/v1') || 'https://api.openai.com/v1',
    openaiModel: pick('openaiModel', 'OPENAI_MODEL', 'gpt-4o-mini') || 'gpt-4o-mini',
    anthropicApiKey: pick('anthropicApiKey', 'ANTHROPIC_API_KEY', ''),
    anthropicModel: pick('anthropicModel', 'ANTHROPIC_MODEL', 'claude-sonnet-4-5') || 'claude-sonnet-4-5',
    autoApproveProposals: pick('autoApproveProposals', 'AUTO_APPROVE_PROPOSALS', 'false') === 'true',
    telegramBotToken: pick('telegramBotToken', 'TELEGRAM_BOT_TOKEN', ''),
    telegramAllowedUserIds: pick('telegramAllowedUserIds', 'TELEGRAM_ALLOWED_USER_IDS', ''),
    telegramDailyBriefTime: pick('telegramDailyBriefTime', 'TELEGRAM_DAILY_BRIEF_TIME', ''),
    notionToken: pick('notionToken', 'NOTION_TOKEN', ''),
    notionDatabaseIds: pick('notionDatabaseIds', 'NOTION_DATABASE_IDS', ''),
    notionLastSyncAt: map.notionLastSyncAt || null,
  };
}

export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function isAiConfigured(s: InternalSettings = getInternalSettings()): boolean {
  if (s.aiProvider === 'gemini') return Boolean(s.geminiApiKey.trim());
  if (s.aiProvider === 'openai') return Boolean(s.openaiApiKey.trim());
  if (s.aiProvider === 'anthropic') return Boolean(s.anthropicApiKey.trim());
  return false;
}

export function getActiveAiModel(s: InternalSettings = getInternalSettings()): string {
  if (s.aiProvider === 'gemini') return s.geminiModel;
  if (s.aiProvider === 'openai') return s.openaiModel;
  return s.anthropicModel;
}

export function updateSettings(patch: AppSettingsUpdate): InternalSettings {
  const secretFields: Array<[keyof AppSettingsUpdate, SettingKey]> = [
    ['geminiApiKey', 'geminiApiKey'],
    ['openaiApiKey', 'openaiApiKey'],
    ['anthropicApiKey', 'anthropicApiKey'],
    ['telegramBotToken', 'telegramBotToken'],
    ['notionToken', 'notionToken'],
  ];

  for (const [patchKey, settingKey] of secretFields) {
    const val = patch[patchKey];
    if (typeof val === 'string') {
      // Ignore unchanged masked values; allow empty string to clear
      if (!val.includes('••••')) {
        setSetting(settingKey, val.trim());
      }
    }
  }

  if (typeof patch.timezone === 'string' && patch.timezone.trim()) {
    setSetting('timezone', patch.timezone.trim());
  }
  if (patch.aiProvider && ['gemini', 'openai', 'anthropic'].includes(patch.aiProvider)) {
    setSetting('aiProvider', patch.aiProvider);
  }
  if (typeof patch.geminiModel === 'string' && patch.geminiModel.trim()) {
    setSetting('geminiModel', patch.geminiModel.trim());
  }
  if (typeof patch.openaiBaseUrl === 'string' && patch.openaiBaseUrl.trim()) {
    setSetting('openaiBaseUrl', patch.openaiBaseUrl.trim().replace(/\/+$/, ''));
  }
  if (typeof patch.openaiModel === 'string' && patch.openaiModel.trim()) {
    setSetting('openaiModel', patch.openaiModel.trim());
  }
  if (typeof patch.anthropicModel === 'string' && patch.anthropicModel.trim()) {
    setSetting('anthropicModel', patch.anthropicModel.trim());
  }
  if (typeof patch.autoApproveProposals === 'boolean') {
    setSetting('autoApproveProposals', patch.autoApproveProposals ? 'true' : 'false');
  }
  if (typeof patch.telegramAllowedUserIds === 'string') {
    setSetting('telegramAllowedUserIds', patch.telegramAllowedUserIds.trim());
  }
  if (typeof patch.telegramDailyBriefTime === 'string') {
    setSetting('telegramDailyBriefTime', patch.telegramDailyBriefTime.trim());
  }
  if (typeof patch.notionDatabaseIds === 'string') {
    setSetting('notionDatabaseIds', patch.notionDatabaseIds.trim());
  }

  return getInternalSettings();
}

export function getPublicSettings(botState: {
  running: boolean;
  username: string | null;
  error: string | null;
}): AppSettingsPublic {
  const s = getInternalSettings();
  return {
    timezone: s.timezone,
    aiProvider: s.aiProvider,
    geminiModel: s.geminiModel,
    geminiConfigured: Boolean(s.geminiApiKey.trim()),
    geminiKeyPreview: maskSecret(s.geminiApiKey),
    openaiBaseUrl: s.openaiBaseUrl,
    openaiModel: s.openaiModel,
    openaiConfigured: Boolean(s.openaiApiKey.trim()),
    openaiKeyPreview: maskSecret(s.openaiApiKey),
    anthropicModel: s.anthropicModel,
    anthropicConfigured: Boolean(s.anthropicApiKey.trim()),
    anthropicKeyPreview: maskSecret(s.anthropicApiKey),
    autoApproveProposals: s.autoApproveProposals,
    telegramConfigured: Boolean(s.telegramBotToken.trim()),
    telegramTokenPreview: maskSecret(s.telegramBotToken),
    telegramAllowedUserIds: s.telegramAllowedUserIds,
    telegramDailyBriefTime: s.telegramDailyBriefTime,
    telegramBotRunning: botState.running,
    telegramBotUsername: botState.username,
    telegramBotError: botState.error,
    notionConfigured: Boolean(s.notionToken.trim()),
    notionTokenPreview: maskSecret(s.notionToken),
    notionDatabaseIds: s.notionDatabaseIds,
    notionLastSyncAt: s.notionLastSyncAt,
  };
}

const VALID_AGENT_PROVIDERS: ReadonlySet<string> = new Set([
  'auto',
  'claude',
  'codex',
  'agy',
  'gemini',
  'opencode',
]);

const VALID_CONCRETE_PROVIDERS: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'agy',
  'gemini',
  'opencode',
]);

const VALID_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh']);
const VALID_ACCESS_MODES: ReadonlySet<string> = new Set(['default', 'auto_edit', 'plan', 'full_access']);

/**
 * Paseo-style persisted agent create preferences:
 * Remembers active provider AND per-provider model, effort, accessMode, and fastMode.
 */
export function getAgentPreferences(): AgentCreatePreferences {
  const map = readRawMap();
  const parsed = safeJsonParse<Partial<AgentCreatePreferences>>(map.agentPreferencesJson, {});
  const provider: AgentProviderId =
    typeof parsed.provider === 'string' && VALID_AGENT_PROVIDERS.has(parsed.provider)
      ? (parsed.provider as AgentProviderId)
      : 'auto';

  const providerPreferences: AgentCreatePreferences['providerPreferences'] = {};
  if (parsed.providerPreferences && typeof parsed.providerPreferences === 'object') {
    for (const [key, val] of Object.entries(parsed.providerPreferences)) {
      if (!VALID_CONCRETE_PROVIDERS.has(key) || !val || typeof val !== 'object') continue;
      const entry: {
        model?: string;
        effort?: AgentEffortLevel;
        accessMode?: AgentAccessMode;
        fastMode?: boolean;
      } = {};
      if (typeof val.model === 'string' && val.model.trim()) entry.model = val.model.trim();
      if (typeof val.effort === 'string' && VALID_EFFORTS.has(val.effort)) {
        entry.effort = val.effort as AgentEffortLevel;
      }
      if (typeof val.accessMode === 'string' && VALID_ACCESS_MODES.has(val.accessMode)) {
        entry.accessMode = val.accessMode as AgentAccessMode;
      }
      if (typeof val.fastMode === 'boolean') {
        entry.fastMode = val.fastMode;
      }
      if (Object.keys(entry).length > 0) {
        providerPreferences[key as ConcreteAgentProviderId] = entry;
      }
    }
  }

  return { provider, providerPreferences };
}

export function updateAgentPreferences(patch: {
  provider?: AgentProviderId;
  model?: string | null;
  effort?: AgentEffortLevel;
  accessMode?: AgentAccessMode;
  fastMode?: boolean;
  providerPreferences?: AgentCreatePreferences['providerPreferences'];
}): AgentCreatePreferences {
  const current = getAgentPreferences();
  const nextProvider: AgentProviderId =
    patch.provider && VALID_AGENT_PROVIDERS.has(patch.provider) ? patch.provider : current.provider;

  const nextMap: AgentCreatePreferences['providerPreferences'] = {
    ...current.providerPreferences,
  };

  if (patch.providerPreferences && typeof patch.providerPreferences === 'object') {
    for (const [key, val] of Object.entries(patch.providerPreferences)) {
      if (!VALID_CONCRETE_PROVIDERS.has(key) || !val || typeof val !== 'object') continue;
      const prev = nextMap[key as ConcreteAgentProviderId] ?? {};
      const merged = { ...prev };
      if (val.model !== undefined) {
        const m = typeof val.model === 'string' ? val.model.trim() : '';
        if (m) merged.model = m;
        else delete merged.model;
      }
      if (val.effort && VALID_EFFORTS.has(val.effort)) merged.effort = val.effort;
      if (val.accessMode && VALID_ACCESS_MODES.has(val.accessMode)) merged.accessMode = val.accessMode;
      if (typeof val.fastMode === 'boolean') merged.fastMode = val.fastMode;
      if (Object.keys(merged).length > 0) {
        nextMap[key as ConcreteAgentProviderId] = merged;
      } else {
        delete nextMap[key as ConcreteAgentProviderId];
      }
    }
  }

  if (nextProvider !== 'auto') {
    const prev = nextMap[nextProvider] ?? {};
    const merged = { ...prev };
    if (patch.model !== undefined) {
      const clean = typeof patch.model === 'string' ? patch.model.trim() : '';
      if (clean) merged.model = clean;
      else delete merged.model;
    }
    if (patch.effort && VALID_EFFORTS.has(patch.effort)) merged.effort = patch.effort;
    if (patch.accessMode && VALID_ACCESS_MODES.has(patch.accessMode)) merged.accessMode = patch.accessMode;
    if (typeof patch.fastMode === 'boolean') merged.fastMode = patch.fastMode;
    if (Object.keys(merged).length > 0) {
      nextMap[nextProvider] = merged;
    }
  }

  const next: AgentCreatePreferences = {
    provider: nextProvider,
    providerPreferences: nextMap,
  };
  setSetting('agentPreferencesJson', JSON.stringify(next));
  return next;
}
