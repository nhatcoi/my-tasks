export type CaptureSource = 'telegram' | 'notion' | 'verbal' | 'manual' | 'mcp';
export type CaptureStatus = 'pending' | 'proposed' | 'processed' | 'archived';
export type MediaType = 'voice' | 'audio' | 'image';

export type TaskStatus = 'todo' | 'in_progress' | 'waiting' | 'done';
export type TaskPriority = 'urgent' | 'high' | 'medium' | 'low';

export type ProposalAction = 'create' | 'merge';
export type ProposalStatus = 'pending' | 'approved' | 'dismissed';

export type AiProvider = 'gemini' | 'openai' | 'anthropic';

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface SourceLink {
  label: string;
  url?: string;
  source: CaptureSource;
  captureId?: number;
  excerpt?: string;
}

export interface Capture {
  id: number;
  source: CaptureSource;
  externalId: string | null;
  sender: string | null;
  content: string;
  sourceUrl: string | null;
  mediaPath: string | null;
  mediaType: MediaType | null;
  transcript: string | null;
  metadata: Record<string, unknown>;
  status: CaptureStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Task {
  id: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null; // ISO local datetime "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm"
  tags: string[];
  subtasks: Subtask[];
  sourceSummary: string | null;
  sourceLinks: SourceLink[];
  notes: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  linkedCaptures?: Capture[];
}

export interface Proposal {
  id: number;
  action: ProposalAction;
  targetTaskId: number | null;
  targetTaskTitle?: string | null;
  title: string;
  description: string;
  priority: TaskPriority;
  dueAt: string | null;
  tags: string[];
  subtasks: Subtask[];
  reasoning: string;
  captureIds: number[];
  captures?: Capture[];
  confidence: number;
  status: ProposalStatus;
  createdBy: 'ai' | 'mcp';
  createdAt: string;
  updatedAt: string;
}

export interface DailyBrief {
  generatedAt: string;
  timezone: string;
  todayDate: string;
  counts: {
    overdue: number;
    dueToday: number;
    inProgress: number;
    completedToday: number;
    pendingInbox: number;
    pendingProposals: number;
    totalOpen: number;
  };
  overdue: Task[];
  dueToday: Task[];
  upcomingSoon: Task[];
  inProgress: Task[];
  completedToday: Task[];
}

export interface AppSettingsPublic {
  timezone: string;
  aiProvider: AiProvider;
  geminiModel: string;
  geminiConfigured: boolean;
  geminiKeyPreview: string;
  openaiBaseUrl: string;
  openaiModel: string;
  openaiConfigured: boolean;
  openaiKeyPreview: string;
  anthropicModel: string;
  anthropicConfigured: boolean;
  anthropicKeyPreview: string;
  autoApproveProposals: boolean;
  telegramConfigured: boolean;
  telegramTokenPreview: string;
  telegramAllowedUserIds: string;
  telegramDailyBriefTime: string; // e.g. "08:30" or ""
  telegramBotRunning: boolean;
  telegramBotUsername: string | null;
  telegramBotError: string | null;
  notionConfigured: boolean;
  notionTokenPreview: string;
  notionDatabaseIds: string;
  notionLastSyncAt: string | null;
}

export interface AppSettingsUpdate {
  timezone?: string;
  aiProvider?: AiProvider;
  geminiApiKey?: string;
  geminiModel?: string;
  openaiApiKey?: string;
  openaiBaseUrl?: string;
  openaiModel?: string;
  anthropicApiKey?: string;
  anthropicModel?: string;
  autoApproveProposals?: boolean;
  telegramBotToken?: string;
  telegramAllowedUserIds?: string;
  telegramDailyBriefTime?: string;
  notionToken?: string;
  notionDatabaseIds?: string;
}

export interface IntegrationStatus {
  ai: {
    provider: AiProvider;
    configured: boolean;
    model: string;
  };
  telegram: {
    configured: boolean;
    running: boolean;
    username: string | null;
    error: string | null;
  };
  notion: {
    configured: boolean;
    databaseCount: number;
    lastSyncAt: string | null;
  };
  mcp: {
    httpUrl: string;
    stdioCommand: string;
  };
}

// ============================================================================
// Paseo-style Local Agent CLI Daemon Types
// ============================================================================

export type AgentProviderId = 'auto' | 'claude' | 'codex' | 'agy' | 'gemini' | 'opencode';
export type ConcreteAgentProviderId = Exclude<AgentProviderId, 'auto'>;

export interface AgentModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
}

export interface AgentProviderInfo {
  id: ConcreteAgentProviderId;
  name: string;
  command: string;
  binaryPath: string | null;
  installed: boolean;
  version: string | null;
  description: string;
  accentColor: string;
  defaultModel: string | null;
  models: AgentModelOption[];
}

export type AgentEffortLevel = 'low' | 'medium' | 'high' | 'xhigh';
export type AgentAccessMode = 'default' | 'auto_edit' | 'plan' | 'full_access';

export interface AgentProviderPreference {
  model?: string;
  effort?: AgentEffortLevel;
  accessMode?: AgentAccessMode;
  fastMode?: boolean;
}

export interface AgentCreatePreferences {
  provider: AgentProviderId;
  providerPreferences: Partial<Record<ConcreteAgentProviderId, AgentProviderPreference>>;
}

export type AgentSessionStatus = 'idle' | 'running' | 'completed' | 'error' | 'stopped';

export type AgentEventType =
  | 'user_message'
  | 'assistant_text'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'system'
  | 'error'
  | 'turn_complete';

export interface AgentTimelineEvent {
  id: number;
  sessionId: string;
  type: AgentEventType;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  toolStatus?: 'running' | 'completed' | 'failed';
  toolInput?: unknown;
  toolOutput?: string;
  durationMs?: number;
  provider?: ConcreteAgentProviderId;
  createdAt: string;
}

