import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getDataDir, getDb, getProjectRoot, safeJsonParse } from '../db.js';
import { listCaptures } from '../services/captures.js';
import {
  ensureFreshNotionMcpToken,
  getEnabledMcpServersForRuntime,
} from '../services/mcp-registry.js';
import { buildDailyBrief } from '../services/tasks.js';
import {
  ProviderLineReader,
  inferContextWindowLimit,
  parseCliStreamLine,
  type NormalizedAgentEvent,
} from './jsonl-decoder.js';
import { resolveConcreteProvider } from './provider-registry.js';
import type {
  AgentAccessMode,
  AgentContextUsage,
  AgentEffortLevel,
  AgentEventType,
  AgentProviderId,
  AgentSession,
  AgentSessionStatus,
  AgentTimelineEvent,
  ConcreteAgentProviderId,
  TaskAgentMcpConfig,
} from '../../shared/types.js';

interface SessionRow {
  id: string;
  title: string;
  provider: AgentProviderId;
  origin_provider: ConcreteAgentProviderId | null;
  resolved_provider: ConcreteAgentProviderId | null;
  model: string | null;
  context_usage_json: string | null;
  cwd: string;
  status: AgentSessionStatus;
  external_session_id: string | null;
  requires_attention: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface EventRow {
  id: number;
  session_id: string;
  type: AgentEventType;
  payload_json: string;
  created_at: string;
}

export type StreamEventPacket =
  | { kind: 'event'; event: AgentTimelineEvent }
  | { kind: 'status'; session: AgentSession };

type StreamListener = (packet: StreamEventPacket) => void;

const activeProcesses = new Map<string, ChildProcess>();
const listeners = new Map<string, Set<StreamListener>>();

function emitToSession(sessionId: string, packet: StreamEventPacket): void {
  const subs = listeners.get(sessionId);
  if (!subs) return;
  for (const fn of subs) {
    try {
      fn(packet);
    } catch {
      // ignore closed subscriber
    }
  }
}

export function subscribeAgentSession(sessionId: string, fn: StreamListener): () => void {
  let subs = listeners.get(sessionId);
  if (!subs) {
    subs = new Set();
    listeners.set(sessionId, subs);
  }
  subs.add(fn);
  return () => {
    subs?.delete(fn);
    if (subs && subs.size === 0) {
      listeners.delete(sessionId);
    }
  };
}

function mapSessionRow(row: SessionRow, includeEvents = false): AgentSession {
  const contextUsage = row.context_usage_json
    ? safeJsonParse<AgentContextUsage | null>(row.context_usage_json, null)
    : null;
  const session: AgentSession = {
    id: row.id,
    title: row.title,
    provider: row.provider,
    originProvider: row.origin_provider ?? row.resolved_provider ?? null,
    resolvedProvider: row.resolved_provider,
    model: row.model ?? null,
    contextUsage,
    cwd: row.cwd,
    status: row.status,
    externalSessionId: row.external_session_id,
    requiresAttention: Boolean(row.requires_attention),
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeEvents) {
    session.events = listSessionEvents(row.id);
  }
  return session;
}

function mapEventRow(row: EventRow): AgentTimelineEvent {
  const payload = safeJsonParse<Record<string, unknown>>(row.payload_json, {});
  return {
    id: row.id,
    sessionId: row.session_id,
    type: row.type,
    text: typeof payload.text === 'string' ? payload.text : undefined,
    toolCallId: typeof payload.toolCallId === 'string' ? payload.toolCallId : undefined,
    toolName: typeof payload.toolName === 'string' ? payload.toolName : undefined,
    toolStatus: payload.toolStatus as AgentTimelineEvent['toolStatus'],
    toolInput: payload.toolInput,
    toolOutput: typeof payload.toolOutput === 'string' ? payload.toolOutput : undefined,
    durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : undefined,
    provider: payload.provider as ConcreteAgentProviderId | undefined,
    createdAt: row.created_at,
  };
}

export function listAgentSessions(limit = 50): AgentSession[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM agent_sessions ORDER BY updated_at DESC LIMIT ?')
    .all(limit) as unknown as SessionRow[];
  return rows.map((r) => mapSessionRow(r, false));
}

export function getAgentSession(id: string, includeEvents = true): AgentSession | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM agent_sessions WHERE id = ?')
    .get(id) as unknown as SessionRow | undefined;
  return row ? mapSessionRow(row, includeEvents) : null;
}

