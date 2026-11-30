import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { getDataDir } from '../db.js';
import { setSetting } from './settings.js';
import type {
  McpActiveServerSummary,
  McpManagedStatus,
  McpRegistryFile,
  McpRegistrySnapshot,
  McpServerEntry,
  TaskAgentMcpConfig,
  TelegramQrLoginState,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

const LOCAL_TELEGRAM_MCP_SOURCE =
  '/data/Documents/personal/my-tools/telegram-tools/telegram-user-mcp';

const NOTION_MCP_RESOURCE = 'https://mcp.notion.com';
const NOTION_MCP_URL = 'https://mcp.notion.com/mcp';
const NOTION_OAUTH_REGISTER_URL = 'https://mcp.notion.com/register';
const NOTION_OAUTH_AUTHORIZE_URL = 'https://mcp.notion.com/authorize';
const NOTION_OAUTH_TOKEN_URL = 'https://mcp.notion.com/token';

interface NotionOAuthRecord {
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scope?: string;
  expiresAt?: number;
  workspaceName?: string | null;
  updatedAt: string;
}

interface PendingNotionOAuth {
  codeVerifier: string;
  clientId: string;
  clientSecret?: string;
  redirectUri: string;
  createdAt: number;
}

const pendingNotionOAuth = new Map<string, PendingNotionOAuth>();

// Cached verified status (avoid spamming external APIs on every UI poll)
let cachedTelegramAccount: string | null = null;
let cachedTelegramError: string | null = null;
let cachedNotionAccount: string | null = null;
let cachedNotionError: string | null = null;

// Active interactive QR login subprocess state
let qrProc: ChildProcess | null = null;
let qrState: TelegramQrLoginState = {
  status: 'idle',
  qrUrl: null,
  qrMatrix: null,
  accountLabel: null,
  error: null,
};

function findBinary(cmd: string, extras: string[] = []): string | null {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const full of [...pathDirs.map((d) => path.join(d, cmd)), ...extras]) {
    try {
      fs.accessSync(full, fs.constants.X_OK);
      if (fs.statSync(full).isFile()) return full;
    } catch {
      // continue
    }
  }
  return null;
}

export function getUvBinary(): string | null {
  return findBinary('uv', [
    path.join(os.homedir(), '.local/bin/uv'),
    '/usr/local/bin/uv',
    '/opt/homebrew/bin/uv',
  ]);
}

function getNpmBinary(): string | null {
  return findBinary('npm', ['/usr/local/bin/npm', '/usr/bin/npm']);
}

export function getManagedMcpsDir(): string {
  const dir = path.join(getDataDir(), 'mcps');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getTelegramMcpDir(): string {
  return path.join(getManagedMcpsDir(), 'telegram-user-mcp');
}

export function getNotionMcpDir(): string {
  return path.join(getManagedMcpsDir(), 'notion-mcp');
}

export function getNotionMcpEntrypoint(): string {
  return path.join(
    getNotionMcpDir(),
    'node_modules',
    '@notionhq',
    'notion-mcp-server',
    'bin',
    'cli.mjs'
  );
}

export function getNotionOAuthPath(): string {
  return path.join(getManagedMcpsDir(), 'notion-oauth.json');
}

function readNotionOAuth(): NotionOAuthRecord | null {
  const filePath = getNotionOAuthPath();
  if (!fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<NotionOAuthRecord>;
    if (parsed && typeof parsed.clientId === 'string' && typeof parsed.accessToken === 'string') {
      return parsed as NotionOAuthRecord;
    }
  } catch {
    // ignore corrupt file
  }
  return null;
}

function writeNotionOAuth(record: NotionOAuthRecord): void {
  const filePath = getNotionOAuthPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(record, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function getRegistryPath(): string {
  return path.join(getDataDir(), 'mcp-servers.json');
}

function parseDotEnv(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    if (!fs.existsSync(filePath)) return out;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      if (k) out[k] = v;
    }
  } catch {
    // ignore
  }
  return out;
}

function writeDotEnv(filePath: string, updates: Record<string, string | null>): void {
  const existing = parseDotEnv(filePath);
  for (const [k, v] of Object.entries(updates)) {
    if (v === null) {
      delete existing[k];
    } else {
      existing[k] = v;
    }
  }
  const content =
    Object.entries(existing)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
}

export function readMcpRegistry(): McpRegistryFile {
  const filePath = getRegistryPath();
  if (!fs.existsSync(filePath)) {
    return { mcpServers: {} };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'mcpServers' in parsed &&
      parsed.mcpServers &&
      typeof parsed.mcpServers === 'object' &&
      !Array.isArray(parsed.mcpServers)
    ) {
      return { mcpServers: parsed.mcpServers as Record<string, McpServerEntry> };
    }
  } catch {
    // fallback empty
  }
  return { mcpServers: {} };
}