export interface AgentContextUsage {
  usedTokens: number;
  maxTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  totalCostUsd?: number;
  estimated?: boolean;
}

export interface AgentSession {
  id: string;
  title: string;
  provider: AgentProviderId;
  originProvider: ConcreteAgentProviderId | null;
  resolvedProvider: ConcreteAgentProviderId | null;
  model: string | null;
  contextUsage: AgentContextUsage | null;
  cwd: string;
  status: AgentSessionStatus;
  externalSessionId: string | null;
  requiresAttention: boolean;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  events?: AgentTimelineEvent[];
}

export interface QuickShortcut {
  id: string;
  title: string;
  url: string;
  badge?: string;
  color?: string;
}

export type NewsCategory = 'all' | 'tech' | 'vn' | 'world';

export interface NewsFeedSource {
  id: string;
  name: string;
  url: string;
  category: Exclude<NewsCategory, 'all'>;
  enabled: boolean;
  builtin?: boolean;
}

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  summary: string;
  source: string;
  sourceId?: string;
  domain?: string;
  stats?: string | null;
  category: Exclude<NewsCategory, 'all'>;
  imageUrl: string | null;
  publishedAt: string;
}

// ============================================================================
// AI Task Agent (Scheduled & Event-Driven MCP Automations)
// ============================================================================

export type TaskAgentTemplateId = 'telegram' | 'notion' | 'custom';
export type TaskAgentTriggerMode = 'schedule' | 'event' | 'manual';
export type TaskAgentEventSource =
  | 'telegram_message'
  | 'notion_mention'
  | 'inbox_capture'
  | 'webhook';
export type TaskAgentRunStatus = 'idle' | 'running' | 'success' | 'error';

export interface TaskAgentMcpConfig {
  id: string;
  label: string;
  enabled: boolean;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  cwd?: string;
  env?: Record<string, string>;
}

export interface TaskAgentSourceConfig {
  // Telegram User MCP
  telegramToolPath?: string;
  assigners?: string[]; // e.g. ['@anh_tu', '@lead_minh']
  chats?: string[]; // optional chat names / usernames / IDs
  // Notion MCP
  notionPageUrls?: string[]; // target Notion pages or database URLs/IDs
  notionWatchUsers?: string[]; // users / handles to watch when tagged or assigned
  // Task output
  outputMode?: 'task' | 'proposal';
  sourceTag?: string; // e.g. 'telegram' | 'notion'
}

export interface TaskAgent {
  id: string;
  slug: string | null;
  name: string;
  template: TaskAgentTemplateId;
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
  steps: string[]; // One editable instruction per line
  lastRunAt: string | null;
  lastRunStatus: TaskAgentRunStatus;
  lastRunSummary: string | null;
  lastSessionId: string | null;
  nextRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskAgentRun {
  id: number;
  agentId: string;
  triggerType: 'manual' | 'schedule' | 'event';
  status: 'running' | 'success' | 'error';
  sessionId: string | null;
  summary: string | null;
  eventExcerpt: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TaskAgentIntegrationsStatus {
  telegramUserMcp: {
    toolPath: string;
    installed: boolean;
    venvReady: boolean;
    uvPath: string | null;
    hasCredentials: boolean;
    loggedIn: boolean;
    listenerActive: boolean;
    listenerError: string | null;
    accountLabel: string | null;
    loginCommand: string;
  };
  notionMcp: {
    configured: boolean;
    npxAvailable: boolean;
    databaseCount: number;
    commandPreview: string;
  };
}

// ============================================================================
// Unified MCP Registry & Managed Server-Side MCP Installers
// ============================================================================

export interface McpServerEntry {
  enabled?: boolean;
  transport?: 'stdio' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  managed?: 'telegram' | 'notion';
}

export interface McpRegistryFile {
  mcpServers: Record<string, McpServerEntry>;
}

export interface McpManagedStatus {
  id: 'TelegramMCP' | 'NotionMCP';
  installed: boolean;
  enabled: boolean;
  connected: boolean;
  hasCredentials: boolean;
  authMode?: 'oauth' | 'token' | 'session';
  accountLabel: string | null;
  error: string | null;
  installDir: string;
}

export interface McpActiveServerSummary {
  id: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  connected: boolean;
  accountLabel: string | null;
  managed?: 'telegram' | 'notion';
}

export interface McpRegistrySnapshot {
  config: McpRegistryFile;
  rawJson: string;
  managed: {
    TelegramMCP: McpManagedStatus;
    NotionMCP: McpManagedStatus;
  };
  servers: McpActiveServerSummary[];
}

export interface TelegramQrLoginState {
  status: 'idle' | 'waiting_qr' | 'needs_password' | 'success' | 'error';
  qrUrl: string | null;
  qrMatrix: number[][] | null;
  accountLabel: string | null;
  error: string | null;
}

export interface WorkerPreflightQuestion {
  id: string;
  field: 'assigners' | 'notionPageUrls' | 'notionWatchUsers' | 'details';
  question: string;
  placeholder: string;
  suggestions?: string[];
}

export interface WorkerPreflightResult {
  ok: boolean;
  missingMcps: Array<{
    id: string;
    reason: string;
    managed?: 'telegram' | 'notion';
  }>;
  questions: WorkerPreflightQuestion[];
  planPreview: {
    name: string;
    template: TaskAgentTemplateId;
    triggerMode: TaskAgentTriggerMode;
    scheduleIntervalMin: number;
    eventSource: TaskAgentEventSource | null;
    requiredMcps: string[];
    targets: string[];
    notionPages: string[];
  };
}




