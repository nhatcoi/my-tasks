import React, { useEffect, useRef, useState } from 'react';
import type { AgentContextUsage } from '../../../shared/types';
import { useI18n } from '../i18n';

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0';
  if (value >= 1_000_000) {
    const m = value / 1_000_000;
    return m >= 10 ? `${Math.round(m)}m` : `${m.toFixed(1).replace(/\.0$/, '')}m`;
  }
  if (value >= 1_000) {
    return `${Math.round(value / 1_000)}k`;
  }
  return Math.round(value).toString();
}

export function formatSessionCost(value?: number): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value < 0.01 ? `$${value.toFixed(4)}` : `$${value.toFixed(2)}`;
}

interface ContextWindowMeterProps {
  usage: AgentContextUsage | null;
}

const SVG_SIZE = 14;
const STROKE_WIDTH = 2;
const RADIUS = (SVG_SIZE - STROKE_WIDTH) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function ContextWindowMeter({ usage }: ContextWindowMeterProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (!wrapRef.current?.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const rawPct =
    usage && usage.maxTokens > 0 && usage.usedTokens >= 0
      ? (usage.usedTokens / usage.maxTokens) * 100
      : null;
  const clampedPct = rawPct !== null ? Math.max(0, Math.min(100, rawPct)) : 0;
  const roundedPct = rawPct !== null ? Math.round(clampedPct) : null;

  const toneClass =
    clampedPct > 90
      ? 'paseo-ctx-ring--danger'
      : clampedPct >= 70
      ? 'paseo-ctx-ring--warning'
      : 'paseo-ctx-ring--normal';

  const cost = formatSessionCost(usage?.totalCostUsd);
  const label =
    roundedPct !== null
      ? t('ctx.ariaWithData', {
          pct: roundedPct,
          used: formatTokenCount(usage!.usedTokens),
          max: formatTokenCount(usage!.maxTokens),
        })
      : t('ctx.ariaEmpty');

  return (
    <div className="paseo-toolbar-anchor" ref={wrapRef}>
      <button
        type="button"
        className={`paseo-toolbar-chip paseo-ctx-trigger${open ? ' is-open' : ''}`}
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <svg
          width={SVG_SIZE}
          height={SVG_SIZE}
          viewBox={`0 0 ${SVG_SIZE} ${SVG_SIZE}`}
          aria-hidden="true"
          className={`paseo-ctx-ring ${toneClass}`}
        >
          <circle
            cx={SVG_SIZE / 2}
            cy={SVG_SIZE / 2}
            r={RADIUS}
            fill="none"
            className="paseo-ctx-track"
            strokeWidth={STROKE_WIDTH}
          />
          {rawPct !== null && (
            <circle
              cx={SVG_SIZE / 2}
              cy={SVG_SIZE / 2}
              r={RADIUS}
              fill="none"
              className="paseo-ctx-arc"
              strokeWidth={STROKE_WIDTH}
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE - (clampedPct / 100) * CIRCUMFERENCE}
              transform={`rotate(-90 ${SVG_SIZE / 2} ${SVG_SIZE / 2})`}
            />
          )}
        </svg>
        {roundedPct !== null && <span className="paseo-ctx-pct">{roundedPct}%</span>}
      </button>

      {open && (
        <div className="paseo-mini-popover paseo-ctx-popover" aria-label={t('ctx.title')}>
          <div className="paseo-mini-head">{t('ctx.title')}</div>
          {usage && roundedPct !== null ? (
            <div className="paseo-ctx-body">
              <div className="paseo-ctx-headline">
                <strong>{t('ctx.used', { pct: roundedPct })}</strong>
                <span>
                  {formatTokenCount(usage.usedTokens)} / {formatTokenCount(usage.maxTokens)}
                  {usage.estimated ? ` (${t('ctx.estimated')})` : ''}
                </span>
              </div>
              <div className="paseo-ctx-bar" aria-hidden="true">
                <div
                  className={`paseo-ctx-bar-fill ${toneClass}`}
                  style={{ width: `${Math.max(clampedPct, 2)}%` }}
                />
              </div>
              {(usage.inputTokens !== undefined ||
                usage.cacheReadTokens !== undefined ||
                usage.outputTokens !== undefined ||
                cost) && (
                <div className="paseo-ctx-metrics">
                  {usage.inputTokens !== undefined && (
                    <div className="paseo-ctx-metric">
                      <span>{t('ctx.input')}</span>
                      <span>{formatTokenCount(usage.inputTokens)}</span>
                    </div>
                  )}
                  {usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0 && (
                    <div className="paseo-ctx-metric">
                      <span>{t('ctx.cacheRead')}</span>
                      <span>{formatTokenCount(usage.cacheReadTokens)}</span>
                    </div>
                  )}
                  {usage.outputTokens !== undefined && (
                    <div className="paseo-ctx-metric">
                      <span>{t('ctx.output')}</span>
                      <span>{formatTokenCount(usage.outputTokens)}</span>
                    </div>
                  )}
                  {cost && (
                    <div className="paseo-ctx-metric">
                      <span>{t('ctx.cost')}</span>
                      <span>{cost}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="paseo-ctx-empty">{t('ctx.empty')}</div>
          )}
        </div>
      )}
    </div>
  );
}
