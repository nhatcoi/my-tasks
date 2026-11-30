import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  createAgentSession,
  deleteAgentSession,
  getAgentSession,
  listAgentSessions,
  runAgentPrompt,
  stopAgentSession,
  subscribeAgentSession,
  updateAgentSessionConfig,
} from '../agent/agent-manager.js';
import { discoverAgentProviders } from '../agent/provider-registry.js';
import { getProjectRoot, getUploadsDir } from '../db.js';
import { fetchCachedFavicon } from '../services/favicon.js';
import {
  addCustomNewsSource,
  getNewsFeed,
  listNewsSources,
  proxyNewsImage,
  removeNewsSource,
  toggleNewsSource,
} from '../services/news-feed.js';
import { runAiTriage, testAiConnection, transcribeAudioFile } from '../services/ai-triage.js';
import {
  createCapture,
  deleteCapture,
  getCaptureById,
  listCaptures,
  setCapturesStatus,
  updateCapture,
} from '../services/captures.js';
import { parseNotionIds, syncNotionDatabases, testNotionConnection } from '../services/notion-sync.js';
import {
  approveProposal,
  createProposal,
  dismissProposal,
  listProposals,
  updateProposal,
} from '../services/proposals.js';
import {
  getActiveAiModel,
  getAgentPreferences,
  getInternalSettings,
  getPublicSettings,
  isAiConfigured,
  updateAgentPreferences,
  updateSettings,
} from '../services/settings.js';
import {
  buildDailyBrief,
  createTask,
  deleteTask,
  getTaskById,
  listTasks,
  updateTask,
} from '../services/tasks.js';
import {
  getTelegramBotState,
  sendDailyBriefToTelegram,
  startTelegramBot,
  stopTelegramBot,
} from '../services/telegram-bot.js';
import {
  cancelTelegramQrLogin,
  completeNotionOAuthCallback,
  getMcpRegistrySnapshot,
  getTelegramQrLoginState,
  installNotionMcp,
  installTelegramMcp,
  logoutNotionMcp,
  logoutTelegramMcp,
  removeMcpServer,
  saveMcpRegistryRawJson,
  saveTelegramMcpCredentials,
  startNotionOAuth,
  startTelegramQrLogin,
  submitTelegram2faPassword,
  testNotionMcp,
  testTelegramMcp,
  toggleMcpServer,
} from '../services/mcp-registry.js';
import {
  analyzeWorkerPrompt,
  createTaskAgent,
  deleteTaskAgent,
  deployWorkerFromPrompt,
  getTaskAgent,
  getTaskAgentIntegrationsStatus,
  listTaskAgentRuns,
  listTaskAgents,
  notifyInboxCaptureEvent,
  planWorkerFromPrompt,
  runTaskAgent,
  syncTelegramEventListener,
  testTelegramUserMcpLogin,
  updateTaskAgent,
} from '../services/task-agents.js';
import type {
  AppSettingsUpdate,
  CaptureSource,
  CaptureStatus,
  IntegrationStatus,
  ProposalStatus,
  TaskPriority,
  TaskStatus,
} from '../../shared/types.js';

