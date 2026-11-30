import type {
  AgentAccessMode,
  AgentCreatePreferences,
  AgentEffortLevel,
  AgentProviderId,
  AgentProviderInfo,
  AgentSession,
  AppSettingsPublic,
  AppSettingsUpdate,
  Capture,
  CaptureSource,
  CaptureStatus,
  DailyBrief,
  IntegrationStatus,
  McpManagedStatus,
  McpRegistrySnapshot,
  NewsCategory,
  NewsFeedSource,
  NewsItem,
  Proposal,
  ProposalStatus,
  Task,
  TaskAgent,
  TaskAgentIntegrationsStatus,
  TaskAgentRun,
  TaskPriority,
  TaskStatus,
  TelegramQrLoginState,
  WorkerPreflightResult,
} from '../../shared/types';
import { resolveApiUrl } from '../src/lib/daemon';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const fullUrl = resolveApiUrl(url);
  const res = await fetch(fullUrl, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { error?: string; message?: string }).error ||
        (data as { message?: string }).message ||
        `Request failed (${res.status})`
    );
  }
  return data as T;
}

export const api = {
  health: () => requestJson<{ ok: boolean; time: string }>('/api/health'),
  getBrief: () => requestJson<DailyBrief>('/api/brief'),
  getStatus: () => requestJson<IntegrationStatus>('/api/status'),

  // Captures
  listCaptures: (params?: { status?: CaptureStatus | 'all'; source?: CaptureSource | 'all' }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.source) q.set('source', params.source);
    return requestJson<{ captures: Capture[] }>(`/api/captures?${q.toString()}`);
  },
  createCapture: (body: {
    source: CaptureSource;
    content: string;
    sender?: string;
    sourceUrl?: string;
  }) =>
    requestJson<{ capture: Capture; created: boolean }>('/api/captures', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  uploadAudioCapture: (blob: Blob, sender?: string, content?: string) => {
    const fd = new FormData();
    fd.append('audio', blob, 'voice-note.webm');
    if (sender) fd.append('sender', sender);
    if (content) fd.append('content', content);
    return requestJson<{ capture: Capture; created: boolean }>('/api/captures/upload-audio', {
      method: 'POST',
      body: fd,
    });
  },
  updateCapture: (id: number, patch: Partial<Capture>) =>
    requestJson<{ capture: Capture }>(`/api/captures/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  captureToTask: (id: number, body?: { title?: string; priority?: TaskPriority; dueAt?: string | null }) =>
    requestJson<{ task: Task }>(`/api/captures/${id}/to-task`, {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  deleteCapture: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/captures/${id}`, { method: 'DELETE' }),

  // Proposals & AI Triage
  listProposals: (status: ProposalStatus | 'all' = 'pending') =>
    requestJson<{ proposals: Proposal[] }>(`/api/proposals?status=${status}`),
  updateProposal: (id: number, patch: Partial<Proposal>) =>
    requestJson<{ proposal: Proposal }>(`/api/proposals/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  approveProposal: (id: number, overrides?: Partial<Proposal>) =>
    requestJson<{ proposal: Proposal; task: Task }>(`/api/proposals/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(overrides ?? {}),
    }),
  approveAllProposals: () =>
    requestJson<{ approvedCount: number; tasks: Task[] }>('/api/proposals/approve-all', {
      method: 'POST',
    }),
  dismissProposal: (id: number, archiveCaptures = false) =>
    requestJson<{ proposal: Proposal }>(`/api/proposals/${id}/dismiss`, {
      method: 'POST',
      body: JSON.stringify({ archiveCaptures }),
    }),
  runAiTriage: (captureIds?: number[]) =>
    requestJson<{
      proposals: Proposal[];
      autoApprovedTasks: Task[];
      ignoredCaptureIds: number[];
      summary: string;
    }>('/api/ai/triage', {
      method: 'POST',
      body: JSON.stringify(captureIds?.length ? { captureIds } : {}),
    }),
  testAi: () =>
    requestJson<{ ok: boolean; provider: string; model: string; message: string }>('/api/ai/test', {
      method: 'POST',
    }),

  // Tasks
  listTasks: (params?: {
    view?: 'today' | 'overdue' | 'upcoming' | 'all';
    status?: TaskStatus | 'open' | 'all';
    priority?: TaskPriority | 'all';
    source?: string;
    search?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.view) q.set('view', params.view);
    if (params?.status) q.set('status', params.status);
    if (params?.priority) q.set('priority', params.priority);
    if (params?.source) q.set('source', params.source);
    if (params?.search) q.set('search', params.search);
    return requestJson<{ tasks: Task[] }>(`/api/tasks?${q.toString()}`);
  },
  getTask: (id: number) => requestJson<{ task: Task }>(`/api/tasks/${id}`),
  createTask: (body: {
    title: string;
    description?: string;
    status?: TaskStatus;
    priority?: TaskPriority;
    dueAt?: string | null;
    tags?: string[];
    subtasks?: string[];
    sourceSummary?: string;
  }) =>
    requestJson<{ task: Task }>('/api/tasks', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateTask: (id: number, patch: Partial<Task>) =>
    requestJson<{ task: Task }>(`/api/tasks/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteTask: (id: number) =>
    requestJson<{ deleted: boolean }>(`/api/tasks/${id}`, { method: 'DELETE' }),

  // Integrations
  startTelegram: () =>
    requestJson<{ running: boolean; username: string | null; error: string | null }>(
      '/api/integrations/telegram/start',
      { method: 'POST' }
    ),
  stopTelegram: () =>
    requestJson<{ running: boolean; username: string | null; error: string | null }>(
      '/api/integrations/telegram/stop',
      { method: 'POST' }
    ),
  sendTelegramBrief: () =>
    requestJson<{ sentCount: number; error?: string }>('/api/integrations/telegram/send-brief', {
      method: 'POST',
    }),
  syncNotion: () =>
    requestJson<{
      syncedDatabases: number;
      scannedPages: number;
      createdCaptures: Capture[];
      skippedDuplicates: number;
      errors: string[];
    }>('/api/integrations/notion/sync', { method: 'POST' }),
  testNotion: () =>
    requestJson<{ ok: boolean; message: string }>('/api/integrations/notion/test', {
      method: 'POST',
    }),

  // Settings
  getSettings: () => requestJson<{ settings: AppSettingsPublic }>('/api/settings'),
  saveSettings: (patch: AppSettingsUpdate) =>
    requestJson<{ settings: AppSettingsPublic }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  // Local Agent CLI Daemon (Paseo-style)
  listAgentProviders: (refresh = false) =>
    requestJson<{ providers: AgentProviderInfo[] }>(
      `/api/agents/providers${refresh ? '?refresh=1' : ''}`
    ),
  getAgentPreferences: () =>
    requestJson<{ preferences: AgentCreatePreferences }>('/api/agents/preferences'),
  saveAgentPreferences: (patch: {
    provider?: AgentProviderId;
    model?: string | null;
    effort?: AgentEffortLevel;
    accessMode?: AgentAccessMode;
    fastMode?: boolean;
    providerPreferences?: AgentCreatePreferences['providerPreferences'];
  }) =>
    requestJson<{ preferences: AgentCreatePreferences }>('/api/agents/preferences', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  listAgentSessions: (limit = 40) =>
    requestJson<{ sessions: AgentSession[] }>(`/api/agents/sessions?limit=${limit}`),
  createAgentSession: (body?: {
    title?: string;
    provider?: AgentProviderId;
    model?: string | null;
    effort?: AgentEffortLevel;
    accessMode?: AgentAccessMode;
    cwd?: string;
    prompt?: string;
    attachTasksContext?: boolean;
  }) =>
    requestJson<{ session: AgentSession; error?: string }>('/api/agents/sessions', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),
  getAgentSession: (id: string) =>
    requestJson<{ session: AgentSession }>(`/api/agents/sessions/${encodeURIComponent(id)}`),
  updateAgentSession: (
    id: string,
    patch: { provider?: AgentProviderId; model?: string | null }
  ) =>
    requestJson<{ session: AgentSession }>(`/api/agents/sessions/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  sendAgentPrompt: (
    id: string,
    prompt: string,
    opts?: {
      provider?: AgentProviderId;
      model?: string | null;
      effort?: AgentEffortLevel;
      accessMode?: AgentAccessMode;
      attachTasksContext?: boolean;
      carryContext?: boolean;
    }
  ) =>
    requestJson<{ session: AgentSession }>(`/api/agents/sessions/${encodeURIComponent(id)}/prompt`, {
      method: 'POST',
      body: JSON.stringify({ prompt, ...opts }),
    }),
  stopAgentSession: (id: string) =>
    requestJson<{ session: AgentSession }>(`/api/agents/sessions/${encodeURIComponent(id)}/stop`, {
      method: 'POST',
    }),
  deleteAgentSession: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/agents/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getAgentStreamUrl: (id: string) => resolveApiUrl(`/api/agents/sessions/${encodeURIComponent(id)}/stream`),

  // News & Favicons
  getNews: (category: NewsCategory = 'all', refresh = false) =>
    requestJson<{ items: NewsItem[]; updatedAt: string; sources?: NewsFeedSource[] }>(
      `/api/news?category=${category}&limit=14${refresh ? '&refresh=1' : ''}`
    ),
  listNewsSources: () => requestJson<{ sources: NewsFeedSource[] }>('/api/news/sources'),
  addNewsSource: (body: { name: string; url: string; category: Exclude<NewsCategory, 'all'> }) =>
    requestJson<{ sources: NewsFeedSource[] }>('/api/news/sources', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  toggleNewsSource: (id: string, enabled: boolean) =>
    requestJson<{ sources: NewsFeedSource[] }>(`/api/news/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  deleteNewsSource: (id: string) =>
    requestJson<{ sources: NewsFeedSource[] }>(`/api/news/sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getNewsImageUrl: (imageUrl: string) =>
    resolveApiUrl(`/api/news/image?url=${encodeURIComponent(imageUrl)}`),
  getFaviconUrl: (siteUrl: string) =>
    resolveApiUrl(`/api/favicon?url=${encodeURIComponent(siteUrl)}`),

  // Unified MCP Registry & Managed Installers (TelegramMCP, NotionMCP, JSON)
  getMcpRegistry: () => requestJson<{ registry: McpRegistrySnapshot }>('/api/mcp/registry'),
  saveMcpRegistryJson: (rawJson: string) =>
    requestJson<{ registry: McpRegistrySnapshot }>('/api/mcp/registry/json', {
      method: 'PUT',
      body: JSON.stringify({ rawJson }),
    }),
  toggleMcpServer: (id: string, enabled: boolean) =>
    requestJson<{ registry: McpRegistrySnapshot }>(`/api/mcp/registry/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    }),
  removeMcpServer: (id: string) =>
    requestJson<{ registry: McpRegistrySnapshot }>(`/api/mcp/registry/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  installTelegramMcp: (importExistingEnv = true) =>
    requestJson<{ status: McpManagedStatus; message: string; registry: McpRegistrySnapshot }>(
      '/api/mcp/telegram/install',
      { method: 'POST', body: JSON.stringify({ importExistingEnv }) }
    ),
  saveTelegramMcpCredentials: (body: { apiId?: string; apiHash?: string; sessionString?: string }) =>
    requestJson<{ registry: McpRegistrySnapshot }>('/api/mcp/telegram/credentials', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  testTelegramMcp: () =>
    requestJson<{ ok: boolean; accountLabel?: string; message: string; registry: McpRegistrySnapshot }>(
      '/api/mcp/telegram/test',
      { method: 'POST' }
    ),
  logoutTelegramMcp: () =>
    requestJson<{ registry: McpRegistrySnapshot }>('/api/mcp/telegram/logout', { method: 'POST' }),
  startTelegramQrLogin: (body?: { apiId?: string; apiHash?: string }) =>
    requestJson<{ qr: TelegramQrLoginState; registry: McpRegistrySnapshot }>(
      '/api/mcp/telegram/login/qr/start',
      { method: 'POST', body: JSON.stringify(body ?? {}) }
    ),
  getTelegramQrLoginStatus: () =>
    requestJson<{ qr: TelegramQrLoginState; registry: McpRegistrySnapshot }>(
      '/api/mcp/telegram/login/qr/status'
    ),
  submitTelegram2faPassword: (password: string) =>
    requestJson<{ submitted: boolean; qr: TelegramQrLoginState }>(
      '/api/mcp/telegram/login/qr/password',
      { method: 'POST', body: JSON.stringify({ password }) }
    ),
  cancelTelegramQrLogin: () =>
    requestJson<{ qr: TelegramQrLoginState }>('/api/mcp/telegram/login/qr/cancel', {
      method: 'POST',
    }),
  startNotionOAuth: () =>
    requestJson<{ authorizeUrl: string; state: string }>('/api/mcp/notion/oauth/start', {
      method: 'POST',
    }),
  logoutNotionMcp: () =>
    requestJson<{ registry: McpRegistrySnapshot }>('/api/mcp/notion/logout', {
      method: 'POST',
    }),
  installNotionMcp: (notionToken?: string) =>
    requestJson<{ status: McpManagedStatus; message: string; registry: McpRegistrySnapshot }>(
      '/api/mcp/notion/install',
      { method: 'POST', body: JSON.stringify({ notionToken }) }
    ),
  testNotionMcp: () =>
    requestJson<{ ok: boolean; accountLabel?: string; message: string; registry: McpRegistrySnapshot }>(
      '/api/mcp/notion/test',
      { method: 'POST' }
    ),

  // AI Task Agents (Scheduled & Event-Driven MCP Automations)
  listTaskAgents: () =>
    requestJson<{
      agents: TaskAgent[];
      runs: TaskAgentRun[];
      integrations: TaskAgentIntegrationsStatus;
      registry: McpRegistrySnapshot;
    }>('/api/task-agents'),
  analyzeWorkerPrompt: (body: {
    prompt: string;
    enabledMcpIds?: string[];
    provider?: AgentProviderId;
    model?: string | null;
  }) =>
    requestJson<{ preflight: WorkerPreflightResult }>('/api/task-agents/analyze', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createTaskAgent: (body: Partial<TaskAgent> & { name: string }) =>
    requestJson<{ agent: TaskAgent }>('/api/task-agents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deployWorkerFromPrompt: async (body: {
    prompt: string;
    enabledMcpIds?: string[];
    provider?: AgentProviderId;
    model?: string | null;
    runImmediately?: boolean;
    skipQuestions?: boolean;
  }): Promise<
    | { ok: true; agent: TaskAgent; run?: TaskAgentRun; sessionId?: string }
    | { ok: false; preflight: WorkerPreflightResult }
  > => {
    const fullUrl = resolveApiUrl('/api/task-agents/from-prompt');
    const res = await fetch(fullUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 422 && (data as { preflight?: WorkerPreflightResult }).preflight) {
      return data as { ok: false; preflight: WorkerPreflightResult };
    }
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
    }
    return data as { ok: true; agent: TaskAgent; run?: TaskAgentRun; sessionId?: string };
  },
  updateTaskAgent: (
    id: string,
    patch: Partial<TaskAgent> & { replanFromPrompt?: boolean; prompt?: string; enabledMcpIds?: string[] }
  ) =>
    requestJson<{ agent: TaskAgent }>(`/api/task-agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteTaskAgent: (id: string) =>
    requestJson<{ deleted: boolean }>(`/api/task-agents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  runTaskAgent: (
    id: string,
    opts?: { triggerType?: 'manual' | 'event'; eventPayload?: Record<string, unknown> }
  ) =>
    requestJson<{ agent: TaskAgent; run: TaskAgentRun; sessionId: string }>(
      `/api/task-agents/${encodeURIComponent(id)}/run`,
      {
        method: 'POST',
        body: JSON.stringify(opts ?? {}),
      }
    ),
  testTelegramUserMcp: (telegramToolPath?: string) =>
    requestJson<{ ok: boolean; accountLabel?: string; message: string }>(
      '/api/task-agents/telegram-user/test',
      {
        method: 'POST',
        body: JSON.stringify(telegramToolPath ? { telegramToolPath } : {}),
      }
    ),
};
