import type { QuickShortcut } from '../../../shared/types';

const STORAGE_KEY = 'my-tasks-quick-shortcuts';

export const DEFAULT_SHORTCUTS: QuickShortcut[] = [
  { id: 'google', title: 'Google', url: 'https://www.google.com', color: '#4285f4' },
  { id: 'gmail', title: 'Gmail', url: 'https://mail.google.com', color: '#ea4335' },
  { id: 'gitlab', title: 'GitLab', url: 'https://gitlab.com', color: '#fc6d26' },
  { id: 'github', title: 'GitHub', url: 'https://github.com', color: '#24292f' },
  { id: 'notion', title: 'Notion', url: 'https://www.notion.so', color: '#18181b' },
  { id: 'telegram', title: 'Telegram', url: 'https://web.telegram.org', color: '#26a5e4' },
  { id: 'chatgpt', title: 'ChatGPT', url: 'https://chatgpt.com', color: '#10a37f' },
];

export function loadShortcuts(): QuickShortcut[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SHORTCUTS;
    const parsed = JSON.parse(raw) as QuickShortcut[];
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // ignore
  }
  return DEFAULT_SHORTCUTS;
}

export function saveShortcuts(items: QuickShortcut[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function getShortcutMonogram(title: string): string {
  const clean = title.trim();
  if (!clean) return '?';
  const words = clean.split(/\s+/);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return clean.slice(0, 2).toUpperCase();
}
