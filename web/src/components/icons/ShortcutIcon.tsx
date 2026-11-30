import React, { useState } from 'react';
import { api } from '../../../lib/api';
import { getShortcutMonogram } from '../../lib/shortcuts';

function getHostname(rawUrl: string): string {
  try {
    return new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Renders crisp official brand SVG icons for popular services, and automatically
 * fetches the real website favicon via our cached local daemon proxy for any custom URL.
 */
export function ShortcutIcon({ url, title, color }: { url: string; title: string; color?: string }) {
  const [imgFailed, setImgFailed] = useState(false);
  const host = getHostname(url);

  // Google
  if (host === 'google.com' || host === 'www.google.com') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3h3.88c2.27-2.09 3.54-5.17 3.54-8.87z" />
        <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.09A12 12 0 0 0 12 24z" />
        <path fill="#FBBC05" d="M5.28 14.29a7.2 7.2 0 0 1 0-4.58V6.62H1.29a12 12 0 0 0 0 10.76l3.99-3.09z" />
        <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.99 3.09c.95-2.85 3.6-4.96 6.72-4.96z" />
      </svg>
    );
  }

  // Gmail
  if (host === 'mail.google.com') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#EA4335" d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z" opacity="0.12" />
        <path fill="#4285F4" d="M2 8.2V18a2 2 0 0 0 2 2h2.5v-8.4L2 8.2z" />
        <path fill="#34A853" d="M22 8.2V18a2 2 0 0 1-2 2h-2.5v-8.4L22 8.2z" />
        <path fill="#FBBC05" d="M17.5 11.6L22 8.2V6a2 2 0 0 0-3.2-1.6l-1.3 1v6.2z" />
        <path fill="#EA4335" d="M6.5 11.6V5.4L12 9.6l5.5-4.2v6.2L12 15.8l-5.5-4.2z" />
        <path fill="#C5221F" d="M2 8.2V6a2 2 0 0 1 3.2-1.6l1.3 1v6.2L2 8.2z" />
      </svg>
    );
  }

  // GitLab
  if (host.includes('gitlab.')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#E24329" d="M12 21.42l3.68-11.34H8.32L12 21.42z" />
        <path fill="#FC6D26" d="M12 21.42L8.32 10.08H3.16L12 21.42z" />
        <path fill="#FCA326" d="M3.16 10.08L2.04 13.52a.76.76 0 0 0 .28.85L12 21.42 3.16 10.08z" />
        <path fill="#E24329" d="M3.16 10.08h5.16L6.1 3.26a.38.38 0 0 0-.72 0L3.16 10.08z" />
        <path fill="#FC6D26" d="M12 21.42l3.68-11.34h5.16L12 21.42z" />
        <path fill="#FCA326" d="M20.84 10.08l1.12 3.44a.76.76 0 0 1-.28.85L12 21.42l8.84-11.34z" />
        <path fill="#E24329" d="M20.84 10.08h-5.16l2.22-6.82a.38.38 0 0 1 .72 0l2.22 6.82z" />
      </svg>
    );
  }

  // GitHub
  if (host === 'github.com' || host.endsWith('.github.com')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="#181717" aria-hidden="true">
        <path d="M12 .5A11.5 11.5 0 0 0 .5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55v-1.94c-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.8 1.19 1.83 1.19 3.08 0 4.41-2.69 5.39-5.26 5.67.41.36.79 1.07.79 2.15v3.19c0 .31.21.67.8.55A11.5 11.5 0 0 0 23.5 12 11.5 11.5 0 0 0 12 .5z" />
      </svg>
    );
  }

  // Notion
  if (host.includes('notion.so') || host.includes('notion.site')) {
    return (
      <svg width="23" height="23" viewBox="0 0 24 24" fill="#18181b" aria-hidden="true">
        <path d="M4.46 4.22c.78.63 1.07.58 2.54.48l13.8-.83c.3 0 .05-.29-.05-.34L18.45 1.9c-.68-.53-1.56-1.12-3.27-.98L1.82 1.9c-.49.05-.59.29-.39.49l3.03 1.83zm.83 3.22v14.48c0 .78.39 1.07 1.27 1.02l15.17-.88c.88-.05.98-.58.98-1.22V6.47c0-.63-.24-.97-.78-.92l-15.86.92c-.59.05-.78.34-.78.97zm14.98.78c.1.44 0 .88-.44.93l-.73.15v10.67c-.63.34-1.22.54-1.71.54-.78 0-.98-.24-1.56-.98l-4.78-7.5v7.26l1.51.34s0 .88-1.22.88l-3.37.19c-.1-.19 0-.68.34-.78l.88-.24V10.1l-1.22-.1c-.1-.44.15-1.07.83-1.12l3.61-.24 4.98 7.6V9.51l-1.27-.15c-.1-.54.29-.93.78-.98l3.38-.16z" />
      </svg>
    );
  }

  // Telegram
  if (host.includes('telegram.org') || host === 't.me') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="11" fill="#26A5E4" />
        <path fill="#ffffff" d="M16.95 7.45l-1.75 8.58c-.13.6-.49.74-.99.46l-2.74-2.02-1.32 1.27c-.15.15-.27.27-.55.27l.2-2.79 5.08-4.59c.22-.2-.05-.31-.34-.11l-6.28 3.95-2.7-.85c-.59-.18-.6-.59.12-.87l10.56-4.07c.49-.18.92.11.71.76z" />
      </svg>
    );
  }

  // ChatGPT / OpenAI
  if (host.includes('chatgpt.com') || host.includes('openai.com')) {
    return (
      <svg width="23" height="23" viewBox="0 0 24 24" fill="#18181b" aria-hidden="true">
        <path d="M21.55 10.004a5.416 5.416 0 00-.478-4.501c-1.217-2.09-3.662-3.166-6.05-2.66A5.59 5.59 0 0010.831 1C8.39.995 6.224 2.546 5.473 4.838A5.553 5.553 0 001.76 7.496a5.487 5.487 0 00.691 6.5 5.416 5.416 0 00.477 4.502c1.217 2.09 3.662 3.165 6.05 2.66A5.586 5.586 0 0013.168 23c2.443.006 4.61-1.546 5.361-3.84a5.553 5.553 0 003.715-2.66 5.488 5.488 0 00-.693-6.497zm-8.381 11.558a4.199 4.199 0 01-2.675-.954l.132-.074 4.44-2.53a.71.71 0 00.364-.623v-6.176l1.877 1.069a.065.065 0 01.036.05v5.115c-.003 2.274-1.87 4.118-4.174 4.123zM4.192 17.78a4.059 4.059 0 01-.498-2.763l.131.078 4.44 2.53a.731.731 0 00.73 0l5.42-3.088v2.138a.068.068 0 01-.027.057L9.9 19.288c-1.999 1.136-4.552.46-5.707-1.51zM3.023 8.216A4.15 4.15 0 015.198 6.41l-.002.151v5.06a.711.711 0 00.364.624l5.42 3.087-1.876 1.07a.067.067 0 01-.063.005l-4.489-2.559c-1.995-1.14-2.679-3.658-1.53-5.63zm15.417 3.54l-5.42-3.088L14.896 7.6a.067.067 0 01.063-.006l4.489 2.557c1.998 1.14 2.683 3.662 1.529 5.633a4.163 4.163 0 01-2.174 1.807V12.38a.71.71 0 00-.363-.623zm1.867-2.773l-.132-.078-4.44-2.53a.731.731 0 00-.729 0l-5.42 3.088V7.325a.068.068 0 01.027-.057L14.1 4.713c2-1.137 4.555-.46 5.707 1.513.487.833.664 1.809.499 2.757zm-11.741 3.81l-1.877-1.068a.065.065 0 01-.036-.051V6.559c.001-2.277 1.873-4.122 4.181-4.12.976 0 1.92.338 2.671.954l-.131.073-4.44 2.53a.71.71 0 00-.365.623l-.003 6.173zm1.02-2.168L12 9.25l2.414 1.375v2.75L12 14.75l-2.415-1.375v-2.75z" />
      </svg>
    );
  }

  // Facebook
  if (host.includes('facebook.com')) {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="11" fill="#1877F2" />
        <path fill="#ffffff" d="M15.4 12.8l.4-2.6h-2.5V8.5c0-.7.35-1.4 1.45-1.4H16V4.9s-1.05-.18-2.05-.18c-2.1 0-3.45 1.27-3.45 3.56v1.92H8.2v2.6h2.3V19h2.8v-6.2h2.1z" />
      </svg>
    );
  }

  // YouTube
  if (host.includes('youtube.com') || host === 'youtu.be') {
    return (
      <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="2" y="5" width="20" height="14" rx="4" fill="#FF0000" />
        <path fill="#ffffff" d="M10 9.2v5.6l5-2.8-5-2.8z" />
      </svg>
    );
  }

  // Real website favicon cached by our local daemon (for ANY custom URL!)
  if (host && !imgFailed) {
    return (
      <img
        src={api.getFaviconUrl(url)}
        alt=""
        width={24}
        height={24}
        style={{ width: 24, height: 24, objectFit: 'contain', borderRadius: 4 }}
        onError={() => setImgFailed(true)}
      />
    );
  }

  return <span style={{ color: color || '#18181b', fontWeight: 700 }}>{getShortcutMonogram(title)}</span>;
}
