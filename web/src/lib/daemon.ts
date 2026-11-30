/**
 * Resolves the My Tasks local daemon URL cleanly across both:
 * 1. Direct Web UI (http://127.0.0.1:3010 or Vite dev proxy -> relative paths "")
 * 2. Chrome / Edge Manifest V3 New Tab & Side Panel Extension (chrome-extension:// -> configurable localhost daemon)
 */

const STORAGE_KEY = 'my-tasks-daemon-url';
const DEFAULT_EXTENSION_DAEMON = 'http://127.0.0.1:3010';

export function isExtensionContext(): boolean {
  return (
    typeof window !== 'undefined' &&
    (window.location.protocol === 'chrome-extension:' ||
      window.location.protocol === 'moz-extension:' ||
      window.location.protocol === 'extension:')
  );
}

export function getDaemonBaseUrl(): string {
  try {
    const custom = localStorage.getItem(STORAGE_KEY)?.trim();
    if (custom) return custom.replace(/\/+$/, '');
  } catch {
    // ignore
  }
  return isExtensionContext() ? DEFAULT_EXTENSION_DAEMON : '';
}

export function setDaemonBaseUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (!clean) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, clean);
    }
    const chromeApi = (globalThis as unknown as {
      chrome?: { storage?: { local?: { set: (obj: Record<string, string>) => void } } };
    }).chrome;
    chromeApi?.storage?.local?.set({ daemonUrl: clean || DEFAULT_EXTENSION_DAEMON });
  } catch {
    // ignore
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getDaemonBaseUrl();
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export function resolveAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  if (isExtensionContext()) {
    return `./${clean}`;
  }
  return `./${clean}`;
}