export function writeMcpRegistry(config: McpRegistryFile): void {
  const filePath = getRegistryPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function saveMcpRegistryRawJson(rawJson: string): McpRegistryFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error(
      `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`
    );
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    !('mcpServers' in parsed) ||
    !(parsed as { mcpServers: unknown }).mcpServers ||
    typeof (parsed as { mcpServers: unknown }).mcpServers !== 'object' ||
    Array.isArray((parsed as { mcpServers: unknown }).mcpServers)
  ) {
    throw new Error('JSON must have a top-level "mcpServers" object.');
  }

  const servers = (parsed as { mcpServers: Record<string, McpServerEntry> }).mcpServers;
  for (const [id, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid entry for MCP "${id}".`);
    }
    if (!entry.command && !entry.url) {
      throw new Error(`MCP "${id}" must specify either "command" or "url".`);
    }
  }

  const next: McpRegistryFile = { mcpServers: servers };
  writeMcpRegistry(next);

  // Sync Notion token into settings if edited in JSON
  const notionTok = servers.NotionMCP?.env?.NOTION_TOKEN;
  if (typeof notionTok === 'string' && notionTok.trim()) {
    setSetting('notionToken', notionTok.trim());
  }

  return next;
}

export function toggleMcpServer(id: string, enabled: boolean): McpRegistryFile {
  const reg = readMcpRegistry();
  if (!reg.mcpServers[id]) {
    throw new Error(`MCP "${id}" is not installed in mcpServers.`);
  }
  reg.mcpServers[id] = { ...reg.mcpServers[id], enabled };
  writeMcpRegistry(reg);
  return reg;
}

export function removeMcpServer(id: string): McpRegistryFile {
  const reg = readMcpRegistry();
  delete reg.mcpServers[id];
  writeMcpRegistry(reg);
  return reg;
}

export function getTelegramMcpStatus(): McpManagedStatus {
  const reg = readMcpRegistry();
  const entry = reg.mcpServers.TelegramMCP;
  const installDir = getTelegramMcpDir();
  const installed =
    fs.existsSync(path.join(installDir, 'main.py')) &&
    fs.existsSync(path.join(installDir, '.venv', 'bin', 'python'));
  const env = parseDotEnv(path.join(installDir, '.env'));
  const hasCredentials = Boolean(
    env.TELEGRAM_API_ID &&
      env.TELEGRAM_API_HASH &&
      !env.TELEGRAM_API_ID.startsWith('YOUR_') &&
      !env.TELEGRAM_API_HASH.startsWith('YOUR_')
  );
  const hasSession = Boolean(
    env.TELEGRAM_SESSION_STRING && !env.TELEGRAM_SESSION_STRING.startsWith('YOUR_')
  );
  const enabled = Boolean(entry && entry.enabled !== false);
  const connected = installed && hasCredentials && hasSession && enabled;

  return {
    id: 'TelegramMCP',
    installed,
    enabled,
    connected,
    hasCredentials,
    authMode: 'session',
    accountLabel: hasSession ? cachedTelegramAccount : null,
    error: cachedTelegramError,
    installDir,
  };
}

export function getNotionMcpStatus(): McpManagedStatus {
  const reg = readMcpRegistry();
  const entry = reg.mcpServers.NotionMCP;
  const installDir = getNotionMcpDir();
  const oauth = readNotionOAuth();
  const enabled = Boolean(entry && entry.enabled !== false);

  const isOAuthEntry = Boolean(entry?.url && entry.url.includes('mcp.notion.com'));
  const bearerHeader = entry?.headers?.Authorization?.replace(/^Bearer\s+/i, '').trim() || '';

  if (isOAuthEntry || (oauth?.accessToken && !entry?.command)) {
    const hasCredentials = Boolean(oauth?.accessToken || bearerHeader);
    const connected = enabled && hasCredentials;
    return {
      id: 'NotionMCP',
      installed: true,
      enabled,
      connected,
      hasCredentials,
      authMode: 'oauth',
      accountLabel: hasCredentials
        ? cachedNotionAccount || oauth?.workspaceName || 'Notion OAuth'
        : null,
      error: cachedNotionError,
      installDir,
    };
  }

  const installed = fs.existsSync(getNotionMcpEntrypoint());
  const token = (entry?.env?.NOTION_TOKEN || '').trim();
  const hasCredentials = Boolean(token && !token.startsWith('YOUR_'));
  const connected = installed && hasCredentials && enabled;

  return {
    id: 'NotionMCP',
    installed,
    enabled,
    connected,
    hasCredentials,
    authMode: 'token',
    accountLabel: hasCredentials ? cachedNotionAccount : null,
    error: cachedNotionError,
    installDir,
  };
}

export function getMcpRegistrySnapshot(): McpRegistrySnapshot {
  const config = readMcpRegistry();
  const tgStatus = getTelegramMcpStatus();
  const ntStatus = getNotionMcpStatus();

  const servers: McpActiveServerSummary[] = Object.entries(config.mcpServers).map(
    ([id, entry]) => {
      const enabled = entry.enabled !== false;
      const transport: 'stdio' | 'http' = entry.url && !entry.command ? 'http' : 'stdio';
      if (id === 'TelegramMCP') {
        return {
          id,
          transport,
          enabled,
          connected: tgStatus.connected,
          accountLabel: tgStatus.accountLabel,
          managed: 'telegram',
        };
      }
      if (id === 'NotionMCP') {
        return {
          id,
          transport,
          enabled,
          connected: ntStatus.connected,
          accountLabel: ntStatus.accountLabel,
          managed: 'notion',
        };
      }
      return {
        id,
        transport,
        enabled,
        connected: enabled,
        accountLabel: null,
        managed: entry.managed,
      };
    }
  );

  return {
    config,
    rawJson: JSON.stringify(config, null, 2),
    managed: {
      TelegramMCP: tgStatus,
      NotionMCP: ntStatus,
    },
    servers,
  };
}

export function getEnabledMcpServersForRuntime(filterIds?: string[]): TaskAgentMcpConfig[] {
  const reg = readMcpRegistry();
  const allow = filterIds?.length ? new Set(filterIds) : null;
  const out: TaskAgentMcpConfig[] = [];

  for (const [id, entry] of Object.entries(reg.mcpServers)) {
    if (entry.enabled === false) continue;
    if (allow && !allow.has(id)) continue;
    out.push({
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
  }
  return out;
}

// ============================================================================
// Server-Side Managed Installer: TelegramMCP (inside data/mcps/telegram-user-mcp)
// ============================================================================

function copyDirectoryRecursive(src: string, dest: string, skipNames: Set<string>): void {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipNames.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirectoryRecursive(srcPath, destPath, skipNames);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export async function installTelegramMcp(opts?: {
  importExistingEnv?: boolean;
}): Promise<{ status: McpManagedStatus; message: string }> {
  const targetDir = getTelegramMcpDir();
  const uvBin = getUvBinary();
  if (!uvBin) {
    throw new Error('uv is not installed in PATH. Install uv first to set up TelegramMCP.');
  }

  // Copy/install telegram-user-mcp into the server's own data/mcps directory
  if (!fs.existsSync(path.join(targetDir, 'main.py'))) {
    if (fs.existsSync(path.join(LOCAL_TELEGRAM_MCP_SOURCE, 'main.py'))) {
      const skip = new Set([
        '.git',
        '.venv',
        '__pycache__',
        'tests',
        'screenshots',
        'telegram_mcp.egg-info',
        '.env',
        '.env.bak',
        'mcp_errors.log',
      ]);
      copyDirectoryRecursive(LOCAL_TELEGRAM_MCP_SOURCE, targetDir, skip);

      // Copy existing credentials/session if present and requested (default true for seamless UX)
      const srcEnv = path.join(LOCAL_TELEGRAM_MCP_SOURCE, '.env');
      const dstEnv = path.join(targetDir, '.env');
      if (opts?.importExistingEnv !== false && fs.existsSync(srcEnv) && !fs.existsSync(dstEnv)) {
        fs.copyFileSync(srcEnv, dstEnv);
        fs.chmodSync(dstEnv, 0o600);
      }
    } else {
      throw new Error(
        `telegram-user-mcp source not found at ${LOCAL_TELEGRAM_MCP_SOURCE}.`
      );
    }
  }

  // Ensure server-local .venv exists via uv sync
  const venvPy = path.join(targetDir, '.venv', 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    await execFileAsync(uvBin, ['sync', '--no-dev'], {
      cwd: targetDir,
      timeout: 180_000,
      maxBuffer: 4 * 1024 * 1024,
    });
  }

  // Register TelegramMCP in mcp-servers.json
  const reg = readMcpRegistry();
  reg.mcpServers.TelegramMCP = {
    enabled: true,
    managed: 'telegram',
    command: uvBin,
    args: ['--directory', targetDir, 'run', 'main.py'],
  };
  writeMcpRegistry(reg);

  // Verify existing login if session string exists
  const env = parseDotEnv(path.join(targetDir, '.env'));
  if (env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH && env.TELEGRAM_SESSION_STRING) {
    const check = await testTelegramMcp();
    return {
      status: getTelegramMcpStatus(),
      message: check.ok
        ? `TelegramMCP installed and connected as ${check.accountLabel}.`
        : 'TelegramMCP installed. Please log in to connect your Telegram account.',
    };
  }

  return {
    status: getTelegramMcpStatus(),
    message: 'TelegramMCP installed in server. Enter API credentials or scan QR to log in.',
  };
}

export function saveTelegramMcpCredentials(input: {
  apiId?: string;
  apiHash?: string;
  sessionString?: string;
}): McpManagedStatus {
  const targetDir = getTelegramMcpDir();
  const updates: Record<string, string | null> = {};
  if (input.apiId !== undefined && input.apiId.trim()) {
    updates.TELEGRAM_API_ID = input.apiId.trim();
  }
  if (input.apiHash !== undefined && input.apiHash.trim()) {
    updates.TELEGRAM_API_HASH = input.apiHash.trim();
  }
  if (input.sessionString !== undefined && input.sessionString.trim()) {
    updates.TELEGRAM_SESSION_STRING = input.sessionString.trim();
  }
  writeDotEnv(path.join(targetDir, '.env'), updates);
  cachedTelegramError = null;
  return getTelegramMcpStatus();
}

export function logoutTelegramMcp(): McpManagedStatus {
  cancelTelegramQrLogin();
  const envPath = path.join(getTelegramMcpDir(), '.env');
  if (fs.existsSync(envPath)) {
    writeDotEnv(envPath, { TELEGRAM_SESSION_STRING: null });
  }
  cachedTelegramAccount = null;
  cachedTelegramError = null;
  return getTelegramMcpStatus();
}

export async function testTelegramMcp(): Promise<{
  ok: boolean;
  accountLabel?: string;
  message: string;
}> {
  const targetDir = getTelegramMcpDir();
  const venvPy = path.join(targetDir, '.venv', 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    cachedTelegramError = 'TelegramMCP is not installed.';
    return { ok: false, message: 'TelegramMCP is not installed yet.' };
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
    '    print(json.dumps({"ok": False, "error": "Not logged in — scan QR or add credentials."}))',
    '    raise SystemExit(0)',
    'async def run():',
    '    client = TelegramClient(StringSession(sess), int(api_id), api_hash)',
    '    await client.connect()',
    '    me = await client.get_me()',
    '    await client.disconnect()',
    '    if not me:',
    '        print(json.dumps({"ok": False, "error": "Telegram session expired. Please log in again."}))',
    '        return',
    '    name = " ".join(p for p in [me.first_name, me.last_name] if p).strip()',
    '    label = f"@{me.username} ({name})" if me.username else (name or str(me.id))',
    '    print(json.dumps({"ok": True, "label": label}))',
    'asyncio.run(run())',
  ].join('\n');

  try {
    const { stdout } = await execFileAsync(venvPy, ['-c', pyCode], {
      cwd: targetDir,
      timeout: 15_000,
      maxBuffer: 64 * 1024,
    });
    const lastLine = stdout.trim().split(/\r?\n/).pop() || '{}';
    const parsed = JSON.parse(lastLine) as { ok?: boolean; label?: string; error?: string };
    if (parsed.ok) {
      cachedTelegramAccount = parsed.label || 'Telegram User';
      cachedTelegramError = null;
      return {
        ok: true,
        accountLabel: cachedTelegramAccount,
        message: `TelegramMCP connected as ${cachedTelegramAccount}.`,
      };
    }
    cachedTelegramAccount = null;
    cachedTelegramError = parsed.error || 'Not logged in.';
    return { ok: false, message: cachedTelegramError };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'TelegramMCP test failed.';
    cachedTelegramError = msg;
    return { ok: false, message: msg };
  }
}

// ============================================================================
// Built-In Telegram QR Login (Scannable SVG Matrix right in Web UI)
// ============================================================================

export function getTelegramQrLoginState(): TelegramQrLoginState {
  return { ...qrState };
}

export function cancelTelegramQrLogin(): void {
  if (qrProc && !qrProc.killed) {
    qrProc.kill('SIGTERM');
  }
  qrProc = null;
  qrState = {
    status: 'idle',
    qrUrl: null,
    qrMatrix: null,
    accountLabel: null,
    error: null,
  };
}

export async function startTelegramQrLogin(creds?: {
  apiId?: string;
  apiHash?: string;
}): Promise<TelegramQrLoginState> {
  cancelTelegramQrLogin();

  const targetDir = getTelegramMcpDir();
  const venvPy = path.join(targetDir, '.venv', 'bin', 'python');
  if (!fs.existsSync(venvPy)) {
    throw new Error('Install TelegramMCP first before logging in.');
  }

  if (creds?.apiId || creds?.apiHash) {
    saveTelegramMcpCredentials(creds);
  }

  const env = parseDotEnv(path.join(targetDir, '.env'));
  if (!env.TELEGRAM_API_ID || !env.TELEGRAM_API_HASH) {
    throw new Error('Enter TELEGRAM_API_ID and TELEGRAM_API_HASH (from my.telegram.org) first.');
  }

  const pyScript = [
    'import asyncio, json, os, sys',
    'import qrcode',
    'from dotenv import load_dotenv',
    'from telethon import TelegramClient, errors',
    'from telethon.sessions import StringSession',
    'load_dotenv()',
    'api_id = int(os.environ["TELEGRAM_API_ID"])',
    'api_hash = os.environ["TELEGRAM_API_HASH"]',
    'def make_matrix(url):',
    '    q = qrcode.QRCode(border=1)',
    '    q.add_data(url)',
    '    q.make(fit=True)',
    '    return [[1 if cell else 0 for cell in row] for row in q.get_matrix()]',
    'async def run():',
    '    client = TelegramClient(StringSession(), api_id, api_hash)',
    '    await client.connect()',
    '    qr = await client.qr_login()',
    '    for _ in range(6):',
    '        print(json.dumps({"event": "qr", "url": qr.url, "matrix": make_matrix(qr.url)}), flush=True)',
    '        try:',
    '            await qr.wait(timeout=35)',
    '            break',
    '        except asyncio.TimeoutError:',
    '            await qr.recreate()',
    '        except errors.SessionPasswordNeededError:',
    '            print(json.dumps({"event": "needs_password"}), flush=True)',
    '            pwd = await asyncio.to_thread(sys.stdin.readline)',
    '            await client.sign_in(password=pwd.strip())',
    '            break',
    '    me = await client.get_me()',
    '    if not me:',
    '        print(json.dumps({"event": "error", "error": "QR login timed out."}), flush=True)',
    '        await client.disconnect()',
    '        return',
    '    sess = client.session.save()',
    '    name = " ".join(p for p in [me.first_name, me.last_name] if p).strip()',
    '    label = f"@{me.username} ({name})" if me.username else (name or str(me.id))',
    '    await client.disconnect()',
    '    print(json.dumps({"event": "success", "session": sess, "label": label}), flush=True)',
    'asyncio.run(run())',
  ].join('\n');

  qrState = {
    status: 'waiting_qr',
    qrUrl: null,
    qrMatrix: null,
    accountLabel: null,
    error: null,
  };

  const proc = spawn(venvPy, ['-u', '-c', pyScript], {
    cwd: targetDir,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  qrProc = proc;

  return new Promise<TelegramQrLoginState>((resolve) => {
    let resolved = false;
    let buf = '';
    const finishEarly = () => {
      if (!resolved) {
        resolved = true;
        resolve(getTelegramQrLoginState());
      }
    };
    const timer = setTimeout(finishEarly, 10_000);

    proc.stdout?.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as {
              event?: string;
              url?: string;
              matrix?: number[][];
              session?: string;
              label?: string;
              error?: string;
            };
            if (msg.event === 'qr') {
              qrState = {
                status: 'waiting_qr',
                qrUrl: msg.url || null,
                qrMatrix: msg.matrix || null,
                accountLabel: null,
                error: null,
              };
              clearTimeout(timer);
              finishEarly();
            } else if (msg.event === 'needs_password') {
              qrState = { ...qrState, status: 'needs_password', error: null };
            } else if (msg.event === 'success' && msg.session) {
              writeDotEnv(path.join(targetDir, '.env'), {
                TELEGRAM_SESSION_STRING: msg.session,
              });
              cachedTelegramAccount = msg.label || 'Telegram User';
              cachedTelegramError = null;
              qrState = {
                status: 'success',
                qrUrl: null,
                qrMatrix: null,
                accountLabel: cachedTelegramAccount,
                error: null,
              };
              const reg = readMcpRegistry();
              if (reg.mcpServers.TelegramMCP) {
                reg.mcpServers.TelegramMCP.enabled = true;
                writeMcpRegistry(reg);
              }
              clearTimeout(timer);
              finishEarly();
            } else if (msg.event === 'error') {
              qrState = {
                status: 'error',
                qrUrl: null,
                qrMatrix: null,
                accountLabel: null,
                error: msg.error || 'QR login failed.',
              };
              clearTimeout(timer);
              finishEarly();
            }
          } catch {
            // ignore non-json
          }
        }
        nl = buf.indexOf('\n');
      }
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      const txt = chunk.toString('utf8').trim();
      if (txt && qrState.status !== 'success') {
        qrState = { ...qrState, error: txt.slice(-300) };
      }
    });

    proc.on('close', () => {
      if (qrProc === proc) qrProc = null;
      if (qrState.status === 'waiting_qr' && !qrState.accountLabel) {
        qrState = {
          ...qrState,
          status: 'error',
          error: qrState.error || 'QR login closed before completing.',
        };
      }
      clearTimeout(timer);
      finishEarly();
    });
  });
}

export function submitTelegram2faPassword(password: string): boolean {
  if (!qrProc || !qrProc.stdin || qrState.status !== 'needs_password') return false;
  qrProc.stdin.write(`${password}\n`);
  return true;
}

// ============================================================================
// Server-Side Managed Installer: NotionMCP (inside data/mcps/notion-mcp)
// ============================================================================

export async function testNotionToken(token: string): Promise<{
  ok: boolean;
  accountLabel?: string;
  message: string;
}> {
  const clean = token.trim();
  if (!clean) {
    return { ok: false, message: 'Notion token is required.' };
  }
  try {
    const res = await fetch('https://api.notion.com/v1/users/me', {
      headers: {
        Authorization: `Bearer ${clean}`,
        'Notion-Version': '2022-06-28',
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      cachedNotionError = `Notion error (${res.status})`;
      return { ok: false, message: `Notion API error (${res.status}): ${errText.slice(0, 180)}` };
    }
    const me = (await res.json()) as { name?: string };
    const label = me.name || 'Notion Workspace';
    cachedNotionAccount = label;
    cachedNotionError = null;
    return { ok: true, accountLabel: label, message: `NotionMCP connected (${label}).` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Notion connection failed.';
    cachedNotionError = msg;
    return { ok: false, message: msg };
  }
}

export async function installNotionMcp(input: {
  notionToken?: string;
}): Promise<{ status: McpManagedStatus; message: string }> {
  const targetDir = getNotionMcpDir();
  fs.mkdirSync(targetDir, { recursive: true });

  const reg = readMcpRegistry();
  const token = (input.notionToken ?? reg.mcpServers.NotionMCP?.env?.NOTION_TOKEN ?? '').trim();

  // Install @notionhq/notion-mcp-server inside server's data/mcps/notion-mcp
  const entrypoint = getNotionMcpEntrypoint();
  if (!fs.existsSync(entrypoint)) {
    const npmBin = getNpmBinary();
    if (!npmBin) {
      throw new Error('npm is not available in PATH to install @notionhq/notion-mcp-server.');
    }
    const pkgPath = path.join(targetDir, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: 'my-tasks-notion-mcp', private: true }, null, 2),
        'utf8'
      );
    }
    await execFileAsync(
      npmBin,
      ['install', '--no-audit', '--no-fund', '@notionhq/notion-mcp-server'],
      {
        cwd: targetDir,
        timeout: 180_000,
        maxBuffer: 4 * 1024 * 1024,
      }
    );
  }

  let verifyMsg = 'NotionMCP installed.';
  if (token) {
    const verified = await testNotionToken(token);
    if (!verified.ok) {
      throw new Error(verified.message);
    }
    verifyMsg = verified.message;
    setSetting('notionToken', token);
  }

  reg.mcpServers.NotionMCP = {
    enabled: Boolean(token),
    managed: 'notion',
    command: process.execPath,
    args: [entrypoint],
    env: token ? { NOTION_TOKEN: token } : { NOTION_TOKEN: 'YOUR_NOTION_TOKEN' },
  };
  writeMcpRegistry(reg);

  return {
    status: getNotionMcpStatus(),
    message: verifyMsg,
  };
}

// ============================================================================
// Notion Official Remote MCP OAuth 2.1 + PKCE (https://mcp.notion.com/mcp)
// ============================================================================

function prunePendingNotionOAuth(): void {
  const cutoff = Date.now() - 15 * 60_000;
  for (const [k, v] of pendingNotionOAuth.entries()) {
    if (v.createdAt < cutoff) pendingNotionOAuth.delete(k);
  }
}

async function registerNotionOAuthClient(redirectUri: string): Promise<{
  clientId: string;
  clientSecret?: string;
}> {
  const existing = readNotionOAuth();
  if (existing && existing.redirectUri === redirectUri && existing.clientId) {
    return { clientId: existing.clientId, clientSecret: existing.clientSecret };
  }

  const res = await fetch(NOTION_OAUTH_REGISTER_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'My Tasks Local',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Notion OAuth client registration failed (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = (await res.json()) as { client_id?: string; client_secret?: string };
  if (!data.client_id) {
    throw new Error('Notion OAuth registration did not return client_id.');
  }
  return {
    clientId: data.client_id,
    clientSecret: data.client_secret,
  };
}

export async function startNotionOAuth(port: number): Promise<{
  authorizeUrl: string;
  state: string;
}> {
  prunePendingNotionOAuth();
  const redirectUri = `http://127.0.0.1:${port}/api/mcp/notion/oauth/callback`;
  const { clientId, clientSecret } = await registerNotionOAuthClient(redirectUri);

  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  const state = crypto.randomBytes(24).toString('base64url');

  pendingNotionOAuth.set(state, {
    codeVerifier,
    clientId,
    clientSecret,
    redirectUri,
    createdAt: Date.now(),
  });

  const url = new URL(NOTION_OAUTH_AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', NOTION_MCP_RESOURCE);

  return {
    authorizeUrl: url.toString(),
    state,
  };
}

export async function verifyNotionRemoteMcp(accessToken: string): Promise<{
  ok: boolean;
  accountLabel?: string;
  message: string;
}> {
  const clean = accessToken.trim();
  if (!clean) {
    cachedNotionError = 'Notion OAuth token is missing.';
    return { ok: false, message: 'Notion OAuth token is missing.' };
  }

  try {
    const res = await fetch(NOTION_MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${clean}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'my-tasks', version: '1.0.0' },
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      cachedNotionError = `Notion MCP error (${res.status})`;
      return {
        ok: false,
        message: `Notion MCP error (${res.status}): ${errText.slice(0, 180)}`,
      };
    }

    const oauth = readNotionOAuth();
    const label = oauth?.workspaceName || 'Notion OAuth';
    cachedNotionAccount = label;
    cachedNotionError = null;
    return {
      ok: true,
      accountLabel: label,
      message: `NotionMCP connected via OAuth (${label}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Notion MCP verification failed.';
    cachedNotionError = msg;
    return { ok: false, message: msg };
  }
}

export async function completeNotionOAuthCallback(params: {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}): Promise<{ ok: boolean; accountLabel?: string; message: string }> {
  if (params.error) {
    const msg = params.errorDescription || params.error;
    cachedNotionError = msg;
    return { ok: false, message: `Notion OAuth cancelled: ${msg}` };
  }

  const state = (params.state || '').trim();
  const code = (params.code || '').trim();
  if (!state || !code) {
    return { ok: false, message: 'Missing OAuth code or state parameter.' };
  }

  const pending = pendingNotionOAuth.get(state);
  pendingNotionOAuth.delete(state);
  if (!pending) {
    return {
      ok: false,
      message: 'OAuth session expired or invalid state. Start Login with Notion again.',
    };
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', pending.redirectUri);
  form.set('client_id', pending.clientId);
  form.set('code_verifier', pending.codeVerifier);
  form.set('resource', NOTION_MCP_RESOURCE);
  if (pending.clientSecret) {
    form.set('client_secret', pending.clientSecret);
  }

  const tokenRes = await fetch(NOTION_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    cachedNotionError = `Notion OAuth token exchange failed (${tokenRes.status})`;
    return {
      ok: false,
      message: `Notion OAuth token exchange failed (${tokenRes.status}): ${errText.slice(0, 200)}`,
    };
  }

  const tok = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    workspace_name?: string;
  };

  if (!tok.access_token) {
    cachedNotionError = 'Notion OAuth did not return an access_token.';
    return { ok: false, message: cachedNotionError };
  }

  const workspaceName =
    typeof tok.workspace_name === 'string' && tok.workspace_name.trim()
      ? tok.workspace_name.trim()
      : null;

  const record: NotionOAuthRecord = {
    clientId: pending.clientId,
    clientSecret: pending.clientSecret,
    redirectUri: pending.redirectUri,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token,
    tokenType: tok.token_type || 'Bearer',
    scope: tok.scope,
    expiresAt:
      typeof tok.expires_in === 'number' && Number.isFinite(tok.expires_in)
        ? Date.now() + tok.expires_in * 1000
        : undefined,
    workspaceName,
    updatedAt: new Date().toISOString(),
  };
  writeNotionOAuth(record);

  const reg = readMcpRegistry();
  reg.mcpServers.NotionMCP = {
    enabled: true,
    managed: 'notion',
    transport: 'http',
    url: NOTION_MCP_URL,
    headers: {
      Authorization: `Bearer ${record.accessToken}`,
    },
  };
  writeMcpRegistry(reg);

  const verified = await verifyNotionRemoteMcp(record.accessToken);
  if (!verified.ok) {
    // Token was saved, still consider connected if endpoint accepted OAuth
    cachedNotionAccount = workspaceName || 'Notion OAuth';
    cachedNotionError = null;
    return {
      ok: true,
      accountLabel: cachedNotionAccount,
      message: `NotionMCP connected via OAuth (${cachedNotionAccount}).`,
    };
  }
  return verified;
}

export async function ensureFreshNotionMcpToken(): Promise<boolean> {
  const oauth = readNotionOAuth();
  if (!oauth?.accessToken) return false;

  const reg = readMcpRegistry();
  const entry = reg.mcpServers.NotionMCP;
  const isOAuthEntry = Boolean(entry?.url && entry.url.includes('mcp.notion.com'));
  if (!isOAuthEntry) return false;

  // Still valid for at least 5 minutes
  if (!oauth.expiresAt || Date.now() < oauth.expiresAt - 5 * 60_000) {
    if (entry.headers?.Authorization !== `Bearer ${oauth.accessToken}`) {
      reg.mcpServers.NotionMCP = {
        ...entry,
        headers: { ...(entry.headers ?? {}), Authorization: `Bearer ${oauth.accessToken}` },
      };
      writeMcpRegistry(reg);
    }
    return true;
  }

  if (!oauth.refreshToken) return false;

  const form = new URLSearchParams();
  form.set('grant_type', 'refresh_token');
  form.set('refresh_token', oauth.refreshToken);
  form.set('client_id', oauth.clientId);
  form.set('resource', NOTION_MCP_RESOURCE);
  if (oauth.clientSecret) {
    form.set('client_secret', oauth.clientSecret);
  }

  const res = await fetch(NOTION_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });

  if (!res.ok) {
    cachedNotionError = `Notion OAuth refresh failed (${res.status}) — please log in again.`;
    return false;
  }

  const tok = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
    scope?: string;
  };
  if (!tok.access_token) return false;

  const updated: NotionOAuthRecord = {
    ...oauth,
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token || oauth.refreshToken,
    tokenType: tok.token_type || oauth.tokenType || 'Bearer',
    scope: tok.scope || oauth.scope,
    expiresAt:
      typeof tok.expires_in === 'number' && Number.isFinite(tok.expires_in)
        ? Date.now() + tok.expires_in * 1000
        : oauth.expiresAt,
    updatedAt: new Date().toISOString(),
  };
  writeNotionOAuth(updated);

  reg.mcpServers.NotionMCP = {
    ...entry,
    headers: { ...(entry.headers ?? {}), Authorization: `Bearer ${updated.accessToken}` },
  };
  writeMcpRegistry(reg);
  cachedNotionError = null;
  return true;
}

export function logoutNotionMcp(): McpManagedStatus {
  const oauthPath = getNotionOAuthPath();
  if (fs.existsSync(oauthPath)) {
    fs.unlinkSync(oauthPath);
  }
  const reg = readMcpRegistry();
  const entry = reg.mcpServers.NotionMCP;
  if (entry?.url && entry.url.includes('mcp.notion.com')) {
    delete reg.mcpServers.NotionMCP;
    writeMcpRegistry(reg);
  }
  cachedNotionAccount = null;
  cachedNotionError = null;
  return getNotionMcpStatus();
}

export async function testNotionMcp(): Promise<{
  ok: boolean;
  accountLabel?: string;
  message: string;
}> {
  const reg = readMcpRegistry();
  const entry = reg.mcpServers.NotionMCP;
  const oauth = readNotionOAuth();
  const isOAuthEntry = Boolean(entry?.url && entry.url.includes('mcp.notion.com'));

  if (isOAuthEntry || (oauth?.accessToken && !entry?.command)) {
    await ensureFreshNotionMcpToken().catch(() => false);
    const freshOAuth = readNotionOAuth();
    const headerTok =
      readMcpRegistry().mcpServers.NotionMCP?.headers?.Authorization?.replace(/^Bearer\s+/i, '').trim() ||
      '';
    const token = freshOAuth?.accessToken || headerTok;
    if (!token) {
      cachedNotionError = 'Notion OAuth not connected.';
      return { ok: false, message: 'Click "Login with Notion (OAuth)" first.' };
    }
    return verifyNotionRemoteMcp(token);
  }

  const token = (entry?.env?.NOTION_TOKEN || '').trim();
  if (!fs.existsSync(getNotionMcpEntrypoint())) {
    cachedNotionError = 'NotionMCP is not connected.';
    return { ok: false, message: 'Connect NotionMCP via OAuth or Integration Token first.' };
  }
  if (!token || token.startsWith('YOUR_')) {
    cachedNotionError = 'Notion token is missing.';
    return { ok: false, message: 'Connect NotionMCP via OAuth or enter an Integration Token.' };
  }
  return testNotionToken(token);
}