export function listSessionEvents(sessionId: string): AgentTimelineEvent[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM agent_events WHERE session_id = ? ORDER BY id ASC')
    .all(sessionId) as unknown as EventRow[];
  return rows.map(mapEventRow);
}

export function createAgentSession(input?: {
  title?: string;
  provider?: AgentProviderId;
  model?: string | null;
  cwd?: string;
}): AgentSession {
  const db = getDb();
  const now = new Date().toISOString();
  const id = `ag_${crypto.randomBytes(6).toString('hex')}`;
  const provider: AgentProviderId = input?.provider ?? 'auto';
  const originProvider: ConcreteAgentProviderId | null = provider === 'auto' ? null : provider;
  const model = typeof input?.model === 'string' && input.model.trim() ? input.model.trim() : null;
  const cwd = input?.cwd?.trim() || getProjectRoot();
  const title = input?.title?.trim() || 'New session';

  db.prepare(
    `INSERT INTO agent_sessions (id, title, provider, origin_provider, resolved_provider, model, context_usage_json, cwd, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, 'idle', ?, ?)`
  ).run(id, title, provider, originProvider, model, cwd, now, now);

  return getAgentSession(id, true)!;
}

export function updateAgentSessionConfig(
  id: string,
  patch: { provider?: AgentProviderId; model?: string | null }
): AgentSession | null {
  const cur = getAgentSession(id, false);
  if (!cur) return null;
  const nextProvider = patch.provider ?? cur.provider;
  const nextModel =
    patch.model === undefined
      ? cur.model
      : typeof patch.model === 'string' && patch.model.trim()
      ? patch.model.trim()
      : null;
  return updateSessionRecord(id, {
    provider: nextProvider,
    model: nextModel,
  });
}

