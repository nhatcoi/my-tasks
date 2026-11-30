import React from 'react';
import type { AgentSessionStatus } from '../../../../shared/types';

/**
 * Ported from Paseo's AgentStatusDot (normalized 6-7px status dot scale).
 */
export function AgentStatusDot({
  status,
  requiresAttention = false,
  size = 7,
}: {
  status: AgentSessionStatus | 'online' | 'offline';
  requiresAttention?: boolean;
  size?: number;
}) {
  let cls = 'paseo-dot paseo-dot--muted';
  if (status === 'running') cls = 'paseo-dot paseo-dot--running';
  else if (status === 'error' || status === 'offline') cls = 'paseo-dot paseo-dot--danger';
  else if (status === 'completed' && requiresAttention) cls = 'paseo-dot paseo-dot--warning';
  else if (status === 'completed' || status === 'online') cls = 'paseo-dot paseo-dot--success';

  return (
    <span
      className={cls}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