export function createApiRouter(port: number): Hono {
  const api = new Hono();

  // Health & Status
  api.get('/health', (c) => c.json({ ok: true, time: new Date().toISOString() }));

  // News Feed (RSS/Atom aggregator cached on backend + source customization + image proxy)
  api.get('/news', async (c) => {
    const category = (c.req.query('category') || 'all') as 'all' | 'tech' | 'vn' | 'world';
    const forceRefresh = c.req.query('refresh') === '1';
    const limit = Number(c.req.query('limit') || 14);
    const data = await getNewsFeed({ category, forceRefresh, limit });
    return c.json(data);
  });

  api.get('/news/sources', (c) => {
    return c.json({ sources: listNewsSources() });
  });

  api.post('/news/sources', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.url !== 'string' || !body.url.trim()) {
      return c.json({ error: 'RSS feed URL is required.' }, 400);
    }
    try {
      const sources = addCustomNewsSource({
        name: typeof body.name === 'string' ? body.name : '',
        url: body.url,
        category: body.category,
      });
      return c.json({ sources }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.patch('/news/sources/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.enabled !== 'boolean') {
      return c.json({ error: 'Boolean "enabled" is required.' }, 400);
    }
    try {
      const sources = toggleNewsSource(c.req.param('id'), body.enabled);
      return c.json({ sources });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  api.delete('/news/sources/:id', (c) => {
    try {
      const sources = removeNewsSource(c.req.param('id'));
      return c.json({ sources });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.get('/news/image', async (c) => {
    const url = c.req.query('url') || '';
    const img = await proxyNewsImage(url);
    if (!img) return c.text('Not Found', 404);
    return new Response(new Uint8Array(img.data), {
      status: 200,
      headers: {
        'Content-Type': img.contentType,
        'Cache-Control': 'public, max-age=3600',
      },
    });
  });

  // Cached real website favicons for quick shortcuts
  api.get('/favicon', async (c) => {
    const url = c.req.query('url') || '';
    const icon = await fetchCachedFavicon(url);
    if (!icon) return c.text('Not Found', 404);
    return new Response(new Uint8Array(icon.data), {
      status: 200,
      headers: {
        'Content-Type': icon.contentType,
        'Cache-Control': 'public, max-age=86400',
      },
    });
  });

  api.get('/brief', (c) => {
    return c.json(buildDailyBrief());
  });

  api.get('/status', (c) => {
    const s = getInternalSettings();
    const bot = getTelegramBotState();
    const status: IntegrationStatus = {
      ai: {
        provider: s.aiProvider,
        configured: isAiConfigured(s),
        model: getActiveAiModel(s),
      },
      telegram: {
        configured: Boolean(s.telegramBotToken.trim()),
        running: bot.running,
        username: bot.username,
        error: bot.error,
      },
      notion: {
        configured: Boolean(s.notionToken.trim()),
        databaseCount: parseNotionIds(s.notionDatabaseIds).length,
        lastSyncAt: s.notionLastSyncAt,
      },
      mcp: {
        httpUrl: `http://127.0.0.1:${port}/mcp`,
        stdioCommand: path.join(getProjectRoot(), 'dist-server', 'server', 'mcp', 'stdio.js'),
      },
    };
    return c.json(status);
  });

  // ---- CAPTURES (INBOX) ----
  api.get('/captures', (c) => {
    const status = (c.req.query('status') || 'all') as CaptureStatus | 'all';
    const source = (c.req.query('source') || 'all') as CaptureSource | 'all';
    const limit = Number(c.req.query('limit') || 100);
    return c.json({ captures: listCaptures({ status, source, limit }) });
  });

  api.post('/captures', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.content !== 'string' || !body.content.trim()) {
      return c.json({ error: 'Note content cannot be empty.' }, 400);
    }
    const source: CaptureSource = ['telegram', 'notion', 'verbal', 'manual', 'mcp'].includes(body.source)
      ? body.source
      : 'verbal';
    const result = createCapture({
      source,
      content: body.content,
      sender: typeof body.sender === 'string' ? body.sender : null,
      sourceUrl: typeof body.sourceUrl === 'string' ? body.sourceUrl : null,
      externalId: typeof body.externalId === 'string' ? body.externalId : null,
    });
    if (result.created) {
      notifyInboxCaptureEvent(result.capture);
    }
    return c.json(result, result.created ? 201 : 200);
  });

  api.post('/captures/upload-audio', async (c) => {
    const formData = await c.req.formData().catch(() => null);
    if (!formData) return c.json({ error: 'Invalid multipart form data.' }, 400);
    const file = formData.get('audio');
    if (!(file instanceof File)) {
      return c.json({ error: 'Audio file is required.' }, 400);
    }

    const arrayBuf = await file.arrayBuffer();
    const ext = file.type.includes('ogg')
      ? '.ogg'
      : file.type.includes('mp4') || file.type.includes('m4a')
      ? '.m4a'
      : '.webm';
    const safeName = `web-voice-${Date.now()}${ext}`;
    fs.writeFileSync(path.join(getUploadsDir(), safeName), Buffer.from(arrayBuf));
    const mediaPath = `/uploads/${safeName}`;

    const sender = String(formData.get('sender') || 'Web Voice').trim();
    const notePrefix = String(formData.get('content') || '').trim();
    const transcript = await transcribeAudioFile(mediaPath, file.type || 'audio/webm');

    const content =
      [notePrefix, transcript].filter(Boolean).join('\n') ||
      '[Voice recording — click play to listen]';

    const result = createCapture({
      source: 'verbal',
      sender,
      content,
      mediaPath,
      mediaType: 'voice',
      transcript,
    });
    return c.json(result, 201);
  });

  api.patch('/captures/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON.' }, 400);
    const updated = updateCapture(id, body);
    if (!updated) return c.json({ error: 'Capture not found.' }, 404);
    return c.json({ capture: updated });
  });

  api.post('/captures/:id/to-task', async (c) => {
    const id = Number(c.req.param('id'));
    const cap = getCaptureById(id);
    if (!cap) return c.json({ error: 'Capture not found.' }, 404);

    const body = await c.req.json().catch(() => ({}));
    const rawText = (cap.transcript || cap.content).trim();
    const firstLine = rawText.split('\n')[0].slice(0, 120);
    const title = typeof body?.title === 'string' && body.title.trim() ? body.title.trim() : firstLine;

    const sourceNames: Record<CaptureSource, string> = {
      telegram: 'Telegram',
      notion: 'Notion',
      verbal: 'Verbal',
      manual: 'Manual',
      mcp: 'MCP',
    };
    const label = cap.sender ? `${sourceNames[cap.source]} (${cap.sender})` : sourceNames[cap.source];

    const task = createTask({
      title,
      description: rawText,
      priority: body?.priority ?? 'medium',
      dueAt: body?.dueAt ?? null,
      tags: Array.isArray(body?.tags) ? body.tags : [],
      sourceSummary: label,
      sourceLinks: [
        {
          label,
          url: cap.sourceUrl ?? undefined,
          source: cap.source,
          captureId: cap.id,
          excerpt: rawText.slice(0, 140),
        },
      ],
      captureIds: [cap.id],
    });
    setCapturesStatus([cap.id], 'processed');

    return c.json({ task }, 201);
  });

  api.delete('/captures/:id', (c) => {
    const id = Number(c.req.param('id'));
    const ok = deleteCapture(id);
    if (!ok) return c.json({ error: 'Capture not found.' }, 404);
    return c.json({ deleted: true });
  });

  // ---- PROPOSALS & AI TRIAGE ----
  api.get('/proposals', (c) => {
    const status = (c.req.query('status') || 'pending') as ProposalStatus | 'all';
    return c.json({ proposals: listProposals(status) });
  });

  api.post('/proposals', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.title !== 'string' || !body.title.trim()) {
      return c.json({ error: 'Proposal title cannot be empty.' }, 400);
    }
    const proposal = createProposal(body);
    return c.json({ proposal }, 201);
  });

  api.patch('/proposals/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON.' }, 400);
    const updated = updateProposal(id, body);
    if (!updated) return c.json({ error: 'Proposal not found.' }, 404);
    return c.json({ proposal: updated });
  });

  api.post('/proposals/:id/approve', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => undefined);
    const res = approveProposal(id, body && Object.keys(body).length ? body : undefined);
    if (!res) return c.json({ error: 'Pending proposal not found.' }, 404);
    return c.json(res);
  });

  api.post('/proposals/approve-all', (c) => {
    const pending = listProposals('pending');
    const tasks = [];
    for (const p of pending) {
      const res = approveProposal(p.id);
      if (res) tasks.push(res.task);
    }
    return c.json({ approvedCount: tasks.length, tasks });
  });

  api.post('/proposals/:id/dismiss', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => ({}));
    const res = dismissProposal(id, Boolean(body?.archiveCaptures));
    if (!res) return c.json({ error: 'Proposal not found.' }, 404);
    return c.json({ proposal: res });
  });

  api.post('/ai/triage', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await runAiTriage({
        captureIds: Array.isArray(body?.captureIds) ? body.captureIds : undefined,
        autoApprove: typeof body?.autoApprove === 'boolean' ? body.autoApprove : undefined,
      });
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'AI triage failed.' },
        400
      );
    }
  });

  api.post('/ai/test', async (c) => {
    const res = await testAiConnection();
    return c.json(res, res.ok ? 200 : 400);
  });

  // ---- TASKS ----
  api.get('/tasks', (c) => {
    const view = c.req.query('view') as 'today' | 'overdue' | 'upcoming' | 'all' | undefined;
    const status = (c.req.query('status') || 'all') as TaskStatus | 'open' | 'all';
    const priority = (c.req.query('priority') || 'all') as TaskPriority | 'all';
    const tag = c.req.query('tag') || undefined;
    const source = c.req.query('source') || undefined;
    const search = c.req.query('search') || undefined;

    return c.json({
      tasks: listTasks({ view, status, priority, tag, source, search }),
    });
  });

  api.get('/tasks/:id', (c) => {
    const id = Number(c.req.param('id'));
    const task = getTaskById(id, true);
    if (!task) return c.json({ error: 'Task not found.' }, 404);
    return c.json({ task });
  });

  api.post('/tasks', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.title !== 'string' || !body.title.trim()) {
      return c.json({ error: 'Task title cannot be empty.' }, 400);
    }
    const task = createTask(body);
    return c.json({ task }, 201);
  });

  api.patch('/tasks/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const body = await c.req.json().catch(() => null);
    if (!body) return c.json({ error: 'Invalid JSON.' }, 400);
    const task = updateTask(id, body);
    if (!task) return c.json({ error: 'Task not found.' }, 404);
    return c.json({ task });
  });

  api.delete('/tasks/:id', (c) => {
    const id = Number(c.req.param('id'));
    const ok = deleteTask(id);
    if (!ok) return c.json({ error: 'Task not found.' }, 404);
    return c.json({ deleted: true });
  });

  // ---- INTEGRATIONS ----
  api.post('/integrations/telegram/start', async (c) => {
    const state = await startTelegramBot();
    return c.json(state, state.running ? 200 : 400);
  });

  api.post('/integrations/telegram/stop', async (c) => {
    const state = await stopTelegramBot();
    return c.json(state);
  });

  api.post('/integrations/telegram/send-brief', async (c) => {
    const res = await sendDailyBriefToTelegram();
    return c.json(res, res.error ? 400 : 200);
  });

  api.post('/integrations/notion/sync', async (c) => {
    try {
      const res = await syncNotionDatabases();
      return c.json(res);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/integrations/notion/test', async (c) => {
    const res = await testNotionConnection();
    return c.json(res, res.ok ? 200 : 400);
  });

  // ---- SETTINGS ----
  api.get('/settings', (c) => {
    return c.json({ settings: getPublicSettings(getTelegramBotState()) });
  });

  api.put('/settings', async (c) => {
    const body = (await c.req.json().catch(() => null)) as AppSettingsUpdate | null;
    if (!body) return c.json({ error: 'Invalid JSON.' }, 400);

    const prevToken = getInternalSettings().telegramBotToken;
    const next = updateSettings(body);

    // Automatically start/restart Telegram bot if token changed
    if (next.telegramBotToken !== prevToken) {
      if (next.telegramBotToken.trim()) {
        await startTelegramBot();
      } else {
        await stopTelegramBot();
      }
    }

    return c.json({ settings: getPublicSettings(getTelegramBotState()) });
  });

  // ---- LOCAL AGENT CLI DAEMON (PASEO-STYLE) ----
  api.get('/agents/providers', async (c) => {
    const refresh = c.req.query('refresh') === '1';
    const providers = await discoverAgentProviders(refresh);
    return c.json({ providers });
  });

  api.get('/agents/preferences', (c) => {
    return c.json({ preferences: getAgentPreferences() });
  });

  api.put('/agents/preferences', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON.' }, 400);
    }
    const preferences = updateAgentPreferences({
      provider: body.provider,
      model: body.model,
      effort: body.effort,
      accessMode: body.accessMode,
      fastMode: body.fastMode,
      providerPreferences: body.providerPreferences,
    });
    return c.json({ preferences });
  });

  api.get('/agents/sessions', (c) => {
    const limit = Number(c.req.query('limit') || 50);
    return c.json({ sessions: listAgentSessions(limit) });
  });

  api.post('/agents/sessions', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const session = createAgentSession({
      title: typeof body?.title === 'string' ? body.title : undefined,
      provider: body?.provider,
      model: typeof body?.model === 'string' ? body.model : null,
      cwd: typeof body?.cwd === 'string' ? body.cwd : undefined,
    });

    if (typeof body?.prompt === 'string' && body.prompt.trim()) {
      try {
        const running = await runAgentPrompt(session.id, body.prompt, {
          port,
          providerOverride: body?.provider,
          modelOverride: body?.model !== undefined ? body.model : undefined,
          effort: body?.effort,
          accessMode: body?.accessMode,
          attachTasksContext: body?.attachTasksContext !== false,
        });
        return c.json({ session: getAgentSession(running.id, true) }, 201);
      } catch (err) {
        return c.json(
          {
            session: getAgentSession(session.id, true),
            error: err instanceof Error ? err.message : String(err),
          },
          400
        );
      }
    }

    return c.json({ session }, 201);
  });

  api.get('/agents/sessions/:id', (c) => {
    const session = getAgentSession(c.req.param('id'), true);
    if (!session) return c.json({ error: 'Agent session not found.' }, 404);
    return c.json({ session });
  });

  api.patch('/agents/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON.' }, 400);
    }
    const updated = updateAgentSessionConfig(id, {
      provider: body.provider,
      model: body.model,
    });
    if (!updated) return c.json({ error: 'Agent session not found.' }, 404);
    return c.json({ session: getAgentSession(updated.id, true) });
  });

  api.post('/agents/sessions/:id/prompt', async (c) => {
    const id = c.req.param('id');
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return c.json({ error: 'Prompt cannot be empty.' }, 400);
    }
    try {
      const updated = await runAgentPrompt(id, body.prompt, {
        port,
        providerOverride: body.provider,
        modelOverride: body.model !== undefined ? body.model : undefined,
        effort: body.effort,
        accessMode: body.accessMode,
        attachTasksContext: body.attachTasksContext !== false,
        carryContext: Boolean(body.carryContext),
      });
      return c.json({ session: getAgentSession(updated.id, true) });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/agents/sessions/:id/stop', (c) => {
    const session = stopAgentSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Agent session not found.' }, 404);
    return c.json({ session: getAgentSession(session.id, true) });
  });

  api.delete('/agents/sessions/:id', (c) => {
    const ok = deleteAgentSession(c.req.param('id'));
    if (!ok) return c.json({ error: 'Agent session not found.' }, 404);
    return c.json({ deleted: true });
  });

  api.get('/agents/sessions/:id/stream', (c) => {
    const id = c.req.param('id');
    const session = getAgentSession(id, false);
    if (!session) return c.json({ error: 'Agent session not found.' }, 404);

    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'ready',
        data: JSON.stringify({ session }),
      });

      const unsubscribe = subscribeAgentSession(id, (packet) => {
        stream
          .writeSSE({
            event: packet.kind,
            data: JSON.stringify(packet),
          })
          .catch(() => {});
      });

      const heartbeat = setInterval(() => {
        stream.writeSSE({ event: 'ping', data: '{}' }).catch(() => {});
      }, 15_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(heartbeat);
          unsubscribe();
          resolve();
        });
      });
    });
  });

  // ---- UNIFIED MCP REGISTRY & MANAGED INSTALLERS (TelegramMCP, NotionMCP, JSON) ----
  api.get('/mcp/registry', (c) => {
    return c.json({ registry: getMcpRegistrySnapshot() });
  });

  api.put('/mcp/registry/json', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.rawJson !== 'string') {
      return c.json({ error: 'rawJson string is required.' }, 400);
    }
    try {
      saveMcpRegistryRawJson(body.rawJson);
      syncTelegramEventListener();
      return c.json({ registry: getMcpRegistrySnapshot() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.patch('/mcp/registry/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.enabled !== 'boolean') {
      return c.json({ error: 'enabled boolean is required.' }, 400);
    }
    try {
      toggleMcpServer(c.req.param('id'), body.enabled);
      syncTelegramEventListener();
      return c.json({ registry: getMcpRegistrySnapshot() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404);
    }
  });

  api.delete('/mcp/registry/:id', (c) => {
    removeMcpServer(c.req.param('id'));
    syncTelegramEventListener();
    return c.json({ registry: getMcpRegistrySnapshot() });
  });

  api.post('/mcp/telegram/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const res = await installTelegramMcp({
        importExistingEnv: body?.importExistingEnv !== false,
      });
      syncTelegramEventListener();
      return c.json({ ...res, registry: getMcpRegistrySnapshot() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/mcp/telegram/credentials', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON.' }, 400);
    }
    saveTelegramMcpCredentials({
      apiId: typeof body.apiId === 'string' ? body.apiId : undefined,
      apiHash: typeof body.apiHash === 'string' ? body.apiHash : undefined,
      sessionString: typeof body.sessionString === 'string' ? body.sessionString : undefined,
    });
    syncTelegramEventListener();
    return c.json({ registry: getMcpRegistrySnapshot() });
  });

  api.post('/mcp/telegram/test', async (c) => {
    const res = await testTelegramMcp();
    syncTelegramEventListener();
    return c.json({ ...res, registry: getMcpRegistrySnapshot() }, res.ok ? 200 : 400);
  });

  api.post('/mcp/telegram/logout', (c) => {
    logoutTelegramMcp();
    syncTelegramEventListener();
    return c.json({ registry: getMcpRegistrySnapshot() });
  });

  api.post('/mcp/telegram/login/qr/start', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const state = await startTelegramQrLogin({
        apiId: typeof body?.apiId === 'string' ? body.apiId : undefined,
        apiHash: typeof body?.apiHash === 'string' ? body.apiHash : undefined,
      });
      return c.json({ qr: state, registry: getMcpRegistrySnapshot() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.get('/mcp/telegram/login/qr/status', (c) => {
    const qr = getTelegramQrLoginState();
    if (qr.status === 'success') syncTelegramEventListener();
    return c.json({ qr, registry: getMcpRegistrySnapshot() });
  });

  api.post('/mcp/telegram/login/qr/password', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.password !== 'string') {
      return c.json({ error: 'Password is required.' }, 400);
    }
    const submitted = submitTelegram2faPassword(body.password);
    return c.json({ submitted, qr: getTelegramQrLoginState() });
  });

  api.post('/mcp/telegram/login/qr/cancel', (c) => {
    cancelTelegramQrLogin();
    return c.json({ qr: getTelegramQrLoginState() });
  });

  api.post('/mcp/notion/oauth/start', async (c) => {
    try {
      const result = await startNotionOAuth(port);
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.get('/mcp/notion/oauth/callback', async (c) => {
    const code = c.req.query('code') || undefined;
    const state = c.req.query('state') || undefined;
    const error = c.req.query('error') || undefined;
    const errorDescription = c.req.query('error_description') || undefined;

    const result = await completeNotionOAuthCallback({
      code,
      state,
      error,
      errorDescription,
    });

    const payloadJson = JSON.stringify({
      type: 'my-tasks-notion-oauth',
      ok: result.ok,
      message: result.message,
      accountLabel: result.accountLabel ?? null,
    }).replace(/</g, '\\u003c');

    const safeTitle = result.ok ? 'NotionMCP Connected' : 'NotionMCP OAuth Failed';
    const safeMsg = result.message
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0d1117; color: #e6edf3; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    .card { max-width: 420px; padding: 24px 28px; border-radius: 16px; border: 1px solid rgba(255,255,255,.12); background: rgba(22,27,34,.92); text-align: center; }
    .dot { width: 10px; height: 10px; border-radius: 999px; display: inline-block; margin-right: 8px; background: ${result.ok ? '#34d399' : '#f87171'}; }
    h1 { font-size: 16px; margin: 0 0 10px; font-weight: 600; }
    p { font-size: 13px; color: #9ca3af; margin: 0 0 16px; line-height: 1.5; }
    button { background: #fff; color: #0d1117; border: 0; border-radius: 10px; padding: 8px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1><span class="dot"></span>${safeTitle}</h1>
    <p>${safeMsg}</p>
    <button onclick="window.close()">Close window</button>
  </div>
  <script>
    try {
      if (window.opener) {
        window.opener.postMessage(${payloadJson}, '*');
      }
    } catch {}
    setTimeout(function () { window.close(); }, ${result.ok ? 900 : 3500});
  </script>
</body>
</html>`;

    return c.html(html, result.ok ? 200 : 400);
  });

  api.post('/mcp/notion/logout', (c) => {
    logoutNotionMcp();
    return c.json({ registry: getMcpRegistrySnapshot() });
  });

  api.post('/mcp/notion/install', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const res = await installNotionMcp({
        notionToken: typeof body?.notionToken === 'string' ? body.notionToken : undefined,
      });
      return c.json({ ...res, registry: getMcpRegistrySnapshot() });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/mcp/notion/test', async (c) => {
    const res = await testNotionMcp();
    return c.json({ ...res, registry: getMcpRegistrySnapshot() }, res.ok ? 200 : 400);
  });

  // ---- AI TASK AGENTS (Scheduled & Event-Driven MCP Automations) ----
  api.get('/task-agents', (c) => {
    const agents = listTaskAgents();
    const runs = listTaskAgentRuns(undefined, 30);
    const tgAgent = agents.find((a) => a.template === 'telegram');
    const integrations = getTaskAgentIntegrationsStatus(tgAgent?.config.telegramToolPath);
    const registry = getMcpRegistrySnapshot();
    return c.json({ agents, runs, integrations, registry });
  });

  api.post('/task-agents/analyze', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return c.json({ error: 'Prompt cannot be empty.' }, 400);
    }
    const preflight = analyzeWorkerPrompt(body.prompt.trim(), {
      enabledMcpIds: Array.isArray(body.enabledMcpIds) ? body.enabledMcpIds : undefined,
      provider: body.provider,
      model: body.model,
    });
    return c.json({ preflight });
  });

  api.get('/task-agents/integrations/status', (c) => {
    const toolPath = c.req.query('telegramToolPath') || undefined;
    return c.json({ integrations: getTaskAgentIntegrationsStatus(toolPath) });
  });

  api.post('/task-agents/telegram-user/test', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const toolPath = typeof body?.telegramToolPath === 'string' ? body.telegramToolPath : undefined;
    const result = await testTelegramUserMcpLogin(toolPath);
    return c.json(result, result.ok ? 200 : 400);
  });

  api.post('/task-agents/from-prompt', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body.prompt !== 'string' || !body.prompt.trim()) {
      return c.json({ error: 'Prompt cannot be empty.' }, 400);
    }
    try {
      const result = await deployWorkerFromPrompt({
        prompt: body.prompt.trim(),
        enabledMcpIds: Array.isArray(body.enabledMcpIds) ? body.enabledMcpIds : undefined,
        provider: body.provider,
        model: body.model !== undefined ? body.model : undefined,
        runImmediately: body.runImmediately !== false,
        skipQuestions: Boolean(body.skipQuestions),
        port,
      });
      if (!result.ok) {
        return c.json(result, 422);
      }
      return c.json(result, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/task-agents', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON.' }, 400);
    }
    const agent = createTaskAgent({
      name: typeof body.name === 'string' ? body.name : 'New AI Task Agent',
      template: body.template,
      description: body.description,
      enabled: body.enabled,
      triggerMode: body.triggerMode,
      scheduleIntervalMin: body.scheduleIntervalMin,
      scheduleCron: body.scheduleCron,
      eventSource: body.eventSource,
      provider: body.provider,
      model: body.model,
      mcpServers: body.mcpServers,
      config: body.config,
      steps: body.steps,
    });
    return c.json({ agent }, 201);
  });

  api.get('/task-agents/:id', (c) => {
    const agent = getTaskAgent(c.req.param('id'));
    if (!agent) return c.json({ error: 'Task Agent not found.' }, 404);
    const runs = listTaskAgentRuns(agent.id, 15);
    return c.json({ agent, runs });
  });

  api.patch('/task-agents/:id', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON.' }, 400);
    }
    let patch: Record<string, unknown> = body as Record<string, unknown>;
    if (body.replanFromPrompt && typeof body.prompt === 'string' && body.prompt.trim()) {
      const plan = planWorkerFromPrompt(body.prompt.trim(), {
        enabledMcpIds: Array.isArray(body.enabledMcpIds) ? body.enabledMcpIds : undefined,
        provider: body.provider,
        model: body.model,
      });
      patch = {
        ...plan,
        ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
        ...(body.provider !== undefined ? { provider: body.provider } : {}),
        ...(body.model !== undefined ? { model: body.model } : {}),
      };
    }
    const updated = updateTaskAgent(c.req.param('id'), patch);
    if (!updated) return c.json({ error: 'Task Agent not found.' }, 404);
    return c.json({ agent: updated });
  });

  api.delete('/task-agents/:id', (c) => {
    const ok = deleteTaskAgent(c.req.param('id'));
    if (!ok) return c.json({ error: 'Task Agent not found.' }, 404);
    return c.json({ deleted: true });
  });

  api.post('/task-agents/:id/run', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await runTaskAgent(c.req.param('id'), {
        port,
        triggerType: body?.triggerType === 'event' ? 'event' : 'manual',
        eventPayload: body?.eventPayload && typeof body.eventPayload === 'object' ? body.eventPayload : undefined,
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/task-agents/:id/trigger', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    try {
      const result = await runTaskAgent(c.req.param('id'), {
        port,
        triggerType: 'event',
        eventPayload: body && typeof body === 'object' ? (body as Record<string, unknown>) : undefined,
      });
      return c.json(result);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  return api;
}