function updateSessionRecord(
  id: string,
  patch: Partial<{
    title: string;
    provider: AgentProviderId;
    originProvider: ConcreteAgentProviderId | null;
    resolvedProvider: ConcreteAgentProviderId | null;
    model: string | null;
    contextUsage: AgentContextUsage | null;
    status: AgentSessionStatus;
    externalSessionId: string | null;
    requiresAttention: boolean;
    lastError: string | null;
  }>
): AgentSession | null {
  const db = getDb();
  const cur = getAgentSession(id, false);
  if (!cur) return null;

  const now = new Date().toISOString();
  const nextOrigin =
    patch.originProvider !== undefined ? patch.originProvider : cur.originProvider;
  const nextContextUsage =
    patch.contextUsage !== undefined ? patch.contextUsage : cur.contextUsage;

  db.prepare(
    `UPDATE agent_sessions
     SET title = ?, provider = ?, origin_provider = ?, resolved_provider = ?, model = ?,
         context_usage_json = ?, status = ?, external_session_id = ?,
         requires_attention = ?, last_error = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    patch.title ?? cur.title,
    patch.provider ?? cur.provider,
    nextOrigin,
    patch.resolvedProvider !== undefined ? patch.resolvedProvider : cur.resolvedProvider,
    patch.model !== undefined ? patch.model : cur.model,
    nextContextUsage ? JSON.stringify(nextContextUsage) : null,
    patch.status ?? cur.status,
    patch.externalSessionId !== undefined ? patch.externalSessionId : cur.externalSessionId,
    patch.requiresAttention !== undefined ? (patch.requiresAttention ? 1 : 0) : cur.requiresAttention ? 1 : 0,
    patch.lastError !== undefined ? patch.lastError : cur.lastError,
    now,
    id
  );

  const updated = getAgentSession(id, false)!;
  emitToSession(id, { kind: 'status', session: updated });
  return updated;
}

function appendEvent(
  sessionId: string,
  type: AgentEventType,
  payload: Record<string, unknown>
): AgentTimelineEvent {
  const db = getDb();
  const now = new Date().toISOString();
  const res = db
    .prepare('INSERT INTO agent_events (session_id, type, payload_json, created_at) VALUES (?, ?, ?, ?)')
    .run(sessionId, type, JSON.stringify(payload), now);

  const row = db
    .prepare('SELECT * FROM agent_events WHERE id = ?')
    .get(Number(res.lastInsertRowid)) as unknown as EventRow;

  const event = mapEventRow(row);
  emitToSession(sessionId, { kind: 'event', event });
  return event;
}

export function deleteAgentSession(id: string): boolean {
  stopAgentSession(id);
  const db = getDb();
  const res = db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(id);
  return Number(res.changes) > 0;
}

export function stopAgentSession(id: string): AgentSession | null {
  const proc = activeProcesses.get(id);
  if (proc && !proc.killed) {
    proc.kill('SIGTERM');
    setTimeout(() => {
      if (!proc.killed) proc.kill('SIGKILL');
    }, 1500);
    activeProcesses.delete(id);
    return updateSessionRecord(id, { status: 'stopped', requiresAttention: false });
  }
  return getAgentSession(id, false);
}

function ensureRuntimeMcpConfigFile(
  port: number,
  extraMcpServers?: TaskAgentMcpConfig[],
  suffix?: string
): string {
  const safeSuffix = suffix ? `-${suffix.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const cfgPath = path.join(getDataDir(), `runtime-mcp-config${safeSuffix}.json`);
  const mcpServers: Record<string, Record<string, unknown>> = {
    'my-tasks': {
      type: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
    },
  };

  for (const srv of extraMcpServers ?? []) {
    if (!srv.enabled || !srv.id || srv.id === 'my-tasks') continue;
    if (srv.transport === 'http' && srv.url) {
      const entry: Record<string, unknown> = {
        type: 'http',
        url: srv.url,
      };
      if (srv.headers && Object.keys(srv.headers).length > 0) {
        entry.headers = srv.headers;
      }
      mcpServers[srv.id] = entry;
    } else if (srv.command) {
      const entry: Record<string, unknown> = {
        command: srv.command,
        args: srv.args ?? [],
      };
      if (srv.env && Object.keys(srv.env).length > 0) {
        entry.env = srv.env;
      }
      mcpServers[srv.id] = entry;
    }
  }

  fs.writeFileSync(cfgPath, JSON.stringify({ mcpServers }, null, 2), 'utf8');
  return cfgPath;
}

function buildTasksContextPrelude(port: number): string {
  const brief = buildDailyBrief();
  const pendingInbox = listCaptures({ status: 'pending', limit: 15 });

  return [
    `[My Tasks local context — MCP: http://127.0.0.1:${port}/mcp | REST API: http://127.0.0.1:${port}/api]`,
    `Today: ${brief.todayDate} (${brief.timezone})`,
    `Summary: ${brief.counts.overdue} overdue, ${brief.counts.dueToday} due today, ${brief.counts.inProgress} in progress, ${brief.counts.pendingInbox} pending inbox notes, ${brief.counts.pendingProposals} pending proposals.`,
    brief.overdue.length
      ? `Overdue: ${brief.overdue.map((t) => `#${t.id} ${t.title} (${t.dueAt})`).join(' | ')}`
      : '',
    brief.dueToday.length
      ? `Due today: ${brief.dueToday.map((t) => `#${t.id} ${t.title} (${t.dueAt})`).join(' | ')}`
      : '',
    pendingInbox.length
      ? `Pending Inbox (${pendingInbox.length}): ${pendingInbox
          .slice(0, 8)
          .map((c) => `#${c.id}[${c.source}${c.sender ? ':' + c.sender : ''}] ${(c.transcript || c.content).replace(/\s+/g, ' ').slice(0, 120)}`)
          .join(' || ')}`
      : '',
    'When asked to triage Inbox or create/update tasks, use the `my-tasks` MCP tools (or http://127.0.0.1:' +
      port +
      '/api/proposals and /api/tasks). Reply concisely in the user\'s language.',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildCliInvocation(
  provider: ConcreteAgentProviderId,
  binaryPath: string,
  prompt: string,
  opts: {
    cwd: string;
    model: string | null;
    effort?: AgentEffortLevel;
    accessMode?: AgentAccessMode;
    externalSessionId: string | null;
    port: number;
    systemContext: string;
    extraMcpServers?: TaskAgentMcpConfig[];
    mcpConfigSuffix?: string;
  }
): { cmd: string; args: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FORCE_COLOR: '0',
    NO_COLOR: '1',
    MY_TASKS_URL: `http://127.0.0.1:${opts.port}`,
    MY_TASKS_MCP_URL: `http://127.0.0.1:${opts.port}/mcp`,
  };
  const explicitModel =
    opts.model && opts.model.trim() && opts.model.trim() !== 'default' ? opts.model.trim() : null;
  const effort = opts.effort;
  const accessMode = opts.accessMode ?? 'full_access';

  if (provider === 'claude') {
    const mcpCfg = ensureRuntimeMcpConfigFile(opts.port, opts.extraMcpServers, opts.mcpConfigSuffix);
    const allowedMcpPatterns = [
      'mcp__my-tasks__*',
      ...(opts.extraMcpServers ?? [])
        .filter((s) => s.enabled && s.id && s.id !== 'my-tasks')
        .map((s) => `mcp__${s.id}__*`),
    ];
    const args = [
      '-p',
      prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--mcp-config',
      mcpCfg,
    ];
    if (opts.systemContext) {
      args.push('--append-system-prompt', opts.systemContext);
    }
    if (explicitModel) {
      args.push('--model', explicitModel);
    }
    if (effort) {
      args.push('--effort', effort === 'xhigh' ? 'max' : effort);
    }
    if (accessMode === 'full_access') {
      args.push('--dangerously-skip-permissions');
    } else if (accessMode === 'auto_edit') {
      args.push('--permission-mode', 'acceptEdits', '--allowedTools', allowedMcpPatterns.join(','));
    } else if (accessMode === 'plan') {
      args.push('--permission-mode', 'plan');
    } else {
      args.push('--allowedTools', allowedMcpPatterns.join(','));
    }
    if (opts.externalSessionId) {
      args.push('--resume', opts.externalSessionId);
    }
    return { cmd: binaryPath, args, env };
  }

  const enrichedPrompt =
    opts.externalSessionId || !opts.systemContext
      ? prompt
      : `${opts.systemContext}\n\n---\nUser request:\n${prompt}`;

  if (provider === 'codex') {
    if (opts.externalSessionId) {
      const args = ['exec', 'resume', '--json', '--skip-git-repo-check'];
      if (explicitModel) args.push('-m', explicitModel);
      if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
      if (accessMode === 'full_access') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      }
      args.push(opts.externalSessionId, prompt);
      return { cmd: binaryPath, args, env };
    }
    const args = ['exec', '--json', '--skip-git-repo-check', '-C', opts.cwd];
    if (explicitModel) args.push('-m', explicitModel);
    if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
    if (accessMode === 'full_access') {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else if (accessMode === 'plan') {
      args.push('-s', 'read-only');
    } else if (accessMode === 'auto_edit') {
      args.push('-s', 'workspace-write');
    }
    args.push(enrichedPrompt);
    return { cmd: binaryPath, args, env };
  }

  if (provider === 'agy') {
    const args = ['-p', enrichedPrompt, '--output-format', 'stream-json'];
    if (explicitModel) {
      args.push('--model', explicitModel);
    }
    // Only pass --effort if the model ID itself doesn't already bake in a level suffix (-low/-medium/-high/-xhigh/-max)
    const modelHasEffortSuffix = Boolean(
      explicitModel && /-(low|medium|high|xhigh|max)$/i.test(explicitModel)
    );
    if (effort && !modelHasEffortSuffix) {
      args.push('--effort', effort);
    }
    if (accessMode === 'full_access') {
      args.push('--dangerously-skip-permissions');
    } else if (accessMode === 'auto_edit') {
      args.push('--mode', 'accept-edits');
    } else if (accessMode === 'plan') {
      args.push('--mode', 'plan');
    } else {
      // Headless -p mode cannot prompt interactively; accept-edits avoids hard auto-denial
      args.push('--mode', 'accept-edits');
    }
    if (opts.externalSessionId) {
      args.push('--conversation', opts.externalSessionId);
    }
    return { cmd: binaryPath, args, env };
  }

  if (provider === 'gemini') {
    const args = ['-p', enrichedPrompt, '-o', 'stream-json'];
    if (explicitModel && explicitModel !== 'auto') {
      args.push('-m', explicitModel);
    }
    if (accessMode === 'full_access') {
      args.push('--approval-mode', 'yolo');
    } else if (accessMode === 'auto_edit') {
      args.push('--approval-mode', 'auto_edit');
    } else if (accessMode === 'plan') {
      args.push('--approval-mode', 'plan');
    }
    if (opts.externalSessionId) {
      args.push('-r', opts.externalSessionId);
    }
    return { cmd: binaryPath, args, env };
  }

  // opencode
  const args = ['run', '--format', 'json'];
  if (explicitModel) {
    args.push('-m', explicitModel);
  }
  if (opts.externalSessionId) {
    args.push('-s', opts.externalSessionId);
  }
  args.push(enrichedPrompt);
  return { cmd: binaryPath, args, env };
}

function buildConversationHandoffContext(
  sessionId: string,
  fromProvider: ConcreteAgentProviderId
): string {
  const events = listSessionEvents(sessionId);
  const turns: string[] = [];
  let assistantBuf = '';

  const flushAssistant = () => {
    const clean = assistantBuf.trim();
    if (clean) {
      turns.push(`Assistant: ${clean.slice(0, 2400)}`);
    }
    assistantBuf = '';
  };

  for (const ev of events) {
    if (ev.type === 'user_message' && ev.text) {
      flushAssistant();
      turns.push(`User: ${ev.text.trim().slice(0, 1200)}`);
    } else if (ev.type === 'assistant_text' && ev.text) {
      assistantBuf += ev.text;
    } else if (ev.type === 'tool_result' && ev.toolOutput) {
      flushAssistant();
      const summary = ev.toolOutput.replace(/\s+/g, ' ').trim().slice(0, 320);
      turns.push(`[Tool ${ev.toolName || 'tool'} -> ${summary}]`);
    }
  }
  flushAssistant();

  if (turns.length === 0) return '';

  // Keep the most recent turns within a ~12,000 char budget
  const selected: string[] = [];
  let chars = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    const line = turns[i];
    if (chars + line.length > 12_000 && selected.length > 0) break;
    selected.unshift(line);
    chars += line.length;
  }

  return [
    `[Previous conversation context from ${fromProvider.toUpperCase()} — carried over by user request]`,
    ...selected,
    '[End of previous context — answer the next user message seamlessly based on the above]',
  ].join('\n');
}

