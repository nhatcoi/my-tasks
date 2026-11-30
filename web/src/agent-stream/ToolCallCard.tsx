import React, { useState } from 'react';
import { ChevronDown, ChevronRight, Terminal, Wrench } from 'lucide-react';
import type { AgentTimelineEvent } from '../../../shared/types';
import { AgentStatusDot } from '../components/ui/AgentStatusDot';

function summarizeInput(input: unknown): string {
  if (!input) return '';
  if (typeof input === 'string') return input.slice(0, 72);
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    const pick = obj.command ?? obj.path ?? obj.file_path ?? obj.query ?? obj.title ?? obj.url;
    if (typeof pick === 'string') return pick.slice(0, 72);
  }
  return '';
}

function formatPayload(val: unknown): string {
  if (val === undefined || val === null) return '';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

/**
 * Paseo-style collapsible tool call disclosure row.
 */
export function ToolCallCard({
  call,
  result,
}: {
  call: AgentTimelineEvent;
  result?: AgentTimelineEvent;
}) {
  const [expanded, setExpanded] = useState(false);
  const status = result?.toolStatus ?? call.toolStatus ?? 'running';
  const name = call.toolName || result?.toolName || 'tool';
  const summary = summarizeInput(call.toolInput);
  const isShell = /bash|shell|exec|command/i.test(name);

  return (
    <div className="paseo-tool-card">
      <button
        type="button"
        className="paseo-tool-summary"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <AgentStatusDot
            status={status === 'running' ? 'running' : status === 'failed' ? 'error' : 'completed'}
            size={6}
          />
          {isShell ? (
            <Terminal size={13} aria-hidden="true" />
          ) : (
            <Wrench size={13} aria-hidden="true" />
          )}
          <strong style={{ fontWeight: 600 }}>{name}</strong>
          {summary && (
            <span
              className="paseo-truncate"
              style={{ color: 'var(--fg-muted)', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
            >
              {summary}
            </span>
          )}
        </span>
        {expanded ? (
          <ChevronDown size={14} aria-hidden="true" />
        ) : (
          <ChevronRight size={14} aria-hidden="true" />
        )}
      </button>

      {expanded && (
        <div className="paseo-tool-body">
          {call.toolInput !== undefined && (
            <div style={{ marginBottom: result?.toolOutput ? 10 : 0 }}>
              <div style={{ color: 'var(--fg-extra-muted)', marginBottom: 4 }}>INPUT</div>
              {formatPayload(call.toolInput)}
            </div>
          )}
          {result?.toolOutput && (
            <div>
              <div style={{ color: 'var(--fg-extra-muted)', marginBottom: 4 }}>OUTPUT</div>
              {result.toolOutput}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
