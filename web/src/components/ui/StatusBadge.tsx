import React from 'react';

export type StatusBadgeVariant = 'success' | 'warning' | 'error' | 'muted' | 'accent';

/**
 * Ported from Paseo's StatusBadge (normalized status color + 12%/16% tint fill).
 */
export function StatusBadge({
  label,
  variant = 'muted',
  leading,
  size = 'sm',
}: {
  label: string;
  variant?: StatusBadgeVariant;
  leading?: React.ReactNode;
  size?: 'sm' | 'xs';
}) {
  return (
    <span className={`paseo-status-badge paseo-status-badge--${variant} paseo-status-badge--${size}`}>
      {leading}
      <span>{label}</span>
    </span>
  );
}
