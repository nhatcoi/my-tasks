import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AgentModelOption,
  AgentProviderId,
  AgentProviderInfo,
  ConcreteAgentProviderId,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

interface ProviderSpec {
  id: ConcreteAgentProviderId;
  name: string;
  command: string;
  description: string;
  accentColor: string;
  extraPaths: string[];
}

const HOME = os.homedir();

const PROVIDER_SPECS: ProviderSpec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    command: 'claude',
    description: 'Anthropic Claude Code CLI (stream-json + MCP)',
    accentColor: '#d97757',
    extraPaths: [path.join(HOME, '.local/bin/claude'), '/usr/local/bin/claude'],
  },
  {
    id: 'codex',
    name: 'Codex CLI',
    command: 'codex',
    description: 'OpenAI Codex CLI (exec --json)',
    accentColor: '#10a37f',
    extraPaths: [path.join(HOME, '.local/bin/codex'), '/usr/local/bin/codex'],
  },
  {
    id: 'agy',
    name: 'Antigravity (AGY)',
    command: 'agy',
    description: 'Google Antigravity CLI (stream-json)',
    accentColor: '#3b82f6',
    extraPaths: [path.join(HOME, '.local/bin/agy'), '/usr/local/bin/agy'],
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    command: 'gemini',
    description: 'Google Gemini CLI (-o stream-json)',
    accentColor: '#6366f1',
    extraPaths: [path.join(HOME, '.local/bin/gemini'), '/usr/local/bin/gemini'],
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    description: 'OpenCode CLI (run --format json)',
    accentColor: '#20744a',
    extraPaths: [path.join(HOME, '.opencode/bin/opencode'), path.join(HOME, '.local/bin/opencode')],
  },
];

let cachedProviders: AgentProviderInfo[] | null = null;
let cachedAt = 0;
const CACHE_TTL_MS = 60_000;

function buildSearchDirs(): string[] {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extras = [
    path.join(HOME, '.local/bin'),
    path.join(HOME, '.opencode/bin'),
    '/usr/local/bin',
    '/opt/homebrew/bin',
  ];
  return Array.from(new Set([...pathDirs, ...extras]));
}

function findExecutable(command: string, extraPaths: string[]): string | null {
  for (const dir of buildSearchDirs()) {
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // keep searching
    }
  }
  for (const candidate of extraPaths) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

async function readVersion(binaryPath: string): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ['--version'], {
      timeout: 2500,
      maxBuffer: 64 * 1024,
    });
    const line = (stdout || stderr || '').trim().split('\n')[0]?.trim();
    return line || null;
  } catch {
    return null;
  }
}

function dedupeModels(models: AgentModelOption[], defaultId: string | null): AgentModelOption[] {
  const seen = new Set<string>();
  const out: AgentModelOption[] = [];
  for (const m of models) {
    const id = m.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      ...m,
      id,
      isDefault: defaultId ? id === defaultId : Boolean(m.isDefault),
    });
  }
  if (out.length > 0 && !out.some((m) => m.isDefault)) {
    out[0] = { ...out[0], isDefault: true };
  }
  return out;
}

function safeReadJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function discoverAgyModels(
  binaryPath: string | null
): Promise<{ models: AgentModelOption[]; defaultModel: string | null }> {
  const fallback: AgentModelOption[] = [
    { id: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', isDefault: true },
    { id: 'gemini-3.8-flash-medium', label: 'Gemini 3.8 Flash (Medium)' },
  ];

  if (!binaryPath) return { models: fallback, defaultModel: fallback[0].id };

  try {
    const { stdout } = await execFileAsync(binaryPath, ['models'], {
      timeout: 3500,
      maxBuffer: 256 * 1024,
    });
    const parsed: AgentModelOption[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(/\t+/);
      const id = parts[0]?.trim();
      if (!id || id.startsWith('Usage') || id.startsWith('Available')) continue;
      const label = parts[1]?.trim() || id;
      parsed.push({ id, label });
    }
    if (parsed.length > 0) {
      const settings = safeReadJsonFile(path.join(HOME, '.gemini/antigravity-cli/settings.json'));
      const cfgModel = typeof settings?.model === 'string' ? settings.model.trim() : null;
      const defaultId = cfgModel && parsed.some((m) => m.id === cfgModel) ? cfgModel : parsed[0].id;
      return { models: dedupeModels(parsed, defaultId), defaultModel: defaultId };
    }
  } catch {
    // fallback below
  }

  return { models: fallback, defaultModel: fallback[0].id };
}

async function discoverOpenCodeModels(
  binaryPath: string | null
): Promise<{ models: AgentModelOption[]; defaultModel: string | null }> {
  const fallback: AgentModelOption[] = [
    { id: 'default', label: 'OpenCode Default', description: 'CLI default config', isDefault: true },
  ];

  if (!binaryPath) return { models: fallback, defaultModel: 'default' };

  try {
    const { stdout } = await execFileAsync(binaryPath, ['models'], {
      timeout: 3500,
      maxBuffer: 512 * 1024,
    });
    const parsed: AgentModelOption[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
      const id = rawLine.trim();
      if (!id || id.includes(' ') || !id.includes('/')) continue;
      const [prefix, ...rest] = id.split('/');
      const shortName = rest.join('/');
      parsed.push({
        id,
        label: shortName || id,
        description: prefix,
      });
    }
    if (parsed.length > 0) {
      const list = dedupeModels(parsed, parsed[0].id);
      return { models: list, defaultModel: list[0]?.id ?? null };
    }
  } catch {
    // fallback
  }

  return { models: fallback, defaultModel: 'default' };
}

function discoverClaudeModels(): { models: AgentModelOption[]; defaultModel: string | null } {
  const settings = safeReadJsonFile(path.join(HOME, '.claude/settings.json'));
  const configuredModel = typeof settings?.model === 'string' ? settings.model.trim() : '';

  const envObj =
    settings?.env && typeof settings.env === 'object'
      ? (settings.env as Record<string, unknown>)
      : {};

  const models: AgentModelOption[] = [];

  if (configuredModel && !['opus', 'sonnet', 'haiku', 'default'].includes(configuredModel)) {
    models.push({
      id: configuredModel,
      label: configuredModel,
      description: 'Default in ~/.claude/settings.json',
      isDefault: true,
    });
  }

  for (const [k, v] of Object.entries(envObj)) {
    if (k.startsWith('ANTHROPIC_DEFAULT_') && k.endsWith('_MODEL') && typeof v === 'string' && v.trim()) {
      models.push({
        id: v.trim(),
        label: v.trim(),
        description: k.replace(/^ANTHROPIC_DEFAULT_/, '').replace(/_MODEL$/, ''),
      });
    }
  }

  models.push(
    { id: 'opus', label: 'Claude Opus', description: 'Deepest reasoning (CLI alias)' },
    { id: 'sonnet', label: 'Claude Sonnet', description: 'Balanced speed & quality' },
    { id: 'haiku', label: 'Claude Haiku', description: 'Fast & lightweight' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', description: 'Anthropic' },
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', description: 'Anthropic' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5', description: 'Anthropic' }
  );

  const defaultId = configuredModel || 'sonnet';
  const list = dedupeModels(models, defaultId);
  return { models: list, defaultModel: list.find((m) => m.isDefault)?.id ?? defaultId };
}

function discoverCodexModels(): { models: AgentModelOption[]; defaultModel: string | null } {
  let configuredModel = '';
  try {
    const cfgPath = path.join(HOME, '.codex/config.toml');
    if (fs.existsSync(cfgPath)) {
      const raw = fs.readFileSync(cfgPath, 'utf8');
      const match = raw.match(/^\s*model\s*=\s*"([^"]+)"/m);
      if (match?.[1]) configuredModel = match[1].trim();
    }
  } catch {
    // ignore
  }

  const models: AgentModelOption[] = [];
  if (configuredModel) {
    models.push({
      id: configuredModel,
      label: configuredModel,
      description: 'Default in ~/.codex/config.toml',
      isDefault: true,
    });
  }

  models.push(
    { id: 'gpt-5.4', label: 'GPT-5.4', description: 'OpenAI flagship' },
    { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', description: 'Code & agentic workflows' },
    { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex', description: 'Fast & reliable' },
    { id: 'o3', label: 'o3', description: 'Reasoning' },
    { id: 'o4-mini', label: 'o4-mini', description: 'Fast' }
  );

  const defaultId = configuredModel || 'gpt-5.4';
  const list = dedupeModels(models, defaultId);
  return { models: list, defaultModel: list.find((m) => m.isDefault)?.id ?? defaultId };
}

function discoverGeminiModels(): { models: AgentModelOption[]; defaultModel: string | null } {
  const settings = safeReadJsonFile(path.join(HOME, '.gemini/settings.json'));
  let configuredModel = '';
  if (typeof settings?.model === 'string') {
    configuredModel = settings.model.trim();
  } else if (settings?.model && typeof settings.model === 'object') {
    const name = (settings.model as Record<string, unknown>).name;
    if (typeof name === 'string') configuredModel = name.trim();
  }

  const models: AgentModelOption[] = [];
  if (configuredModel && configuredModel !== 'auto') {
    models.push({
      id: configuredModel,
      label: configuredModel,
      description: 'Default in ~/.gemini/settings.json',
      isDefault: true,
    });
  }

  models.push(
    { id: 'auto', label: 'Gemini Auto', description: 'CLI auto-selects best model' },
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Complex analysis & reasoning' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', description: 'High speed' },
    { id: 'gemini-3-pro-preview', label: 'Gemini 3 Pro Preview', description: 'Preview' },
    { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview', description: 'Fast preview' }
  );

  const defaultId = configuredModel || 'auto';
  const list = dedupeModels(models, defaultId);
  return { models: list, defaultModel: list.find((m) => m.isDefault)?.id ?? defaultId };
}

async function discoverModelsForProvider(
  id: ConcreteAgentProviderId,
  binaryPath: string | null
): Promise<{ models: AgentModelOption[]; defaultModel: string | null }> {
  switch (id) {
    case 'agy':
      return discoverAgyModels(binaryPath);
    case 'opencode':
      return discoverOpenCodeModels(binaryPath);
    case 'claude':
      return discoverClaudeModels();
    case 'codex':
      return discoverCodexModels();
    case 'gemini':
      return discoverGeminiModels();
  }
}

export async function discoverAgentProviders(forceRefresh = false): Promise<AgentProviderInfo[]> {
  if (!forceRefresh && cachedProviders && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedProviders;
  }

  const results = await Promise.all(
    PROVIDER_SPECS.map(async (spec): Promise<AgentProviderInfo> => {
      const binaryPath = findExecutable(spec.command, spec.extraPaths);
      const [version, modelCatalog] = await Promise.all([
        binaryPath ? readVersion(binaryPath) : Promise.resolve(null),
        discoverModelsForProvider(spec.id, binaryPath),
      ]);
      return {
        id: spec.id,
        name: spec.name,
        command: spec.command,
        binaryPath,
        installed: Boolean(binaryPath),
        version,
        description: spec.description,
        accentColor: spec.accentColor,
        defaultModel: modelCatalog.defaultModel,
        models: modelCatalog.models,
      };
    })
  );

  cachedProviders = results;
  cachedAt = Date.now();
  return results;
}

export async function resolveConcreteProvider(
  requested: AgentProviderId
): Promise<AgentProviderInfo | null> {
  const providers = await discoverAgentProviders();
  if (requested === 'auto') {
    return providers.find((p) => p.installed) ?? null;
  }
  return providers.find((p) => p.id === requested && p.installed) ?? null;
}
