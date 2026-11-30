import type {
  AgentAccessMode,
  AgentCreatePreferences,
  AgentEffortLevel,
  AgentProviderId,
  AgentProviderInfo,
  AgentProviderPreference,
  ConcreteAgentProviderId,
} from '../../../shared/types';
import { PROVIDER_DISPLAY_NAME } from '../components/icons/ProviderIcons';

const STORAGE_KEY = 'my-tasks.agent-preferences.v1';

const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  'auto',
  'claude',
  'codex',
  'agy',
  'gemini',
  'opencode',
]);

const VALID_CONCRETE: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'agy',
  'gemini',
  'opencode',
]);

const VALID_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh']);
const VALID_MODES: ReadonlySet<string> = new Set(['default', 'auto_edit', 'plan', 'full_access']);

export const DEFAULT_AGENT_PREFERENCES: AgentCreatePreferences = {
  provider: 'auto',
  providerPreferences: {},
};

export function normalizeAgentPreferences(raw: unknown): AgentCreatePreferences {
  if (!raw || typeof raw !== 'object') return DEFAULT_AGENT_PREFERENCES;
  const obj = raw as Partial<AgentCreatePreferences>;
  const provider: AgentProviderId =
    typeof obj.provider === 'string' && VALID_PROVIDERS.has(obj.provider)
      ? (obj.provider as AgentProviderId)
      : 'auto';

  const providerPreferences: AgentCreatePreferences['providerPreferences'] = {};
  if (obj.providerPreferences && typeof obj.providerPreferences === 'object') {
    for (const [k, v] of Object.entries(obj.providerPreferences)) {
      if (!VALID_CONCRETE.has(k) || !v || typeof v !== 'object') continue;
      const entry: AgentProviderPreference = {};
      if (typeof v.model === 'string' && v.model.trim()) entry.model = v.model.trim();
      if (typeof v.effort === 'string' && VALID_EFFORTS.has(v.effort)) {
        entry.effort = v.effort as AgentEffortLevel;
      }
      if (typeof v.accessMode === 'string' && VALID_MODES.has(v.accessMode)) {
        entry.accessMode = v.accessMode as AgentAccessMode;
      }
      if (typeof v.fastMode === 'boolean') {
        entry.fastMode = v.fastMode;
      }
      if (Object.keys(entry).length > 0) {
        providerPreferences[k as ConcreteAgentProviderId] = entry;
      }
    }
  }

  return { provider, providerPreferences };
}

export function loadLocalAgentPreferences(): AgentCreatePreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_AGENT_PREFERENCES;
    return normalizeAgentPreferences(JSON.parse(raw));
  } catch {
    return DEFAULT_AGENT_PREFERENCES;
  }
}

export function saveLocalAgentPreferences(prefs: AgentCreatePreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Paseo-style selection merge:
 * Remembers BOTH the chosen provider AND per-provider model, effort, accessMode, fastMode.
 */
export function mergeAgentSelection(
  current: AgentCreatePreferences,
  provider: AgentProviderId,
  modelId?: string | null
): AgentCreatePreferences {
  const nextMap = { ...current.providerPreferences };
  if (provider !== 'auto' && modelId !== undefined) {
    const prev = nextMap[provider] ?? {};
    const clean = modelId?.trim() ?? '';
    if (clean) {
      nextMap[provider] = { ...prev, model: clean };
    } else {
      const rest = { ...prev };
      delete rest.model;
      nextMap[provider] = rest;
    }
  }
  return {
    provider,
    providerPreferences: nextMap,
  };
}

export function mergeProviderOptions(
  current: AgentCreatePreferences,
  provider: AgentProviderId,
  providers: AgentProviderInfo[],
  patch: Partial<Pick<AgentProviderPreference, 'effort' | 'accessMode' | 'fastMode'>>
): AgentCreatePreferences {
  const target: ConcreteAgentProviderId | null =
    provider !== 'auto' ? provider : (providers.find((p) => p.installed)?.id ?? 'claude');
  if (!target) return current;
  const prev = current.providerPreferences[target] ?? {};
  return {
    ...current,
    providerPreferences: {
      ...current.providerPreferences,
      [target]: {
        ...prev,
        ...patch,
      },
    },
  };
}

export function resolveSelectedModelForProvider(
  prefs: AgentCreatePreferences,
  providers: AgentProviderInfo[],
  provider: AgentProviderId
): string | null {
  if (provider === 'auto') {
    return null;
  }
  const remembered = prefs.providerPreferences[provider]?.model?.trim();
  if (remembered) return remembered;

  const info = providers.find((p) => p.id === provider);
  if (info?.defaultModel) return info.defaultModel;
  return info?.models[0]?.id ?? null;
}

export function resolveOptionsForProvider(
  prefs: AgentCreatePreferences,
  providers: AgentProviderInfo[],
  provider: AgentProviderId
): { effort: AgentEffortLevel; accessMode: AgentAccessMode; fastMode: boolean } {
  const target: ConcreteAgentProviderId | null =
    provider !== 'auto' ? provider : (providers.find((p) => p.installed)?.id ?? null);
  const entry = target ? prefs.providerPreferences[target] : undefined;
  return {
    effort: entry?.effort ?? 'medium',
    accessMode: entry?.accessMode ?? 'full_access',
    fastMode: entry?.fastMode ?? false,
  };
}

export function resolveModelDisplayInfo(
  providers: AgentProviderInfo[],
  provider: AgentProviderId,
  modelId: string | null
): { providerLabel: string; modelLabel: string | null; triggerLabel: string } {
  if (provider === 'auto') {
    const firstInstalled = providers.find((p) => p.installed);
    return {
      providerLabel: 'Auto',
      modelLabel: firstInstalled ? firstInstalled.name : null,
      triggerLabel: 'Auto',
    };
  }

  const info = providers.find((p) => p.id === provider);
  const providerLabel = info?.name ?? PROVIDER_DISPLAY_NAME[provider];
  const matched = modelId ? info?.models.find((m) => m.id === modelId) : undefined;
  const modelLabel = matched?.label ?? (modelId || info?.defaultModel || null);

  const triggerLabel = modelLabel || providerLabel;
  return { providerLabel, modelLabel, triggerLabel };
}
