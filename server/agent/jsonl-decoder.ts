import type { AgentContextUsage, AgentEventType, ConcreteAgentProviderId } from '../../shared/types.js';

export interface NormalizedAgentEvent {
  type: AgentEventType;
  text?: string;
  toolCallId?: string;
  toolName?: string;
  toolStatus?: 'running' | 'completed' | 'failed';
  toolInput?: unknown;
  toolOutput?: string;
  durationMs?: number;
  externalSessionId?: string;
  usage?: Partial<AgentContextUsage>;
}

export function inferContextWindowLimit(
  provider: ConcreteAgentProviderId,
  model?: string | null
): number {
  const m = (model ?? '').toLowerCase();
  if (provider === 'agy' || provider === 'gemini') return 1_000_000;
  if (provider === 'claude') {
    if (m.includes('1m')) return 1_000_000;
    return 200_000;
  }
  if (provider === 'codex') {
    if (m.includes('gpt-6') || m.includes('gpt-5.4') || m.includes('gpt-5.3')) return 272_000;
    return 200_000;
  }
  return 128_000;
}

function asFiniteNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

function extractUsageFromObject(
  raw: unknown,
  opts?: { costUsd?: unknown; modelUsage?: unknown }
): Partial<AgentContextUsage> | undefined {
  const u = asObj(raw);
  if (!u) return undefined;
  const inputTokens = asFiniteNum(u.input_tokens ?? u.inputTokens ?? u.prompt_tokens);
  const outputTokens = asFiniteNum(u.output_tokens ?? u.outputTokens ?? u.completion_tokens);
  const cacheReadTokens = asFiniteNum(
    u.cache_read_input_tokens ?? u.cache_read_tokens ?? u.cached_input_tokens
  );
  const cacheCreateTokens = asFiniteNum(u.cache_creation_input_tokens ?? u.cache_write_tokens);
  const totalTokens = asFiniteNum(u.total_tokens ?? u.totalTokens);

  let usedTokens: number | undefined;
  if (inputTokens !== undefined) {
    // Anthropic & AGY report cache_read separately from uncached input_tokens;
    // OpenAI Codex includes cached_input_tokens inside input_tokens (so cache <= input).
    const separateCache =
      (cacheCreateTokens ?? 0) +
      (cacheReadTokens !== undefined && (cacheCreateTokens !== undefined || cacheReadTokens > inputTokens)
        ? cacheReadTokens
        : 0);
    usedTokens = inputTokens + separateCache;
  } else if (totalTokens !== undefined) {
    usedTokens = totalTokens;
  }

  let maxTokens: number | undefined;
  const mu = asObj(opts?.modelUsage);
  if (mu) {
    for (const entry of Object.values(mu)) {
      const cw = asFiniteNum(asObj(entry)?.contextWindow ?? asObj(entry)?.context_window);
      if (cw && cw > 0) {
        maxTokens = cw;
        break;
      }
    }
  }

  const totalCostUsd = asFiniteNum(opts?.costUsd ?? u.total_cost_usd ?? u.cost_usd);
  if (usedTokens === undefined && outputTokens === undefined && totalCostUsd === undefined) {
    return undefined;
  }
  return {
    ...(usedTokens !== undefined ? { usedTokens } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(totalCostUsd !== undefined ? { totalCostUsd } : {}),
    estimated: false,
  };
}

/**
 * Byte-bounded UTF-8 line reader adapted from Paseo's ProviderLineReader pattern.
 */
export class ProviderLineReader {
  private parts: Buffer[] = [];
  private bytes = 0;
  private stopped = false;

  constructor(
    private readonly limitBytes: number,
    private readonly onLine: (line: string) => void
  ) {}

  write(chunk: Buffer | string): void {
    if (this.stopped) return;
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    let start = 0;

    while (start < buffer.byteLength && !this.stopped) {
      const newline = buffer.indexOf(10, start);
      const end = newline === -1 ? buffer.byteLength : newline;
      const length = end - start;

      if (length > 0 && this.bytes + length <= this.limitBytes) {
        this.parts.push(buffer.subarray(start, end));
        this.bytes += length;
      }

      if (newline === -1) return;

      const line = Buffer.concat(this.parts, this.bytes).toString('utf8');
      this.parts = [];
      this.bytes = 0;
      this.onLine(line.endsWith('\r') ? line.slice(0, -1) : line);
      start = newline + 1;
    }
  }

  flush(): void {
    if (this.bytes > 0 && !this.stopped) {
      const line = Buffer.concat(this.parts, this.bytes).toString('utf8');
      this.parts = [];
      this.bytes = 0;
      if (line.trim()) this.onLine(line);
    }
  }

  close(): void {
    this.stopped = true;
    this.parts = [];
    this.bytes = 0;
  }
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (typeof item === 'string') return item;
        const obj = asObj(item);
        if (!obj) return '';
        if (typeof obj.text === 'string') return obj.text;
        if (typeof obj.content === 'string') return obj.content;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  const obj = asObj(content);
  if (obj && typeof obj.text === 'string') return obj.text;
  return '';
}

/**
 * Normalizes a single stdout line from Claude, Codex, AGY, Gemini, or OpenCode
 * into Paseo-style timeline events. Falls back to plain assistant text for non-JSON lines.
 */
export function parseCliStreamLine(
  provider: ConcreteAgentProviderId,
  rawLine: string
): NormalizedAgentEvent[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];

  let frame: Record<string, unknown> | null = null;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      frame = asObj(JSON.parse(trimmed));
    } catch {
      frame = null;
    }
  }

  if (!frame) {
    return [{ type: 'assistant_text', text: rawLine + '\n' }];
  }

  const out: NormalizedAgentEvent[] = [];
  const type = String(frame.type ?? '');
  const eventKind = String(frame.event ?? '');

  // Capture external session / thread / conversation IDs across all CLIs
  const extId =
    (typeof frame.session_id === 'string' && frame.session_id) ||
    (typeof frame.sessionID === 'string' && frame.sessionID) ||
    (typeof frame.thread_id === 'string' && frame.thread_id) ||
    (typeof frame.conversation_id === 'string' && frame.conversation_id) ||
    (typeof frame.conversationId === 'string' && frame.conversationId) ||
    null;

  // ---- ANTIGRAVITY (AGY) --output-format stream-json ----
  // AGY emits frames keyed by `event`: "init" | "step_update" | "result" | "error"
  if (eventKind) {
    if (eventKind === 'init') {
      if (extId) {
        out.push({
          type: 'system',
          text: `Session ${provider} (${extId.slice(0, 12)})`,
          externalSessionId: extId,
        });
      }
      return out;
    }

    if (eventKind === 'step_update') {
      const su = asObj(frame.step_update);
      if (!su) return out;
      const suConvId =
        (typeof su.conversation_id === 'string' && su.conversation_id) || extId || undefined;
      const stepType = String(su.step_type ?? '');
      const state = String(su.state ?? '').toUpperCase();

      if (stepType === 'agent_response') {
        const usage = extractUsageFromObject(su.usage);
        if (typeof su.thinking_delta === 'string' && su.thinking_delta) {
          out.push({ type: 'thinking', text: su.thinking_delta });
        }
        if (typeof su.text_delta === 'string' && su.text_delta) {
          out.push({
            type: 'assistant_text',
            text: su.text_delta,
            externalSessionId: suConvId,
            usage,
          });
        } else if (typeof su.text === 'string' && su.text) {
          out.push({
            type: 'assistant_text',
            text: su.text,
            externalSessionId: suConvId,
            usage,
          });
        } else if (usage) {
          out.push({ type: 'system', usage, externalSessionId: suConvId });
        }
        return out;
      }

      if (stepType === 'tool') {
        const toolInfo = asObj(su.tool_info);
        const toolCallId = String(
          su.tool_call_id ??
            su.call_id ??
            (su.step_index !== undefined ? `agy_step_${su.step_index}` : '')
        );
        const toolName = String(su.tool_name ?? toolInfo?.name ?? 'tool');

        if (state === 'ACTIVE' || state === 'RUNNING' || state === 'PENDING') {
          out.push({
            type: 'tool_call',
            toolCallId,
            toolName,
            toolStatus: 'running',
            toolInput: toolInfo?.parameters ?? toolInfo?.input ?? su.parameters,
          });
        } else if (
          state === 'DONE' ||
          state === 'COMPLETED' ||
          state === 'ERROR' ||
          state === 'FAILED' ||
          state === 'DENIED' ||
          state === 'CANCELLED'
        ) {
          const isFailed =
            (state !== 'DONE' && state !== 'COMPLETED') || Boolean(toolInfo?.error);
          const rawOutput =
            typeof toolInfo?.output === 'string'
              ? toolInfo.output
              : typeof toolInfo?.error === 'string'
              ? toolInfo.error
              : typeof su.error === 'string'
              ? su.error
              : '';
          out.push({
            type: 'tool_result',
            toolCallId,
            toolName,
            toolStatus: isFailed ? 'failed' : 'completed',
            toolOutput: rawOutput.slice(0, 6000),
          });
        }
        return out;
      }

      if (stepType === 'error' || (typeof su.error === 'string' && su.error)) {
        out.push({
          type: 'error',
          text: String(su.error ?? su.message ?? 'AGY step error'),
        });
      }
      return out;
    }

    if (eventKind === 'result') {
      const res = asObj(frame.result);
      const resConvId =
        (typeof res?.conversation_id === 'string' && res.conversation_id) || extId || undefined;
      const status = String(res?.status ?? '').toUpperCase();
      const isErr = Boolean(status && status !== 'SUCCESS' && status !== 'OK') || Boolean(res?.error);
      const responseText =
        typeof res?.response === 'string'
          ? res.response
          : typeof res?.text === 'string'
          ? res.text
          : '';
      const errorText =
        typeof res?.error === 'string'
          ? res.error
          : typeof res?.message === 'string'
          ? res.message
          : '';
      const durationMs =
        typeof res?.duration_seconds === 'number'
          ? Math.round(res.duration_seconds * 1000)
          : undefined;
      const usage = extractUsageFromObject(res?.usage);

      if (isErr) {
        out.push({
          type: 'error',
          text: errorText || responseText || `AGY finished with status ${status}`,
        });
      }
      out.push({
        type: 'turn_complete',
        text: !isErr && responseText ? responseText : undefined,
        durationMs,
        externalSessionId: resConvId,
        usage,
      });
      return out;
    }

    if (eventKind === 'error') {
      const errObj = asObj(frame.error);
      out.push({
        type: 'error',
        text: String(errObj?.message ?? frame.message ?? frame.error ?? 'AGY error'),
      });
      return out;
    }

    return out;
  }

  if (extId && (type === 'system' || type === 'init' || type === 'thread.started' || type === 'session')) {
    out.push({ type: 'system', text: `Session ${provider} (${extId.slice(0, 12)})`, externalSessionId: extId });
    return out;
  }

  // ---- CODEX exec --json ----
  if (provider === 'codex') {
    const item = asObj(frame.item);
    if ((type === 'item.started' || type === 'item.completed' || type === 'item.updated') && item) {
      const itemType = String(item.type ?? '');
      const itemId = String(item.id ?? '');
      if (itemType === 'agent_message' && typeof item.text === 'string' && type === 'item.completed') {
        out.push({ type: 'assistant_text', text: item.text });
      } else if (itemType === 'reasoning' && typeof item.text === 'string' && type === 'item.completed') {
        out.push({ type: 'thinking', text: item.text });
      } else if (itemType === 'command_execution') {
        const cmd = String(item.command ?? 'shell');
        if (type === 'item.started') {
          out.push({
            type: 'tool_call',
            toolCallId: itemId,
            toolName: 'Bash',
            toolStatus: 'running',
            toolInput: { command: cmd },
          });
        } else if (type === 'item.completed') {
          out.push({
            type: 'tool_result',
            toolCallId: itemId,
            toolName: 'Bash',
            toolStatus: Number(item.exit_code ?? 0) === 0 ? 'completed' : 'failed',
            toolOutput: String(item.aggregated_output ?? ''),
          });
        }
      } else if (itemType === 'mcp_tool_call') {
        const name = `${String(item.server ?? 'mcp')}.${String(item.tool ?? 'call')}`;
        if (type === 'item.started') {
          out.push({
            type: 'tool_call',
            toolCallId: itemId,
            toolName: name,
            toolStatus: 'running',
            toolInput: item.arguments,
          });
        } else if (type === 'item.completed') {
          out.push({
            type: 'tool_result',
            toolCallId: itemId,
            toolName: name,
            toolStatus: item.error ? 'failed' : 'completed',
            toolOutput: item.error
              ? String(item.error)
              : typeof item.result === 'string'
              ? item.result
              : JSON.stringify(item.result ?? ''),
          });
        }
      }
      return out;
    }
    if (type === 'turn.completed') {
      const usage = extractUsageFromObject(frame.usage);
      out.push({ type: 'turn_complete', externalSessionId: extId ?? undefined, usage });
      return out;
    }
    if (type === 'error' || type === 'turn.failed') {
      out.push({ type: 'error', text: String(frame.message ?? frame.error ?? 'Codex error') });
      return out;
    }
    return out;
  }

  // ---- CLAUDE stream-json ----
  if (type === 'assistant') {
    const msg = asObj(frame.message);
    const usage = extractUsageFromObject(msg?.usage ?? frame.usage);
    const blocks = Array.isArray(msg?.content) ? msg.content : Array.isArray(frame.content) ? frame.content : [];
    for (const block of blocks) {
      const b = asObj(block);
      if (!b) continue;
      if (b.type === 'text' && typeof b.text === 'string' && b.text) {
        out.push({ type: 'assistant_text', text: b.text, externalSessionId: extId ?? undefined, usage });
      } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking) {
        out.push({ type: 'thinking', text: b.thinking });
      } else if (b.type === 'tool_use') {
        out.push({
          type: 'tool_call',
          toolCallId: String(b.id ?? ''),
          toolName: String(b.name ?? 'tool'),
          toolStatus: 'running',
          toolInput: b.input,
          usage,
        });
      }
    }
    if (!blocks.length && typeof frame.text === 'string' && frame.text) {
      out.push({ type: 'assistant_text', text: frame.text, externalSessionId: extId ?? undefined, usage });
    }
    return out;
  }

  if (type === 'user') {
    const msg = asObj(frame.message);
    const blocks = Array.isArray(msg?.content) ? msg.content : [];
    for (const block of blocks) {
      const b = asObj(block);
      if (b?.type === 'tool_result') {
        out.push({
          type: 'tool_result',
          toolCallId: String(b.tool_use_id ?? ''),
          toolStatus: b.is_error ? 'failed' : 'completed',
          toolOutput: extractTextContent(b.content).slice(0, 6000),
        });
      }
    }
    return out;
  }

  // Stream deltas (Claude --include-partial-messages / AGY / Gemini)
  if (type === 'stream_event') {
    const ev = asObj(frame.event);
    const delta = asObj(ev?.delta);
    if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
      out.push({ type: 'assistant_text', text: delta.text });
    } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
      out.push({ type: 'thinking', text: delta.thinking });
    }
    return out;
  }

  // ---- GEMINI CLI stream-json ----
  if (type === 'message') {
    const role = String(frame.role ?? '');
    if (role === 'assistant' || role === 'model') {
      const content = extractTextContent(frame.content ?? frame.text);
      if (content) {
        out.push({ type: 'assistant_text', text: content, externalSessionId: extId ?? undefined });
      }
    }
    return out;
  }

  if (type === 'tool_use' || type === 'tool_call') {
    const part = asObj(frame.part);
    const state = asObj(part?.state);
    out.push({
      type: 'tool_call',
      toolCallId: String(frame.tool_id ?? frame.id ?? part?.callID ?? ''),
      toolName: String(frame.tool_name ?? frame.name ?? part?.tool ?? 'tool'),
      toolStatus: 'running',
      toolInput: frame.parameters ?? frame.input ?? state?.input,
    });
    return out;
  }

  if (type === 'tool_result') {
    out.push({
      type: 'tool_result',
      toolCallId: String(frame.tool_id ?? frame.id ?? ''),
      toolName: typeof frame.tool_name === 'string' ? frame.tool_name : undefined,
      toolStatus: frame.status === 'error' || frame.is_error ? 'failed' : 'completed',
      toolOutput: extractTextContent(frame.output ?? frame.content ?? frame.result).slice(0, 6000),
    });
    return out;
  }

  // ---- OPENCODE run --format json ----
  if (type === 'text') {
    const part = asObj(frame.part);
    const txt = typeof part?.text === 'string' ? part.text : typeof frame.text === 'string' ? frame.text : '';
    if (txt) {
      out.push({ type: 'assistant_text', text: txt, externalSessionId: extId ?? undefined });
    }
    return out;
  }

  if (type === 'result' || type === 'step_finish') {
    const isErr = Boolean(frame.is_error);
    const resultText = typeof frame.result === 'string' ? frame.result : '';
    const usage = extractUsageFromObject(frame.usage ?? frame.stats, {
      costUsd: frame.total_cost_usd,
      modelUsage: frame.modelUsage,
    });
    if (isErr && resultText) {
      out.push({ type: 'error', text: resultText });
    }
    out.push({
      type: 'turn_complete',
      text: !isErr && resultText ? resultText : undefined,
      durationMs: typeof frame.duration_ms === 'number' ? frame.duration_ms : undefined,
      externalSessionId: extId ?? undefined,
      usage,
    });
    return out;
  }

  if (type === 'error') {
    const errObj = asObj(frame.error);
    out.push({
      type: 'error',
      text: String(errObj?.message ?? frame.message ?? frame.error ?? 'Agent CLI error'),
    });
    return out;
  }

  return out;
}
