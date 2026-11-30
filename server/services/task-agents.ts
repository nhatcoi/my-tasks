import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createAgentSession, runAgentPrompt } from '../agent/agent-manager.js';
import { getDb, safeJsonParse } from '../db.js';
import { createCapture } from './captures.js';
import {
  ensureFreshNotionMcpToken,
  getEnabledMcpServersForRuntime,
  getMcpRegistrySnapshot,
  getNotionMcpEntrypoint,
  getTelegramMcpDir,
  getTelegramMcpStatus,
} from './mcp-registry.js';
import { parseNotionIds } from './notion-sync.js';
import { getAgentPreferences, getInternalSettings } from './settings.js';
import type {
  AgentProviderId,
  Capture,
  TaskAgent,
  TaskAgentEventSource,
  TaskAgentIntegrationsStatus,
  TaskAgentMcpConfig,
  TaskAgentRun,
  TaskAgentRunStatus,
  TaskAgentSourceConfig,
  TaskAgentTemplateId,
  TaskAgentTriggerMode,
  WorkerPreflightQuestion,
  WorkerPreflightResult,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_TELEGRAM_USER_MCP_PATH =
  '/data/Documents/personal/my-tools/telegram-tools/telegram-user-mcp';

interface TaskAgentRow {
  id: string;
  slug: string | null;
  name: string;
  template: TaskAgentTemplateId;
  description: string;
  enabled: number;
  trigger_mode: TaskAgentTriggerMode;
  schedule_interval_min: number;
  schedule_cron: string | null;
  event_source: TaskAgentEventSource | null;
  provider: AgentProviderId;
  model: string | null;
  mcp_servers_json: string;
  config_json: string;
  steps_json: string;
  last_run_at: string | null;
  last_run_status: TaskAgentRunStatus;
  last_run_summary: string | null;
  last_session_id: string | null;
  next_run_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TaskAgentRunRow {
  id: number;
  agent_id: string;
  trigger_type: 'manual' | 'schedule' | 'event';
  status: 'running' | 'success' | 'error';
  session_id: string | null;
  summary: string | null;
  event_excerpt: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

let runtimePort = 3010;
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
const runningAgentIds = new Set<string>();

// Live Telethon incoming message event listener state
let tgListenerProc: ChildProcess | null = null;
let tgListenerActive = false;
let tgListenerError: string | null = null;
let tgAccountLabel: string | null = null;

function findBinary(cmd: string, extras: string[] = []): string | null {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [
    ...pathDirs.map((d) => path.join(d, cmd)),
    ...extras,
  ];
  for (const full of candidates) {
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      // keep looking
    }
  }
  return null;
}

function getUvPath(): string | null {
  return findBinary('uv', [
    path.join(os.homedir(), '.local/bin/uv'),
    '/usr/local/bin/uv',
    '/opt/homebrew/bin/uv',
  ]);
}

function getNpxPath(): string | null {
  return findBinary('npx', ['/usr/local/bin/npx', '/usr/bin/npx']);
}

function readDotEnvKeys(envFilePath: string): Set<string> {
  const keys = new Set<string>();
  try {
    if (!fs.existsSync(envFilePath)) return keys;
    const raw = fs.readFileSync(envFilePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (k && v && !v.startsWith('YOUR_')) {
        keys.add(k);
      }
    }
  } catch {
    // ignore unreadable env
  }
  return keys;
}

export function buildTelegramTemplateSpec(toolPath = getTelegramMcpDir()): {
  name: string;
  description: string;
  triggerMode: TaskAgentTriggerMode;
  scheduleIntervalMin: number;
  eventSource: TaskAgentEventSource;
  mcpServers: TaskAgentMcpConfig[];
  config: TaskAgentSourceConfig;
  steps: string[];
} {
  const uvBin = getUvPath() || 'uv';
  return {
    name: 'Telegram Work Agent',
    description:
      'Monitors incoming Telegram messages via TelegramMCP from selected @assigners, identifies actionable tasks, and creates structured tasks with deadlines and source links.',
    triggerMode: 'event',
    scheduleIntervalMin: 5,
    eventSource: 'telegram_message',
    mcpServers: [
      {
        id: 'TelegramMCP',
        label: 'TelegramMCP',
        enabled: true,
        transport: 'stdio',
        command: uvBin,
        args: ['--directory', toolPath, 'run', 'main.py'],
      },
    ],
    config: {
      telegramToolPath: toolPath,
      assigners: [],
      chats: [],
      outputMode: 'task',
      sourceTag: 'telegram',
    },
    steps: [
      'Inspect incoming Telegram messages from {{assigners}} via TelegramMCP.',
      'Check open tasks in my-tasks to avoid duplicates and create/update tasks with deadline, priority, and source link.',
    ],
  };
}

export function buildNotionTemplateSpec(): {
  name: string;
  description: string;
  triggerMode: TaskAgentTriggerMode;
  scheduleIntervalMin: number;
  eventSource: TaskAgentEventSource;
  mcpServers: TaskAgentMcpConfig[];
  config: TaskAgentSourceConfig;
  steps: string[];
} {
  const settings = getInternalSettings();
  const existingDbUrls = settings.notionDatabaseIds
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    name: 'Notion Work Agent',
    description:
      'Connects NotionMCP to specific Notion pages/databases, detects when target users are tagged or assigned, reads full page data, and syncs tasks with source provenance.',
    triggerMode: 'schedule',
    scheduleIntervalMin: 15,
    eventSource: 'notion_mention',
    mcpServers: [
      {
        id: 'NotionMCP',
        label: 'NotionMCP',
        enabled: true,
        transport: 'http',
        url: 'https://mcp.notion.com/mcp',
      },
    ],
    config: {
      notionPageUrls: existingDbUrls,
      notionWatchUsers: [],
      outputMode: 'task',
      sourceTag: 'notion',
    },
    steps: [
      'Read target Notion pages/databases ({{notionPageUrls}}) via NotionMCP and detect items where {{notionWatchUsers}} is tagged or assigned.',
      'Cross-check open tasks in my-tasks, merge updates or create new tasks marked with Notion source and page URL.',
    ],
  };
}

function mapAgentRow(row: TaskAgentRow): TaskAgent {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    template: row.template,
    description: row.description,
    enabled: Boolean(row.enabled),
    triggerMode: row.trigger_mode,
    scheduleIntervalMin: row.schedule_interval_min,
    scheduleCron: row.schedule_cron,
    eventSource: row.event_source,
    provider: row.provider,
    model: row.model,
    mcpServers: safeJsonParse<TaskAgentMcpConfig[]>(row.mcp_servers_json, []),
    config: safeJsonParse<TaskAgentSourceConfig>(row.config_json, {}),
    steps: safeJsonParse<string[]>(row.steps_json, []),
    lastRunAt: row.last_run_at,
    lastRunStatus: row.last_run_status,
    lastRunSummary: row.last_run_summary,
    lastSessionId: row.last_session_id,
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRunRow(row: TaskAgentRunRow): TaskAgentRun {
  return {
    id: row.id,
    agentId: row.agent_id,
    triggerType: row.trigger_type,
    status: row.status,
    sessionId: row.session_id,
    summary: row.summary,
    eventExcerpt: row.event_excerpt,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function computeNextRunAt(
  enabled: boolean,
  triggerMode: TaskAgentTriggerMode,
  intervalMin: number
): string | null {
  if (!enabled || triggerMode !== 'schedule') return null;
  const mins = Math.max(1, Math.min(1440, Math.round(intervalMin || 15)));
  return new Date(Date.now() + mins * 60_000).toISOString();
}

export function ensureDefaultTaskAgents(): void {
  // Workers are created explicitly by the user via AI Task Agent prompts once required MCPs are connected.
}

export function listTaskAgents(): TaskAgent[] {
  ensureDefaultTaskAgents();
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM task_agents ORDER BY created_at ASC')
    .all() as unknown as TaskAgentRow[];
  return rows.map(mapAgentRow);
}

export function getTaskAgent(id: string): TaskAgent | null {
  ensureDefaultTaskAgents();
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM task_agents WHERE id = ?')
    .get(id) as unknown as TaskAgentRow | undefined;
  return row ? mapAgentRow(row) : null;
}

export function createTaskAgent(input: {
  name: string;
  template?: TaskAgentTemplateId;
  description?: string;
  enabled?: boolean;
  triggerMode?: TaskAgentTriggerMode;
  scheduleIntervalMin?: number;
  scheduleCron?: string | null;
  eventSource?: TaskAgentEventSource | null;
  provider?: AgentProviderId;
  model?: string | null;
  mcpServers?: TaskAgentMcpConfig[];
  config?: TaskAgentSourceConfig;
  steps?: string[];
}): TaskAgent {
  ensureDefaultTaskAgents();
  const db = getDb();
  const now = new Date().toISOString();
  const id = `ta_${crypto.randomBytes(5).toString('hex')}`;
  const template: TaskAgentTemplateId = input.template ?? 'custom';

  const baseSpec =
    template === 'telegram'
      ? buildTelegramTemplateSpec(input.config?.telegramToolPath || DEFAULT_TELEGRAM_USER_MCP_PATH)
      : template === 'notion'
      ? buildNotionTemplateSpec()
      : null;

  const enabled = Boolean(input.enabled);
  const triggerMode: TaskAgentTriggerMode = input.triggerMode ?? baseSpec?.triggerMode ?? 'schedule';
  const scheduleIntervalMin = Math.max(
    1,
    Math.min(1440, Math.round(input.scheduleIntervalMin ?? baseSpec?.scheduleIntervalMin ?? 15))
  );
  const eventSource: TaskAgentEventSource | null =
    input.eventSource !== undefined
      ? input.eventSource
      : baseSpec?.eventSource ?? (triggerMode === 'event' ? 'inbox_capture' : null);

  const prefs = getAgentPreferences();
  const provider: AgentProviderId = input.provider ?? prefs.provider ?? 'claude';
  const model =
    input.model !== undefined
      ? input.model
      : provider !== 'auto'
      ? prefs.providerPreferences[provider]?.model ?? null
      : null;

  const mcpServers = input.mcpServers ?? baseSpec?.mcpServers ?? [];
  const config: TaskAgentSourceConfig = {
    ...(baseSpec?.config ?? { outputMode: 'task' }),
    ...(input.config ?? {}),
  };
  const steps = (input.steps ?? baseSpec?.steps ?? [
    'Read new updates or pending Inbox notes.',
    'Check existing open tasks with my-tasks list_tasks(status="open") to avoid duplicates.',
    'Create structured tasks with clear title, priority, deadline, and source tag.',
  ])
    .map((s) => s.trim())
    .filter(Boolean);

  const nextRunAt = computeNextRunAt(enabled, triggerMode, scheduleIntervalMin);

  db.prepare(`
    INSERT INTO task_agents (
      id, slug, name, template, description, enabled,
      trigger_mode, schedule_interval_min, schedule_cron, event_source,
      provider, model, mcp_servers_json, config_json, steps_json,
      last_run_status, next_run_at, created_at, updated_at
    ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)
  `).run(
    id,
    input.name.trim() || baseSpec?.name || 'Custom AI Task Agent',
    template,
    (input.description ?? baseSpec?.description ?? '').trim(),
    enabled ? 1 : 0,
    triggerMode,
    scheduleIntervalMin,
    input.scheduleCron ?? null,
    eventSource,
    provider,
    model,
    JSON.stringify(mcpServers),
    JSON.stringify(config),
    JSON.stringify(steps),
    nextRunAt,
    now,
    now
  );

  syncTelegramEventListener();
  return getTaskAgent(id)!;
}

export function updateTaskAgent(
  id: string,
  patch: Partial<{
    name: string;
    description: string;
    enabled: boolean;
    triggerMode: TaskAgentTriggerMode;
    scheduleIntervalMin: number;
    scheduleCron: string | null;
    eventSource: TaskAgentEventSource | null;
    provider: AgentProviderId;
    model: string | null;
    mcpServers: TaskAgentMcpConfig[];
    config: TaskAgentSourceConfig;
    steps: string[];
  }>
): TaskAgent | null {
  const cur = getTaskAgent(id);
  if (!cur) return null;

  const enabled = patch.enabled !== undefined ? patch.enabled : cur.enabled;
  const triggerMode = patch.triggerMode ?? cur.triggerMode;
  const scheduleIntervalMin = Math.max(
    1,
    Math.min(1440, Math.round(patch.scheduleIntervalMin ?? cur.scheduleIntervalMin))
  );
  const eventSource =
    patch.eventSource !== undefined ? patch.eventSource : cur.eventSource;

  const nextConfig: TaskAgentSourceConfig = patch.config
    ? { ...cur.config, ...patch.config }
    : cur.config;

  // Keep telegram-user MCP server args aligned if user edited telegramToolPath
  let nextMcp = patch.mcpServers ?? cur.mcpServers;
  if (cur.template === 'telegram' && nextConfig.telegramToolPath) {
    nextMcp = nextMcp.map((srv) =>
      srv.id === 'telegram-user'
        ? {
            ...srv,
            args: ['--directory', nextConfig.telegramToolPath!, 'run', 'main.py'],
          }
        : srv
    );
  }

  const nextSteps = patch.steps
    ? patch.steps.map((s) => s.trim()).filter(Boolean)
    : cur.steps;

  const nextRunAt = computeNextRunAt(enabled, triggerMode, scheduleIntervalMin);
  const now = new Date().toISOString();

  const db = getDb();
  db.prepare(`
    UPDATE task_agents
    SET name = ?, description = ?, enabled = ?,
        trigger_mode = ?, schedule_interval_min = ?, schedule_cron = ?, event_source = ?,
        provider = ?, model = ?, mcp_servers_json = ?, config_json = ?, steps_json = ?,
        next_run_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    patch.name !== undefined ? patch.name.trim() || cur.name : cur.name,
    patch.description !== undefined ? patch.description.trim() : cur.description,
    enabled ? 1 : 0,
    triggerMode,
    scheduleIntervalMin,
    patch.scheduleCron !== undefined ? patch.scheduleCron : cur.scheduleCron,
    eventSource,
    patch.provider ?? cur.provider,
    patch.model !== undefined ? patch.model : cur.model,
    JSON.stringify(nextMcp),
    JSON.stringify(nextConfig),
    JSON.stringify(nextSteps),
    nextRunAt,
    now,
    id
  );

  syncTelegramEventListener();
  return getTaskAgent(id)!;
}

export function deleteTaskAgent(id: string): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM task_agents WHERE id = ?').run(id);
  syncTelegramEventListener();
  return Number(res.changes) > 0;
}

export function listTaskAgentRuns(agentId?: string, limit = 25): TaskAgentRun[] {
  const db = getDb();
  const rows = agentId
    ? (db
        .prepare('SELECT * FROM task_agent_runs WHERE agent_id = ? ORDER BY id DESC LIMIT ?')
        .all(agentId, limit) as unknown as TaskAgentRunRow[])
    : (db
        .prepare('SELECT * FROM task_agent_runs ORDER BY id DESC LIMIT ?')
        .all(limit) as unknown as TaskAgentRunRow[]);
  return rows.map(mapRunRow);
}

export function getTaskAgentIntegrationsStatus(
  customTelegramPath?: string
): TaskAgentIntegrationsStatus {
  const toolPath = customTelegramPath?.trim() || DEFAULT_TELEGRAM_USER_MCP_PATH;
  const installed = fs.existsSync(path.join(toolPath, 'main.py'));
  const venvPy = path.join(toolPath, '.venv', 'bin', 'python');
  const venvReady = fs.existsSync(venvPy);
  const envKeys = readDotEnvKeys(path.join(toolPath, '.env'));
  const hasCredentials = envKeys.has('TELEGRAM_API_ID') && envKeys.has('TELEGRAM_API_HASH');
  const loggedIn = hasCredentials && envKeys.has('TELEGRAM_SESSION_STRING');

  const settings = getInternalSettings();
  const notionConfigured = Boolean(settings.notionToken.trim());
  const dbCount = parseNotionIds(settings.notionDatabaseIds).length;

  return {
    telegramUserMcp: {
      toolPath,
      installed,
      venvReady,
      uvPath: getUvPath(),
      hasCredentials,
      loggedIn,
      listenerActive: tgListenerActive,
      listenerError: tgListenerError,
      accountLabel: tgAccountLabel,
      loginCommand: `cd "${toolPath}" && .venv/bin/python session_string_generator.py --qr`,
    },
    notionMcp: {
      configured: notionConfigured,
      npxAvailable: Boolean(getNpxPath()),
      databaseCount: dbCount,
      commandPreview: 'npx -y @notionhq/notion-mcp-server',
    },
  };
}

export async function testTelegramUserMcpLogin(
  customToolPath?: string
): Promise<{ ok: boolean; accountLabel?: string; message: string }> {
  const toolPath = customToolPath?.trim() || DEFAULT_TELEGRAM_USER_MCP_PATH;
  const venvPy = path.join(toolPath, '.venv', 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    return {
      ok: false,
      message: `Python venv not found at ${venvPy}.`,
    };
  }

  const pyCode = [
    'import asyncio, json, os',
    'from dotenv import load_dotenv',
    'from telethon import TelegramClient',
    'from telethon.sessions import StringSession',
    'load_dotenv()',
    'api_id = os.getenv("TELEGRAM_API_ID", "").strip()',
    'api_hash = os.getenv("TELEGRAM_API_HASH", "").strip()',
    'sess = os.getenv("TELEGRAM_SESSION_STRING", "").strip()',
    'if not (api_id and api_hash and sess):',
    '    print(json.dumps({"ok": False, "error": "Missing TELEGRAM_API_ID / HASH / SESSION_STRING in .env"}))',
    '    raise SystemExit(0)',
    'async def run():',
    '    client = TelegramClient(StringSession(sess), int(api_id), api_hash)',
    '    await client.connect()',
    '    me = await client.get_me()',
    '    await client.disconnect()',
    '    if not me:',
    '        print(json.dumps({"ok": False, "error": "Session is expired or not authorized. Re-run login."}))',
    '        return',
    '    name = " ".join(p for p in [me.first_name, me.last_name] if p).strip()',
    '    label = f"@{me.username} ({name})" if me.username else (name or str(me.id))',
    '    print(json.dumps({"ok": True, "label": label}))',
    'asyncio.run(run())',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync(venvPy, ['-c', pyCode], {
      cwd: toolPath,
      timeout: 15_000,
      maxBuffer: 64 * 1024,
    });
    const lastLine = stdout.trim().split(/\r?\n/).pop() || '{}';
    const parsed = JSON.parse(lastLine) as { ok?: boolean; label?: string; error?: string };
    if (parsed.ok) {
      tgAccountLabel = parsed.label || 'Telegram User';
      return {
        ok: true,
        accountLabel: tgAccountLabel,
        message: `Connected to Telegram User MCP as ${tgAccountLabel}.`,
      };
    }
    return {
      ok: false,
      message: parsed.error || 'Telegram User session not authorized.',
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Failed to test Telegram User MCP.',
    };
  }
}

function hydrateMcpServersForRuntime(agent: TaskAgent): TaskAgentMcpConfig[] {
  const wantedIds = agent.mcpServers
    .filter((s) => s.enabled)
    .map((s) => (s.id === 'telegram-user' ? 'TelegramMCP' : s.id === 'notion' ? 'NotionMCP' : s.id));
  const registryServers = getEnabledMcpServersForRuntime(wantedIds.length ? wantedIds : undefined);
  if (registryServers.length > 0) {
    return registryServers;
  }
  return getEnabledMcpServersForRuntime();
}

export function compileTaskAgentPrompt(
  agent: TaskAgent,
  opts?: {
    triggerType?: 'manual' | 'schedule' | 'event';
    eventPayload?: Record<string, unknown>;
  }
): string {
  const assignersText =
    agent.config.assigners && agent.config.assigners.length > 0
      ? agent.config.assigners.join(', ')
      : '(any assigner)';
  const chatsText =
    agent.config.chats && agent.config.chats.length > 0
      ? agent.config.chats.join(', ')
      : '(any chat)';
  const notionPagesText =
    agent.config.notionPageUrls && agent.config.notionPageUrls.length > 0
      ? agent.config.notionPageUrls.join(', ')
      : '(configured Notion databases/pages)';
  const notionUsersText =
    agent.config.notionWatchUsers && agent.config.notionWatchUsers.length > 0
      ? agent.config.notionWatchUsers.join(', ')
      : '(me / current user)';
  const outputModeText =
    agent.config.outputMode === 'proposal'
      ? 'proposal (call my-tasks create_proposal)'
      : 'direct task (call my-tasks create_task)';

  const interpolate = (line: string) =>
    line
      .replaceAll('{{assigners}}', assignersText)
      .replaceAll('{{chats}}', chatsText)
      .replaceAll('{{notionPageUrls}}', notionPagesText)
      .replaceAll('{{notionWatchUsers}}', notionUsersText)
      .replaceAll('{{outputMode}}', outputModeText)
      .replaceAll('{{sourceTag}}', agent.config.sourceTag || agent.template);

  const lines: string[] = [
    `[AI Task Agent: ${agent.name}]`,
    `Trigger: ${opts?.triggerType || 'manual'}${agent.eventSource ? ` (${agent.eventSource})` : ''}`,
    `Output mode: ${outputModeText}`,
  ];

  if (agent.template === 'telegram') {
    lines.push(`Target assigners: ${assignersText}`);
    if (agent.config.chats?.length) {
      lines.push(`Target chats: ${chatsText}`);
    }
  } else if (agent.template === 'notion') {
    lines.push(`Target Notion pages/databases: ${notionPagesText}`);
    lines.push(`Watch tagged/assigned users: ${notionUsersText}`);
  }

  if (opts?.eventPayload && Object.keys(opts.eventPayload).length > 0) {
    lines.push('');
    lines.push('Incoming Event Payload:');
    lines.push(JSON.stringify(opts.eventPayload, null, 2));
  }

  lines.push('');
  lines.push('Follow these instructions step by step:');
  agent.steps.forEach((step, idx) => {
    lines.push(`${idx + 1}. ${interpolate(step)}`);
  });

  lines.push('');
  lines.push(
    'Important: Always mark the task source clearly (sourceSummary + sourceLinks) and avoid duplicating existing open tasks.'
  );

  return lines.join('\n');
}

export async function runTaskAgent(
  id: string,
  opts?: {
    port?: number;
    triggerType?: 'manual' | 'schedule' | 'event';
    eventPayload?: Record<string, unknown>;
  }
): Promise<{ agent: TaskAgent; run: TaskAgentRun; sessionId: string }> {
  const agent = getTaskAgent(id);
  if (!agent) {
    throw new Error('Task Agent not found.');
  }
  if (runningAgentIds.has(id)) {
    throw new Error(`Task Agent "${agent.name}" is already running.`);
  }

  const port = opts?.port ?? runtimePort;
  const triggerType = opts?.triggerType ?? 'manual';
  const now = new Date().toISOString();
  const prompt = compileTaskAgentPrompt(agent, {
    triggerType,
    eventPayload: opts?.eventPayload,
  });
  await ensureFreshNotionMcpToken().catch(() => {});
  const runtimeMcpServers = hydrateMcpServersForRuntime(agent);

  const session = createAgentSession({
    title: `[Agent] ${agent.name}`,
    provider: agent.provider,
    model: agent.model,
  });

  const db = getDb();
  const eventExcerpt = opts?.eventPayload
    ? JSON.stringify(opts.eventPayload).slice(0, 260)
    : null;
  const runInsert = db
    .prepare(
      `INSERT INTO task_agent_runs (agent_id, trigger_type, status, session_id, event_excerpt, started_at)
       VALUES (?, ?, 'running', ?, ?, ?)`
    )
    .run(id, triggerType, session.id, eventExcerpt, now);
  const runId = Number(runInsert.lastInsertRowid);

  const nextRunAt = computeNextRunAt(agent.enabled, agent.triggerMode, agent.scheduleIntervalMin);
  db.prepare(
    `UPDATE task_agents
     SET last_run_at = ?, last_run_status = 'running', last_session_id = ?, next_run_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(now, session.id, nextRunAt, now, id);

  runningAgentIds.add(id);

  try {
    await runAgentPrompt(session.id, prompt, {
      port,
      providerOverride: agent.provider,
      modelOverride: agent.model,
      accessMode: 'full_access',
      attachTasksContext: true,
      extraMcpServers: runtimeMcpServers,
      onFinished: (res) => {
        runningAgentIds.delete(id);
        const finishedAt = new Date().toISOString();
        const finalStatus = res.ok ? 'success' : 'error';
        const summary =
          res.summary || (res.ok ? 'Completed.' : res.error || 'Run failed.');

        db.prepare(
          `UPDATE task_agent_runs
           SET status = ?, summary = ?, error = ?, finished_at = ?
           WHERE id = ?`
        ).run(finalStatus, summary, res.error ?? null, finishedAt, runId);

        db.prepare(
          `UPDATE task_agents
           SET last_run_status = ?, last_run_summary = ?, updated_at = ?
           WHERE id = ?`
        ).run(finalStatus, summary.slice(0, 360), finishedAt, id);
      },
    });
  } catch (err) {
    runningAgentIds.delete(id);
    const finishedAt = new Date().toISOString();
    const msg = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE task_agent_runs SET status = 'error', error = ?, finished_at = ? WHERE id = ?`
    ).run(msg, finishedAt, runId);
    db.prepare(
      `UPDATE task_agents SET last_run_status = 'error', last_run_summary = ?, updated_at = ? WHERE id = ?`
    ).run(msg.slice(0, 360), finishedAt, id);
    throw err;
  }

  const runRow = db
    .prepare('SELECT * FROM task_agent_runs WHERE id = ?')
    .get(runId) as unknown as TaskAgentRunRow;

  return {
    agent: getTaskAgent(id)!,
    run: mapRunRow(runRow),
    sessionId: session.id,
  };
}

// ============================================================================
// Prompt-First Worker Auto-Planner (Natural Language -> Live MCP Worker)
// ============================================================================

export function planWorkerFromPrompt(
  rawPrompt: string,
  opts?: {
    enabledMcpIds?: string[];
    provider?: AgentProviderId;
    model?: string | null;
  }
): {
  name: string;
  template: TaskAgentTemplateId;
  description: string;
  triggerMode: TaskAgentTriggerMode;
  scheduleIntervalMin: number;
  eventSource: TaskAgentEventSource | null;
  mcpServers: TaskAgentMcpConfig[];
  config: TaskAgentSourceConfig;
  steps: string[];
} {
  const prompt = rawPrompt.trim();
  const lower = prompt.toLowerCase();

  // Extract @handles and Notion URLs directly from user prompt
  const handles = Array.from(
    new Set(
      (prompt.match(/(?:^|[\s,(])(@[a-zA-Z0-9_.-]{2,40})/g) ?? [])
        .map((m) => m.trim().replace(/^[,(\s]+/, ''))
        .filter((h) => !/@(gmail|yahoo|outlook|hotmail)\./i.test(h))
    )
  );
  const notionUrls = Array.from(
    new Set(prompt.match(/https?:\/\/(?:www\.)?notion\.(?:so|site)\/[^\s),]+/gi) ?? [])
  );

  const explicitMcps = opts?.enabledMcpIds ? new Set(opts.enabledMcpIds) : null;
  const mentionsTelegram =
    /\b(telegram|telegrammcp|telegram_user|telegram-user|tele|tg)\b|tin nhắn|nhắn tin/i.test(prompt);
  const mentionsNotion =
    /\b(notion|notionmcp)\b|notion\.(so|site)/i.test(prompt) || notionUrls.length > 0;

  const useTelegram =
    mentionsTelegram ||
    Boolean(explicitMcps?.has('TelegramMCP') && !mentionsNotion) ||
    (!mentionsNotion && handles.length > 0);
  const useNotion = mentionsNotion || Boolean(explicitMcps?.has('NotionMCP') && !mentionsTelegram);

  // Schedule vs Event detection
  let triggerMode: TaskAgentTriggerMode = 'manual';
  let scheduleIntervalMin = 15;
  let eventSource: TaskAgentEventSource | null = null;

  const minMatch =
    lower.match(/(?:every|mỗi)\s+(\d+)\s*(?:min(?:ute)?s?|m\b|phút|p\b)/i) ??
    lower.match(/(\d+)\s*(?:phút|minutes?)\s*(?:1 lần|một lần|once)/i);
  const hrMatch = lower.match(/(?:every|mỗi)\s+(\d+)\s*(?:hours?|hrs?|h\b|giờ|tiếng)/i);
  const isHourly = /\b(hourly|every hour)\b|mỗi giờ|hàng giờ/i.test(lower);
  const isDaily = /\b(daily|every day)\b|mỗi ngày|hàng ngày/i.test(lower);
  const hasExplicitInterval = Boolean(minMatch || hrMatch || isHourly || isDaily);
  const wantsSchedule = Boolean(
    hasExplicitInterval || /\b(schedule|cron)\b|đặt lịch|định kỳ|định kì/i.test(lower)
  );
  const wantsEvent = /\b(event|listen|listening|realtime|real-time|whenever|incoming|webhook|tagged|mention)\b|lắng nghe|khi có|mỗi khi|nhận thông báo|được tag|nhắn tới/i.test(
    lower
  );

  if (hasExplicitInterval || (wantsSchedule && !wantsEvent)) {
    triggerMode = 'schedule';
    if (minMatch) scheduleIntervalMin = Math.max(1, Math.min(1440, Number(minMatch[1]) || 15));
    else if (hrMatch) scheduleIntervalMin = Math.max(60, Math.min(1440, (Number(hrMatch[1]) || 1) * 60));
    else if (isDaily) scheduleIntervalMin = 1440;
    else if (isHourly) scheduleIntervalMin = 60;
    else scheduleIntervalMin = 15;
    if (useNotion) eventSource = 'notion_mention';
  } else if (wantsEvent) {
    triggerMode = 'event';
    if (/\bwebhook\b/i.test(lower)) eventSource = 'webhook';
    else if (useTelegram) eventSource = 'telegram_message';
    else if (useNotion) eventSource = 'notion_mention';
    else eventSource = 'inbox_capture';
  } else if (useTelegram) {
    // Telegram task watchers default to live event listener
    triggerMode = 'event';
    eventSource = 'telegram_message';
  } else if (useNotion) {
    triggerMode = 'schedule';
    scheduleIntervalMin = 15;
    eventSource = 'notion_mention';
  } else {
    triggerMode = 'manual';
  }

  const outputMode: 'task' | 'proposal' =
    /\b(proposal|queue|review first|approve)\b|hàng đợi|chờ duyệt|đề xuất/i.test(lower)
      ? 'proposal'
      : 'task';

  const mcpServers: TaskAgentMcpConfig[] = [];
  const regSnapshot = getMcpRegistrySnapshot();
  const registryById = new Map(Object.entries(regSnapshot.config.mcpServers));

  const requiredIds = new Set<string>();
  if (useTelegram || explicitMcps?.has('TelegramMCP')) requiredIds.add('TelegramMCP');
  if (useNotion || explicitMcps?.has('NotionMCP')) requiredIds.add('NotionMCP');
  for (const id of explicitMcps ?? []) {
    if (id !== 'my-tasks') requiredIds.add(id);
  }
  // Also attach any custom MCP explicitly named in the prompt
  for (const id of registryById.keys()) {
    if (id !== 'TelegramMCP' && id !== 'NotionMCP' && lower.includes(id.toLowerCase())) {
      requiredIds.add(id);
    }
  }

  for (const id of requiredIds) {
    const entry = registryById.get(id);
    if (entry) {
      mcpServers.push({
        id,
        label: id,
        enabled: true,
        transport: entry.url && !entry.command ? 'http' : 'stdio',
        command: entry.command,
        args: entry.args,
        url: entry.url,
        env: entry.env,
        headers: entry.headers,
      });
    } else if (id === 'TelegramMCP') {
      mcpServers.push({ ...buildTelegramTemplateSpec().mcpServers[0], enabled: true });
    } else if (id === 'NotionMCP') {
      mcpServers.push({ ...buildNotionTemplateSpec().mcpServers[0], enabled: true });
    }
  }

  const template: TaskAgentTemplateId =
    useTelegram && !useNotion ? 'telegram' : useNotion && !useTelegram ? 'notion' : 'custom';

  const config: TaskAgentSourceConfig = {
    outputMode,
    sourceTag: template,
    ...(useTelegram
      ? {
          telegramToolPath: getTelegramMcpDir(),
          assigners: handles,
          chats: [],
        }
      : {}),
    ...(useNotion
      ? {
          notionPageUrls: notionUrls,
          notionWatchUsers: handles,
        }
      : {}),
  };

  let name = '';
  if (useTelegram && useNotion) {
    name = 'Telegram + Notion Agent';
  } else if (useTelegram) {
    name = handles.length ? `Telegram · ${handles.slice(0, 2).join(', ')}` : 'Telegram Work Agent';
  } else if (useNotion) {
    name = handles.length ? `Notion · ${handles.slice(0, 2).join(', ')}` : 'Notion Work Agent';
  } else {
    const firstLine = prompt.split(/\r?\n/)[0]?.trim() || 'AI Work Agent';
    name = firstLine.length > 44 ? `${firstLine.slice(0, 44).trim()}…` : firstLine;
  }

  const steps = prompt
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  return {
    name,
    template,
    description: prompt.slice(0, 200),
    triggerMode,
    scheduleIntervalMin,
    eventSource,
    mcpServers,
    config,
    steps: steps.length ? steps : [prompt],
  };
}

/**
 * Pre-flight job analyzer:
 * 1. Verifies every MCP required by the prompt (TelegramMCP, NotionMCP, custom MCPs)
 *    is installed, enabled, and authenticated in Settings -> MCP.
 * 2. Detects missing target information (e.g. which @assigner or Notion URL to watch)
 *    so the UI can ask concise follow-up questions before starting the worker.
 */
export function analyzeWorkerPrompt(
  rawPrompt: string,
  opts?: {
    enabledMcpIds?: string[];
    provider?: AgentProviderId;
    model?: string | null;
  }
): WorkerPreflightResult {
  const prompt = rawPrompt.trim();
  const lower = prompt.toLowerCase();
  const plan = planWorkerFromPrompt(prompt, opts);
  const registry = getMcpRegistrySnapshot();

  const requiredMcps = plan.mcpServers.map((s) => s.id);
  const missingMcps: WorkerPreflightResult['missingMcps'] = [];

  for (const mcpId of requiredMcps) {
    if (mcpId === 'TelegramMCP') {
      const st = registry.managed.TelegramMCP;
      if (!st.installed) {
        missingMcps.push({
          id: 'TelegramMCP',
          reason: 'TelegramMCP is not installed. Install & log in via Settings → MCP.',
          managed: 'telegram',
        });
      } else if (!st.enabled) {
        missingMcps.push({
          id: 'TelegramMCP',
          reason: 'TelegramMCP is disabled. Enable it in Settings → MCP.',
          managed: 'telegram',
        });
      } else if (!st.connected) {
        missingMcps.push({
          id: 'TelegramMCP',
          reason: 'TelegramMCP is not logged in. Complete Telegram login in Settings → MCP.',
          managed: 'telegram',
        });
      }
    } else if (mcpId === 'NotionMCP') {
      const st = registry.managed.NotionMCP;
      if (!st.installed) {
        missingMcps.push({
          id: 'NotionMCP',
          reason: 'NotionMCP is not connected. Log in with Notion (OAuth) in Settings → MCP.',
          managed: 'notion',
        });
      } else if (!st.enabled) {
        missingMcps.push({
          id: 'NotionMCP',
          reason: 'NotionMCP is disabled. Enable it in Settings → MCP.',
          managed: 'notion',
        });
      } else if (!st.connected) {
        missingMcps.push({
          id: 'NotionMCP',
          reason: 'NotionMCP is not authenticated. Log in with Notion (OAuth) in Settings → MCP.',
          managed: 'notion',
        });
      }
    } else {
      const srv = registry.servers.find((s) => s.id === mcpId);
      if (!srv || !srv.enabled) {
        missingMcps.push({
          id: mcpId,
          reason: `${mcpId} is not connected or enabled in Settings → MCP.`,
        });
      }
    }
  }

  const questions: WorkerPreflightQuestion[] = [];
  const wantsAllScope =
    /\b(all|every|any|entire|workspace)\b|tất cả|mọi tin|toàn bộ|bất kỳ/i.test(lower);

  if (prompt.length < 10) {
    questions.push({
      id: 'q_details',
      field: 'details',
      question: 'Please describe what source to watch and what task action to take.',
      placeholder: 'e.g. Watch @tunguyen199003 on Telegram and create tasks with deadlines',
    });
  } else {
    if (requiredMcps.includes('TelegramMCP')) {
      const hasAssigners = (plan.config.assigners?.length ?? 0) > 0;
      const mentionsGroup = /\b(group|chat|channel)\b|nhóm|kênh/i.test(lower);
      if (!hasAssigners && !wantsAllScope && !mentionsGroup) {
        questions.push({
          id: 'q_assigners',
          field: 'assigners',
          question: 'Which Telegram assigner (@username) or chat should this worker watch?',
          placeholder: '@tunguyen199003',
          suggestions: ['All incoming messages'],
        });
      }
    }

    if (requiredMcps.includes('NotionMCP')) {
      const hasPages = (plan.config.notionPageUrls?.length ?? 0) > 0;
      const hasUsers = (plan.config.notionWatchUsers?.length ?? 0) > 0;
      if (!hasPages && !wantsAllScope) {
        questions.push({
          id: 'q_notion_pages',
          field: 'notionPageUrls',
          question: 'Which Notion page or database URL should this worker monitor?',
          placeholder: 'https://www.notion.so/...',
          suggestions: ['Entire Notion workspace'],
        });
      }
      if (!hasUsers && !wantsAllScope) {
        questions.push({
          id: 'q_notion_users',
          field: 'notionWatchUsers',
          question: 'Which user/name should be watched when tagged or assigned on Notion?',
          placeholder: '@nhatcoi',
          suggestions: ['All tasks on page'],
        });
      }
    }
  }

  return {
    ok: missingMcps.length === 0 && questions.length === 0,
    missingMcps,
    questions,
    planPreview: {
      name: plan.name,
      template: plan.template,
      triggerMode: plan.triggerMode,
      scheduleIntervalMin: plan.scheduleIntervalMin,
      eventSource: plan.eventSource,
      requiredMcps,
      targets: [
        ...(plan.config.assigners ?? []),
        ...(plan.config.notionWatchUsers ?? []),
      ].filter((v, i, arr) => arr.indexOf(v) === i),
      notionPages: plan.config.notionPageUrls ?? [],
    },
  };
}

export async function deployWorkerFromPrompt(input: {
  prompt: string;
  enabledMcpIds?: string[];
  provider?: AgentProviderId;
  model?: string | null;
  runImmediately?: boolean;
  skipQuestions?: boolean;
  port?: number;
}): Promise<
  | { ok: true; agent: TaskAgent; run?: TaskAgentRun; sessionId?: string }
  | { ok: false; preflight: WorkerPreflightResult }
> {
  const preflight = analyzeWorkerPrompt(input.prompt, {
    enabledMcpIds: input.enabledMcpIds,
    provider: input.provider,
    model: input.model,
  });

  // Never allow deploying when required MCP servers are not connected
  if (preflight.missingMcps.length > 0) {
    return { ok: false, preflight };
  }

  // Ask follow-up questions unless user already answered/confirmed
  if (!input.skipQuestions && preflight.questions.length > 0) {
    return { ok: false, preflight };
  }

  const plan = planWorkerFromPrompt(input.prompt, {
    enabledMcpIds: input.enabledMcpIds,
    provider: input.provider,
    model: input.model,
  });

  const agent = createTaskAgent({
    ...plan,
    enabled: true,
    provider: input.provider,
    model: input.model,
  });

  if (input.runImmediately !== false) {
    try {
      const started = await runTaskAgent(agent.id, {
        port: input.port ?? runtimePort,
        triggerType: 'manual',
      });
      return { ok: true, agent: started.agent, run: started.run, sessionId: started.sessionId };
    } catch {
      return { ok: true, agent };
    }
  }

  return { ok: true, agent };
}

// ============================================================================
// Live Event Listeners & Scheduler
// ============================================================================

function normalizeHandle(s: string): string {
  return s.trim().toLowerCase().replace(/^@+/, '');
}

function matchesTelegramFilters(
  agent: TaskAgent,
  ev: { senderUsername?: string; senderName?: string; senderId?: string; chatTitle?: string; chatId?: string }
): boolean {
  const assigners = (agent.config.assigners ?? []).map(normalizeHandle).filter(Boolean);
  if (assigners.length > 0) {
    const senderCandidates = [
      normalizeHandle(ev.senderUsername || ''),
      normalizeHandle(ev.senderName || ''),
      normalizeHandle(ev.senderId || ''),
    ].filter(Boolean);
    const matchedAssigner = assigners.some((a) =>
      senderCandidates.some((c) => c === a || c.includes(a))
    );
    if (!matchedAssigner) return false;
  }

  const chats = (agent.config.chats ?? []).map(normalizeHandle).filter(Boolean);
  if (chats.length > 0) {
    const chatCandidates = [
      normalizeHandle(ev.chatTitle || ''),
      normalizeHandle(ev.chatId || ''),
    ].filter(Boolean);
    const matchedChat = chats.some((ch) =>
      chatCandidates.some((c) => c === ch || c.includes(ch))
    );
    if (!matchedChat) return false;
  }

  return true;
}

function stopTelegramEventListener(): void {
  if (tgListenerProc && !tgListenerProc.killed) {
    tgListenerProc.kill('SIGTERM');
  }
  tgListenerProc = null;
  tgListenerActive = false;
}

export function syncTelegramEventListener(): void {
  const agents = listTaskAgents().filter(
    (a) => a.enabled && a.triggerMode === 'event' && a.eventSource === 'telegram_message'
  );

  if (agents.length === 0) {
    stopTelegramEventListener();
    tgListenerError = null;
    return;
  }

  if (tgListenerProc && !tgListenerProc.killed) {
    return; // already listening
  }

  const tgManaged = getTelegramMcpStatus();
  if (!tgManaged.connected) {
    stopTelegramEventListener();
    tgListenerError = 'TelegramMCP is not connected in Settings → MCP.';
    return;
  }

  const toolPath = getTelegramMcpDir();
  const venvPy = path.join(toolPath, '.venv', 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    tgListenerActive = false;
    tgListenerError = 'TelegramMCP venv not ready.';
    return;
  }

  const pyListener = [
    'import asyncio, json, os, sys',
    'from dotenv import load_dotenv',
    'from telethon import TelegramClient, events',
    'from telethon.sessions import StringSession',
    'load_dotenv()',
    'api_id = int(os.environ["TELEGRAM_API_ID"])',
    'api_hash = os.environ["TELEGRAM_API_HASH"]',
    'sess = os.environ["TELEGRAM_SESSION_STRING"]',
    'async def main():',
    '    client = TelegramClient(StringSession(sess), api_id, api_hash)',
    '    await client.connect()',
    '    me = await client.get_me()',
    '    if not me:',
    '        print(json.dumps({"type": "error", "error": "Unauthorized Telegram session"}), flush=True)',
    '        return',
    '    name = " ".join(p for p in [me.first_name, me.last_name] if p).strip()',
    '    label = f"@{me.username} ({name})" if me.username else (name or str(me.id))',
    '    print(json.dumps({"type": "ready", "label": label}), flush=True)',
    '    @client.on(events.NewMessage(incoming=True))',
    '    async def handler(ev):',
    '        text = (ev.raw_text or "").strip()',
    '        if not text: return',
    '        sender = await ev.get_sender()',
    '        chat = await ev.get_chat()',
    '        s_user = getattr(sender, "username", None) or ""',
    '        s_name = " ".join(p for p in [getattr(sender, "first_name", ""), getattr(sender, "last_name", "")] if p).strip()',
    '        c_title = getattr(chat, "title", None) or getattr(chat, "username", None) or s_name',
    '        payload = {',
    '            "type": "message",',
    '            "chatId": str(ev.chat_id),',
    '            "chatTitle": c_title,',
    '            "messageId": ev.id,',
    '            "senderId": str(ev.sender_id or ""),',
    '            "senderUsername": f"@{s_user}" if s_user else "",',
    '            "senderName": s_name,',
    '            "text": text[:2000],',
    '            "date": ev.date.isoformat() if ev.date else "",',
    '        }',
    '        print(json.dumps(payload, ensure_ascii=False), flush=True)',
    '    await client.run_until_disconnected()',
    'asyncio.run(main())',
  ].join('\n');

  tgListenerError = null;
  const proc = spawn(venvPy, ['-u', '-c', pyListener], {
    cwd: toolPath,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tgListenerProc = proc;

  let buf = '';
  proc.stdout?.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as Record<string, unknown>;
          if (msg.type === 'ready') {
            tgListenerActive = true;
            tgAccountLabel = typeof msg.label === 'string' ? msg.label : tgAccountLabel;
            tgListenerError = null;
          } else if (msg.type === 'error') {
            tgListenerActive = false;
            tgListenerError = String(msg.error || 'Telegram listener error');
          } else if (msg.type === 'message') {
            const evObj = {
              chatId: String(msg.chatId || ''),
              chatTitle: String(msg.chatTitle || ''),
              messageId: msg.messageId,
              senderId: String(msg.senderId || ''),
              senderUsername: String(msg.senderUsername || ''),
              senderName: String(msg.senderName || ''),
              text: String(msg.text || ''),
              date: String(msg.date || ''),
            };
            const activeTgAgents = listTaskAgents().filter(
              (a) => a.enabled && a.triggerMode === 'event' && a.eventSource === 'telegram_message'
            );
            for (const agent of activeTgAgents) {
              if (!matchesTelegramFilters(agent, evObj)) continue;
              // Record raw capture for provenance & deduplication
              const extId = `tg-user:${evObj.chatId}:${evObj.messageId}`;
              createCapture({
                source: 'telegram',
                externalId: extId,
                sender: evObj.senderUsername || evObj.senderName || 'Telegram',
                content: evObj.text,
                metadata: { chatId: evObj.chatId, chatTitle: evObj.chatTitle, via: 'telegram-user-mcp' },
              });
              if (!runningAgentIds.has(agent.id)) {
                runTaskAgent(agent.id, {
                  port: runtimePort,
                  triggerType: 'event',
                  eventPayload: evObj,
                }).catch((e) => {
                  console.warn(`[TaskAgent:${agent.name}] Event run error:`, e);
                });
              }
            }
          }
        } catch {
          // ignore non-JSON stdout
        }
      }
      nl = buf.indexOf('\n');
    }
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    const errTxt = chunk.toString('utf8').trim();
    if (errTxt) tgListenerError = errTxt.slice(-300);
  });

  proc.on('close', () => {
    if (tgListenerProc === proc) {
      tgListenerProc = null;
      tgListenerActive = false;
    }
  });
}

export function notifyInboxCaptureEvent(capture: Capture): void {
  const agents = listTaskAgents().filter(
    (a) => a.enabled && a.triggerMode === 'event' && a.eventSource === 'inbox_capture'
  );
  for (const agent of agents) {
    if (runningAgentIds.has(agent.id)) continue;
    runTaskAgent(agent.id, {
      port: runtimePort,
      triggerType: 'event',
      eventPayload: {
        captureId: capture.id,
        source: capture.source,
        sender: capture.sender,
        content: capture.content,
        sourceUrl: capture.sourceUrl,
      },
    }).catch((err) => {
      console.warn(`[TaskAgent:${agent.name}] Inbox event run failed:`, err);
    });
  }
}

export function startTaskAgentRuntime(port: number): void {
  runtimePort = port;
  ensureDefaultTaskAgents();
  syncTelegramEventListener();

  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => {
    const nowIso = new Date().toISOString();
    const agents = listTaskAgents();
    for (const agent of agents) {
      if (!agent.enabled || agent.triggerMode !== 'schedule') continue;
      if (runningAgentIds.has(agent.id)) continue;
      if (!agent.nextRunAt || agent.nextRunAt <= nowIso) {
        runTaskAgent(agent.id, { port: runtimePort, triggerType: 'schedule' }).catch((err) => {
          console.warn(`[TaskAgent:${agent.name}] Scheduled run failed:`, err);
        });
      }
    }
    // Keep Telegram event listener alive if enabled
    syncTelegramEventListener();
  }, 30_000);
}

export function stopTaskAgentRuntime(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  stopTelegramEventListener();
}
