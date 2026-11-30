import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Check, Copy, Sparkles } from 'lucide-react';
import type { AgentSession, AgentTimelineEvent } from '../../../shared/types';
import { PROVIDER_DISPLAY_NAME, ProviderIcon } from '../components/icons/ProviderIcons';
import { MarkdownContent } from '../components/MarkdownContent';
import { AgentStatusDot } from '../components/ui/AgentStatusDot';
import { useI18n } from '../i18n';
import { ToolCallCard } from './ToolCallCard';

type RenderBlock =
  | { kind: 'system'; id: number; text: string }
  | { kind: 'user'; id: number; text: string }
  | { kind: 'assistant'; id: number; text: string }
  | { kind: 'thinking'; id: number; text: string }
  | { kind: 'tool'; id: number; call: AgentTimelineEvent; result?: AgentTimelineEvent }
  | { kind: 'error'; id: number; text: string }
  | { kind: 'footer'; id: number; durationMs?: number; provider?: string; copyText: string };

export function AgentStreamView({
  session,
  loadingHistory = false,
  onSuggestPrompt,
}: {
  session: AgentSession;
  loadingHistory?: boolean;
  onSuggestPrompt: (prompt: string) => void;
}) {
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const lastSessionIdRef = useRef<string | null>(null);
  const hadEventsRef = useRef(false);

  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const blocks = useMemo<RenderBlock[]>(() => {
    const events = session.events ?? [];
    const resultByToolId = new Map<string, AgentTimelineEvent>();
    for (const ev of events) {
      if (ev.type === 'tool_result' && ev.toolCallId) {
        resultByToolId.set(ev.toolCallId, ev);
      }
    }

    const out: RenderBlock[] = [];
    let latestAssistantText = '';

    for (const ev of events) {
      if (ev.type === 'system' && ev.text && !ev.text.startsWith('Phiên ') && !ev.text.startsWith('Session ')) {
        out.push({ kind: 'system', id: ev.id, text: ev.text });
      } else if (ev.type === 'user_message' && ev.text) {
        latestAssistantText = '';
        out.push({ kind: 'user', id: ev.id, text: ev.text });
      } else if (ev.type === 'assistant_text' && ev.text) {
        latestAssistantText += ev.text;
        const prev = out[out.length - 1];
        if (prev && prev.kind === 'assistant') {
          prev.text += ev.text;
        } else {
          out.push({ kind: 'assistant', id: ev.id, text: ev.text });
        }
      } else if (ev.type === 'thinking' && ev.text) {
        const prev = out[out.length - 1];
        if (prev && prev.kind === 'thinking') {
          prev.text += ev.text;
        } else {
          out.push({ kind: 'thinking', id: ev.id, text: ev.text });
        }
      } else if (ev.type === 'tool_call') {
        const res = ev.toolCallId ? resultByToolId.get(ev.toolCallId) : undefined;
        out.push({ kind: 'tool', id: ev.id, call: ev, result: res });
      } else if (ev.type === 'error' && ev.text) {
        out.push({ kind: 'error', id: ev.id, text: ev.text });
      } else if (ev.type === 'turn_complete') {
        out.push({
          kind: 'footer',
          id: ev.id,
          durationMs: ev.durationMs,
          provider: ev.provider ?? session.resolvedProvider ?? session.provider,
          copyText: latestAssistantText,
        });
      }
    }
    return out;
  }, [session.events, session.provider, session.resolvedProvider]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const near = distance < 96;
    isNearBottomRef.current = near;
    setShowJumpBottom(!near && el.scrollHeight > el.clientHeight + 140);
  }, []);

  const jumpToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowJumpBottom(false);
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  // Pin to bottom synchronously BEFORE paint on session switch, initial history hydration,
  // or while streaming when the user is already near the bottom.
  const eventCount = session.events?.length ?? 0;
  const lastEventId = session.events?.[eventCount - 1]?.id ?? 0;

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const switchedSession = lastSessionIdRef.current !== session.id;
    const justHydratedHistory = !hadEventsRef.current && eventCount > 0;
    const isOptimisticSend = lastEventId < 0;

    if (switchedSession) {
      lastSessionIdRef.current = session.id;
      hadEventsRef.current = eventCount > 0;
      isNearBottomRef.current = true;
      setShowJumpBottom(false);
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (justHydratedHistory) {
      hadEventsRef.current = true;
      isNearBottomRef.current = true;
      setShowJumpBottom(false);
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (isOptimisticSend || isNearBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [session.id, eventCount, lastEventId, session.status]);

  const handleCopy = async (id: number, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // ignore
    }
  };

  if (loadingHistory && blocks.length === 0) {
    return (
      <div className="paseo-stream-wrap">
        <div className="paseo-stream-scroll" ref={scrollRef}>
          <div className="paseo-stream-inner" style={{ paddingTop: '8vh', alignItems: 'center' }}>
            <span style={{ fontSize: 13, color: 'var(--fg-muted)' }}>{t('agent.loadingHistory')}</span>
          </div>
        </div>
      </div>
    );
  }

  if (blocks.length === 0 && session.status !== 'running') {
    const starterPrompts = [t('agent.starter1'), t('agent.starter2'), t('agent.starter3')];

    return (
      <div className="paseo-stream-wrap">
        <div className="paseo-stream-scroll" ref={scrollRef}>
          <div
            className="paseo-stream-inner"
            style={{ paddingTop: '6vh', alignItems: 'center', textAlign: 'center' }}
          >
            <div
              style={{
                width: 46,
                height: 46,
                borderRadius: 14,
                background: 'var(--surface2)',
                border: '1px solid var(--border-accent)',
                display: 'grid',
                placeItems: 'center',
              }}
            >
              <ProviderIcon provider={session.originProvider ?? session.resolvedProvider ?? session.provider} size={22} />
            </div>
            <h2 style={{ margin: '6px 0 2px', fontSize: 17, fontWeight: 650 }}>
              {t('agent.emptyTitle')}
            </h2>
            <p style={{ margin: 0, maxWidth: 460, fontSize: 13.5, color: 'var(--fg-muted)' }}>
              {t('agent.emptyDesc')}
            </p>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
                gap: 10,
                width: '100%',
                marginTop: 14,
                textAlign: 'left',
              }}
            >
              {starterPrompts.map((p, i) => (
                <button
                  key={i}
                  type="button"
                  className="card"
                  onClick={() => onSuggestPrompt(p)}
                  style={{
                    padding: '12px 14px',
                    cursor: 'pointer',
                    textAlign: 'left',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  <Sparkles size={14} style={{ color: 'var(--paseo-accent-bright)' }} aria-hidden="true" />
                  <span style={{ fontSize: 13, color: 'var(--fg)', lineHeight: 1.45 }}>{p}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="paseo-stream-wrap">
      <div className="paseo-stream-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="paseo-stream-inner">
          {blocks.map((block) => {
            if (block.kind === 'system') {
              return (
                <div key={block.id} className="paseo-system-divider">
                  <span>{block.text}</span>
                </div>
              );
            }

            if (block.kind === 'user') {
              return (
                <div key={block.id} className="paseo-user-bubble">
                  {block.text}
                </div>
              );
            }

            if (block.kind === 'thinking') {
              return (
                <details key={block.id} className="paseo-thinking">
                  <summary>{t('agent.thinking')}</summary>
                  <div style={{ marginTop: 6, whiteSpace: 'pre-wrap' }}>{block.text}</div>
                </details>
              );
            }

            if (block.kind === 'tool') {
              return <ToolCallCard key={block.id} call={block.call} result={block.result} />;
            }

            if (block.kind === 'assistant') {
              return (
                <div key={block.id} className="paseo-assistant-block">
                  <MarkdownContent content={block.text} />
                </div>
              );
            }

            if (block.kind === 'error') {
              return (
                <div
                  key={block.id}
                  role="alert"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'var(--status-danger-tint)',
                    color: 'var(--status-danger)',
                    fontSize: 13,
                    whiteSpace: 'pre-wrap',
                  }}
                >
                  {block.text}
                </div>
              );
            }

            const secs = block.durationMs ? `${(block.durationMs / 1000).toFixed(1)}s` : '';
            const pName =
              block.provider && block.provider in PROVIDER_DISPLAY_NAME
                ? PROVIDER_DISPLAY_NAME[block.provider as keyof typeof PROVIDER_DISPLAY_NAME]
                : block.provider || 'Agent';

            return (
              <div key={block.id} className="paseo-turn-footer">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <ProviderIcon provider={block.provider} size={13} />
                  <span>{pName}</span>
                  {secs && <span>· {secs}</span>}
                </span>
                {block.copyText && (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => handleCopy(block.id, block.copyText)}
                  >
                    {copiedId === block.id ? <Check size={12} /> : <Copy size={12} />}
                    {copiedId === block.id ? t('common.copied') : t('common.copy')}
                  </button>
                )}
              </div>
            );
          })}

          {session.status === 'running' && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                color: 'var(--fg-muted)',
                fontSize: 13,
                padding: '4px 0',
              }}
            >
              <AgentStatusDot status="running" size={8} />
              <span>
                {t('agent.running', {
                  provider: PROVIDER_DISPLAY_NAME[session.resolvedProvider ?? session.provider],
                })}
              </span>
            </div>
          )}

          {/* Bottom scroll anchor (CSS scroll-initial-target: nearest + instant useLayoutEffect) */}
          <div ref={bottomRef} className="paseo-stream-bottom" aria-hidden="true" />
        </div>
      </div>

      {showJumpBottom && (
        <button
          type="button"
          className="paseo-scroll-bottom-btn"
          onClick={() => jumpToBottom(true)}
          aria-label={t('agent.jumpLatestAria')}
        >
          <ArrowDown size={14} aria-hidden="true" />
          <span>{t('agent.jumpLatest')}</span>
        </button>
      )}
    </div>
  );
}