export async function runAgentPrompt(
  sessionId: string,
  prompt: string,
  opts: {
    port: number;
    providerOverride?: AgentProviderId;
    modelOverride?: string | null;
    effort?: AgentEffortLevel;
    accessMode?: AgentAccessMode;
    attachTasksContext?: boolean;
    carryContext?: boolean;
    extraMcpServers?: TaskAgentMcpConfig[];
    onFinished?: (result: { ok: boolean; summary: string; error?: string }) => void;
  }
): Promise<AgentSession> {
  const session = getAgentSession(sessionId, false);
  if (!session) {
    throw new Error('Agent session not found.');
  }

  if (activeProcesses.has(sessionId)) {
    throw new Error('This agent session is already running. Wait or stop it first.');
  }

  const desiredProvider = opts.providerOverride ?? session.provider;
  const resolved = await resolveConcreteProvider(desiredProvider);
  if (!resolved || !resolved.binaryPath) {
    throw new Error(
      desiredProvider === 'auto'
        ? 'No local Agent CLI found (claude, codex, agy, gemini, opencode).'
        : `CLI "${desiredProvider}" is not installed or not in PATH.`
    );
  }

  const rawModel =
    opts.modelOverride !== undefined ? opts.modelOverride : session.model;
  const effectiveModel =
    typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim() : null;

  const isProviderSwitch = Boolean(
    session.resolvedProvider && session.resolvedProvider !== resolved.id
  );

  // Never pass an external session ID from a different CLI provider
  const reusableExternalSessionId = isProviderSwitch ? null : session.externalSessionId;

  // Build handoff transcript BEFORE appending the new user_message
  const handoffContext =
    isProviderSwitch && opts.carryContext && session.resolvedProvider
      ? buildConversationHandoffContext(sessionId, session.resolvedProvider)
      : '';

  const cleanPrompt = prompt.trim();
  const nextTitle =
    session.title === 'New session' || session.title === 'Phiên Agent mới'
      ? cleanPrompt.replace(/\s+/g, ' ').slice(0, 56)
      : session.title;

  if (isProviderSwitch && session.resolvedProvider) {
    appendEvent(sessionId, 'system', {
      text: opts.carryContext
        ? `Switched to ${resolved.name} · carrying context from ${session.resolvedProvider.toUpperCase()}`
        : `Switched to ${resolved.name} · fresh context`,
      provider: resolved.id,
    });
  }

  appendEvent(sessionId, 'user_message', { text: cleanPrompt, provider: resolved.id });

  const startedAt = Date.now();
  const updated = updateSessionRecord(sessionId, {
    title: nextTitle,
    provider: desiredProvider,
    originProvider: session.originProvider ?? resolved.id,
    resolvedProvider: resolved.id,
    model: effectiveModel,
    contextUsage: isProviderSwitch && !opts.carryContext ? null : session.contextUsage,
    externalSessionId: reusableExternalSessionId,
    status: 'running',
    requiresAttention: false,
    lastError: null,
  })!;

  const cwd = fs.existsSync(session.cwd) ? session.cwd : os.homedir();
  const tasksContext =
    opts.attachTasksContext === false ? '' : buildTasksContextPrelude(opts.port);
  const systemContext = [tasksContext, handoffContext].filter(Boolean).join('\n\n');

  await ensureFreshNotionMcpToken().catch(() => {});
  const resolvedExtraMcps =
    opts.extraMcpServers !== undefined
      ? opts.extraMcpServers
      : getEnabledMcpServersForRuntime();

  const invocation = buildCliInvocation(resolved.id, resolved.binaryPath, cleanPrompt, {
    cwd,
    model: effectiveModel,
    effort: opts.effort,
    accessMode: opts.accessMode,
    externalSessionId: reusableExternalSessionId,
    port: opts.port,
    systemContext,
    extraMcpServers: resolvedExtraMcps,
    mcpConfigSuffix: resolvedExtraMcps.length ? sessionId : undefined,
  });

  const child = spawn(invocation.cmd, invocation.args, {
    cwd,
    env: invocation.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  activeProcesses.set(sessionId, child);

  let streamedAnyAssistantText = false;
  let assistantTextBuf = '';
  let sawRealUsage = false;
  let stderrChunks = '';
  const defaultMaxTokens = inferContextWindowLimit(resolved.id, effectiveModel);

  const applyUsageUpdate = (u: Partial<AgentContextUsage>) => {
    const cur = getAgentSession(sessionId, false)?.contextUsage;
    const maxTokens = u.maxTokens ?? cur?.maxTokens ?? defaultMaxTokens;
    const usedTokens = u.usedTokens ?? cur?.usedTokens ?? 0;
    if (usedTokens <= 0 && !u.outputTokens && !u.totalCostUsd) return;
    sawRealUsage = true;
    updateSessionRecord(sessionId, {
      contextUsage: {
        usedTokens,
        maxTokens,
        inputTokens: u.inputTokens ?? cur?.inputTokens,
        outputTokens: u.outputTokens ?? cur?.outputTokens,
        cacheReadTokens: u.cacheReadTokens ?? cur?.cacheReadTokens,
        totalCostUsd: u.totalCostUsd ?? cur?.totalCostUsd,
        estimated: false,
      },
    });
  };

  const handleNormalized = (ev: NormalizedAgentEvent) => {
    if (ev.externalSessionId) {
      updateSessionRecord(sessionId, { externalSessionId: ev.externalSessionId });
    }
    if (ev.usage) {
      applyUsageUpdate(ev.usage);
    }
    if (ev.type === 'assistant_text' && ev.text) {
      streamedAnyAssistantText = true;
      assistantTextBuf += ev.text;
      appendEvent(sessionId, 'assistant_text', { text: ev.text, provider: resolved.id });
    } else if (ev.type === 'thinking' && ev.text) {
      appendEvent(sessionId, 'thinking', { text: ev.text, provider: resolved.id });
    } else if (ev.type === 'tool_call') {
      appendEvent(sessionId, 'tool_call', {
        toolCallId: ev.toolCallId,
        toolName: ev.toolName,
        toolStatus: ev.toolStatus ?? 'running',
        toolInput: ev.toolInput,
        provider: resolved.id,
      });
    } else if (ev.type === 'tool_result') {
      appendEvent(sessionId, 'tool_result', {
        toolCallId: ev.toolCallId,
        toolName: ev.toolName,
        toolStatus: ev.toolStatus ?? 'completed',
        toolOutput: ev.toolOutput,
        provider: resolved.id,
      });
    } else if (ev.type === 'error' && ev.text) {
      appendEvent(sessionId, 'error', { text: ev.text, provider: resolved.id });
    } else if (ev.type === 'turn_complete') {
      // If a CLI only put its final text in the result frame, emit it cleanly
      if (!streamedAnyAssistantText && ev.text) {
        streamedAnyAssistantText = true;
        assistantTextBuf += ev.text;
        appendEvent(sessionId, 'assistant_text', { text: ev.text, provider: resolved.id });
      }
      if (!sawRealUsage) {
        const allEvents = listSessionEvents(sessionId);
        const totalChars = allEvents.reduce(
          (acc, item) => acc + (item.text?.length ?? 0) + (item.toolOutput?.length ?? 0),
          systemContext.length
        );
        updateSessionRecord(sessionId, {
          contextUsage: {
            usedTokens: Math.max(250, Math.round(totalChars / 3.8)),
            maxTokens: defaultMaxTokens,
            estimated: true,
          },
        });
      }
      appendEvent(sessionId, 'turn_complete', {
        durationMs: ev.durationMs ?? Date.now() - startedAt,
        provider: resolved.id,
      });
    }
  };

  const reader = new ProviderLineReader(16 * 1024 * 1024, (line) => {
    const events = parseCliStreamLine(resolved.id, line);
    for (const ev of events) {
      handleNormalized(ev);
    }
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    reader.write(chunk);
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    stderrChunks += text;
  });

  child.on('error', (err) => {
    activeProcesses.delete(sessionId);
    reader.close();
    appendEvent(sessionId, 'error', { text: `Failed to launch ${resolved.name}: ${err.message}` });
    updateSessionRecord(sessionId, {
      status: 'error',
      lastError: err.message,
      requiresAttention: true,
    });
    opts.onFinished?.({ ok: false, summary: '', error: err.message });
  });

  child.on('close', (code, signal) => {
    const wasActive = activeProcesses.delete(sessionId);
    reader.flush();
    reader.close();

    if (!wasActive) {
      // Stopped manually via stopAgentSession
      opts.onFinished?.({ ok: false, summary: assistantTextBuf.trim().slice(0, 400), error: 'Stopped manually' });
      return;
    }

    const durationMs = Date.now() - startedAt;
    if (signal === 'SIGTERM' || signal === 'SIGKILL') {
      updateSessionRecord(sessionId, { status: 'stopped', requiresAttention: false });
      opts.onFinished?.({ ok: false, summary: assistantTextBuf.trim().slice(0, 400), error: `Terminated (${signal})` });
      return;
    }

    if (code === 0) {
      if (!streamedAnyAssistantText && stderrChunks.trim()) {
        const stderrText = stderrChunks.trim();
        const looksLikeError = /error|denied|no output produced|failed|permission/i.test(stderrText);
        if (!looksLikeError) assistantTextBuf += stderrText;
        appendEvent(sessionId, looksLikeError ? 'error' : 'assistant_text', {
          text: stderrText,
          provider: resolved.id,
        });
      }
      // Ensure a turn_complete footer exists if provider didn't emit one
      const recent = listSessionEvents(sessionId);
      if (recent[recent.length - 1]?.type !== 'turn_complete') {
        appendEvent(sessionId, 'turn_complete', { durationMs, provider: resolved.id });
      }
      updateSessionRecord(sessionId, {
        status: 'completed',
        requiresAttention: true,
        lastError: null,
      });
      opts.onFinished?.({ ok: true, summary: assistantTextBuf.trim().slice(0, 500) });
    } else {
      const msg = stderrChunks.trim().slice(-1500) || `${resolved.name} exited with code ${code}`;
      appendEvent(sessionId, 'error', { text: msg, provider: resolved.id });
      updateSessionRecord(sessionId, {
        status: 'error',
        lastError: msg,
        requiresAttention: true,
      });
      opts.onFinished?.({ ok: false, summary: assistantTextBuf.trim().slice(0, 400), error: msg });
    }
  });

  return updated;
}
