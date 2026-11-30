import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../db.js';

function getFaviconCacheDir(): string {
  const dir = path.join(getDataDir(), 'favicons');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sanitizeDomain(input: string): string | null {
  try {
    const urlStr = /^https?:\/\//i.test(input) ? input : `https://${input}`;
    const host = new URL(urlStr).hostname.toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

/**
 * Fetches & locally caches a crisp 64x64 favicon for any website domain.
 */
export async function fetchCachedFavicon(rawUrl: string): Promise<{ data: Buffer; contentType: string } | null> {
  const domain = sanitizeDomain(rawUrl);
  if (!domain) return null;

  const cacheFile = path.join(getFaviconCacheDir(), `${domain}.png`);
  if (fs.existsSync(cacheFile)) {
    const stat = fs.statSync(cacheFile);
    // Cache for 14 days
    if (Date.now() - stat.mtimeMs < 14 * 24 * 3600 * 1000 && stat.size > 0) {
      return { data: fs.readFileSync(cacheFile), contentType: 'image/png' };
    }
  }

  const candidates = [
    `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`,
    `https://icons.duckduckgo.com/ip3/${encodeURIComponent(domain)}.ico`,
  ];

  for (const url of candidates) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 32) continue;
      const contentType = res.headers.get('content-type') || 'image/png';
      if (contentType.includes('png')) {
        fs.writeFileSync(cacheFile, buf);
      }
      return { data: buf, contentType };
    } catch {
      // try next candidate
    }
  }

  return null;
}
