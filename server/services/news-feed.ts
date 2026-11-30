import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from '../db.js';
import type { NewsCategory, NewsFeedSource, NewsItem } from '../../shared/types.js';

export const BUILTIN_NEWS_SOURCES: NewsFeedSource[] = [
  {
    id: 'vnexpress-sohoa',
    name: 'VnExpress Số Hóa',
    url: 'https://vnexpress.net/rss/so-hoa.rss',
    category: 'tech',
    enabled: true,
    builtin: true,
  },
  {
    id: 'tinhte',
    name: 'Tinh tế',
    url: 'https://tinhte.vn/rss',
    category: 'tech',
    enabled: true,
    builtin: true,
  },
  {
    id: 'theverge',
    name: 'The Verge',
    url: 'https://www.theverge.com/rss/index.xml',
    category: 'tech',
    enabled: true,
    builtin: true,
  },
  {
    id: 'techcrunch',
    name: 'TechCrunch',
    url: 'https://techcrunch.com/feed/',
    category: 'tech',
    enabled: false,
    builtin: true,
  },
  {
    id: 'vnexpress-vn',
    name: 'VnExpress',
    url: 'https://vnexpress.net/rss/tin-moi-nhat.rss',
    category: 'vn',
    enabled: true,
    builtin: true,
  },
  {
    id: 'tuoitre-vn',
    name: 'Tuổi Trẻ',
    url: 'https://tuoitre.vn/rss/tin-moi-nhat.rss',
    category: 'vn',
    enabled: true,
    builtin: true,
  },
  {
    id: 'cafef',
    name: 'CafeF',
    url: 'https://cafef.vn/trang-chu.rss',
    category: 'vn',
    enabled: false,
    builtin: true,
  },
  {
    id: 'hackernews',
    name: 'Hacker News',
    url: 'https://hnrss.org/frontpage?count=15',
    category: 'world',
    enabled: true,
    builtin: true,
  },
  {
    id: 'arstechnica',
    name: 'Ars Technica',
    url: 'https://feeds.arstechnica.com/arstechnica/technology-lab',
    category: 'world',
    enabled: true,
    builtin: true,
  },
];

let cachedItems: NewsItem[] = [];
let cachedAt = 0;
const CACHE_TTL_MS = 10 * 60 * 1000;

// In-memory cache for lazily discovered og:image thumbnails
const ogImageCache = new Map<string, string | null>();
// In-memory cache for proxied images
const imageProxyCache = new Map<string, { data: Buffer; contentType: string; cachedAt: number }>();
const IMAGE_PROXY_TTL_MS = 15 * 60 * 1000;
const MAX_PROXY_IMAGE_BYTES = 2 * 1024 * 1024;

function getSourcesPath(): string {
  return path.join(getDataDir(), 'news-sources.json');
}

export function listNewsSources(): NewsFeedSource[] {
  const filePath = getSourcesPath();
  if (!fs.existsSync(filePath)) {
    return BUILTIN_NEWS_SOURCES.map((s) => ({ ...s }));
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!Array.isArray(raw)) {
      return BUILTIN_NEWS_SOURCES.map((s) => ({ ...s }));
    }
    const savedById = new Map<string, NewsFeedSource>();
    const custom: NewsFeedSource[] = [];
    for (const item of raw) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as NewsFeedSource).id === 'string' &&
        typeof (item as NewsFeedSource).url === 'string'
      ) {
        const src = item as NewsFeedSource;
        savedById.set(src.id, src);
        if (!src.builtin && !BUILTIN_NEWS_SOURCES.some((b) => b.id === src.id)) {
          custom.push({
            id: src.id,
            name: src.name || extractDomain(src.url) || 'Custom RSS',
            url: src.url,
            category: src.category === 'tech' || src.category === 'vn' || src.category === 'world' ? src.category : 'tech',
            enabled: src.enabled !== false,
            builtin: false,
          });
        }
      }
    }
    const mergedBuiltins = BUILTIN_NEWS_SOURCES.map((b) => {
      const saved = savedById.get(b.id);
      return saved ? { ...b, enabled: saved.enabled !== false } : { ...b };
    });
    return [...mergedBuiltins, ...custom];
  } catch {
    return BUILTIN_NEWS_SOURCES.map((s) => ({ ...s }));
  }
}

function saveNewsSources(sources: NewsFeedSource[]): void {
  const filePath = getSourcesPath();
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(sources, null, 2) + '\n', 'utf8');
  // Invalidate news cache when source configuration changes
  cachedAt = 0;
}

export function toggleNewsSource(id: string, enabled: boolean): NewsFeedSource[] {
  const sources = listNewsSources();
  const idx = sources.findIndex((s) => s.id === id);
  if (idx === -1) {
    throw new Error(`News source "${id}" not found.`);
  }
  sources[idx] = { ...sources[idx], enabled };
  saveNewsSources(sources);
  return sources;
}

export function addCustomNewsSource(input: {
  name: string;
  url: string;
  category: Exclude<NewsCategory, 'all'>;
}): NewsFeedSource[] {
  const cleanUrl = input.url.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) {
    throw new Error('RSS URL must start with http:// or https://');
  }
  const cleanName = input.name.trim() || extractDomain(cleanUrl) || 'Custom RSS';
  const category =
    input.category === 'tech' || input.category === 'vn' || input.category === 'world'
      ? input.category
      : 'tech';

  const sources = listNewsSources();
  if (sources.some((s) => s.url.toLowerCase() === cleanUrl.toLowerCase())) {
    throw new Error('This RSS feed URL is already added.');
  }

  sources.push({
    id: `custom-${crypto.randomBytes(4).toString('hex')}`,
    name: cleanName,
    url: cleanUrl,
    category,
    enabled: true,
    builtin: false,
  });
  saveNewsSources(sources);
  return sources;
}

export function removeNewsSource(id: string): NewsFeedSource[] {
  const sources = listNewsSources();
  const target = sources.find((s) => s.id === id);
  if (!target) {
    throw new Error(`News source "${id}" not found.`);
  }
  if (target.builtin) {
    throw new Error('Built-in sources can be disabled instead of deleted.');
  }
  const next = sources.filter((s) => s.id !== id);
  saveNewsSources(next);
  return next;
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripHtml(html: string): string {
  return decodeEntities(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? decodeEntities(m[1]).trim() : '';
}

function normalizeImageUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  const clean = decodeEntities(rawUrl).trim();
  if (!/^https?:\/\//i.test(clean)) return null;
  // Filter out 1x1 tracking pixels / feedburner badges
  if (/feedburner\.com|doubleclick\.net|pixel\.gif|spacer\.gif/i.test(clean)) return null;
  return clean;
}

function extractImageUrl(block: string, rawDesc: string, rawContent: string): string | null {
  // 1. <media:content url="..."> or <media:thumbnail url="...">
  const media = block.match(/<media:(?:content|thumbnail)[^>]+url=["']([^"']+)["']/i);
  const mediaUrl = normalizeImageUrl(media?.[1]);
  if (mediaUrl) return mediaUrl;

  // 2. <enclosure url="..." type="image/..."> (handles &amp; inside query strings like vnecdn.net!)
  const encTag = block.match(/<enclosure\b[^>]*>/i)?.[0];
  if (encTag) {
    const encUrlRaw = encTag.match(/\burl=["']([^"']+)["']/i)?.[1];
    const encType = encTag.match(/\btype=["']([^"']+)["']/i)?.[1] ?? '';
    const encUrl = normalizeImageUrl(encUrlRaw);
    if (encUrl && (/^image\//i.test(encType) || /\.(jpg|jpeg|png|webp|gif)(\?|$)/i.test(encUrl))) {
      return encUrl;
    }
  }

  // 3. <img src="..."> inside description or content:encoded / Atom content
  for (const html of [rawDesc, rawContent]) {
    if (!html) continue;
    const decoded = decodeEntities(html);
    const img =
      decoded.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i) ??
      decoded.match(/<img[^>]+srcset=["']([^"'\s,]+)/i);
    const url = normalizeImageUrl(img?.[1]);
    if (url) return url;
  }

  return null;
}

function parseAtomLink(entry: string): string {
  const alt =
    entry.match(/<link[^>]+rel=["']alternate["'][^>]+href=["']([^"']+)["']/i)?.[1] ??
    entry.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']alternate["']/i)?.[1] ??
    entry.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1];
  return alt ? decodeEntities(alt).trim() : '';
}

function parseFeedXml(xml: string, feed: NewsFeedSource): NewsItem[] {
  const items: NewsItem[] = [];
  const isAtom = /<entry\b/i.test(xml) && !/<item\b/i.test(xml);
  const blocks = isAtom
    ? (xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [])
    : (xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? []);

  for (const raw of blocks.slice(0, 12)) {
    const title = stripHtml(extractTag(raw, 'title'));
    const link = isAtom
      ? parseAtomLink(raw)
      : extractTag(raw, 'link').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
    const rawDesc = extractTag(raw, 'description') || extractTag(raw, 'summary');
    const rawContent = extractTag(raw, 'content:encoded') || extractTag(raw, 'content');
    const pubRaw =
      extractTag(raw, 'pubDate') ||
      extractTag(raw, 'published') ||
      extractTag(raw, 'updated') ||
      extractTag(raw, 'dc:date');

    if (!title || !link || !/^https?:\/\//i.test(link)) continue;

    const parsedDate = pubRaw ? new Date(pubRaw) : new Date();
    const publishedAt = Number.isNaN(parsedDate.getTime())
      ? new Date().toISOString()
      : parsedDate.toISOString();

    let summary = stripHtml(rawDesc || rawContent).slice(0, 180);
    let stats: string | null = null;
    if (feed.id === 'hackernews' || feed.name === 'Hacker News') {
      const pts = summary.match(/Points:\s*(\d+)/i)?.[1];
      const cmts = summary.match(/#\s*Comments:\s*(\d+)/i)?.[1];
      stats = pts || cmts ? `${pts ?? 0} pts · ${cmts ?? 0} comments` : null;
      summary = '';
    }

    const imageUrl =
      feed.id === 'hackernews' ? null : extractImageUrl(raw, rawDesc, rawContent);

    items.push({
      id: `${feed.id}-${Buffer.from(link).toString('base64url').slice(0, 16)}`,
      title,
      url: link,
      summary,
      source: feed.name,
      sourceId: feed.id,
      domain: extractDomain(link),
      stats,
      category: feed.category,
      imageUrl,
      publishedAt,
    });
  }

  return items;
}

async function fetchOneFeed(feed: NewsFeedSource): Promise<NewsItem[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const res = await fetch(feed.url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const xml = await res.text();
    return parseFeedXml(xml, feed);
  } catch {
    return [];
  }
}

async function fetchOgImage(articleUrl: string): Promise<string | null> {
  if (ogImageCache.has(articleUrl)) {
    return ogImageCache.get(articleUrl) ?? null;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2800);
    const res = await fetch(articleUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    clearTimeout(timer);
    if (!res.ok) {
      ogImageCache.set(articleUrl, null);
      return null;
    }
    // Read only first ~24 KB where <head> meta tags live
    const html = (await res.text()).slice(0, 24_000);
    const match =
      html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ??
      html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ??
      html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
    const url = normalizeImageUrl(match?.[1]);
    ogImageCache.set(articleUrl, url);
    if (ogImageCache.size > 200) {
      const firstKey = ogImageCache.keys().next().value;
      if (firstKey) ogImageCache.delete(firstKey);
    }
    return url;
  } catch {
    ogImageCache.set(articleUrl, null);
    return null;
  }
}

export async function getNewsFeed(options?: {
  category?: NewsCategory;
  forceRefresh?: boolean;
  limit?: number;
}): Promise<{ items: NewsItem[]; updatedAt: string; sources: NewsFeedSource[] }> {
  const sources = listNewsSources();
  const enabledSources = sources.filter((s) => s.enabled);
  const force = Boolean(options?.forceRefresh);

  if (force || cachedItems.length === 0 || Date.now() - cachedAt > CACHE_TTL_MS) {
    const batches = await Promise.all(enabledSources.map(fetchOneFeed));
    const merged = batches.flat();

    // Deduplicate by URL and sort newest first
    const seen = new Set<string>();
    const unique: NewsItem[] = [];
    for (const item of merged) {
      if (seen.has(item.url)) continue;
      seen.add(item.url);
      unique.push(item);
    }
    unique.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

    // Opportunistically fetch og:image for up to 4 non-HN articles missing thumbnails
    const needOg = unique
      .filter((i) => !i.imageUrl && i.sourceId !== 'hackernews' && i.source !== 'Hacker News')
      .slice(0, 4);
    if (needOg.length > 0) {
      await Promise.all(
        needOg.map(async (item) => {
          const og = await fetchOgImage(item.url);
          if (og) item.imageUrl = og;
        })
      );
    }

    cachedItems = unique;
    cachedAt = Date.now();
  }

  const cat = options?.category ?? 'all';
  const limit = Math.max(1, Math.min(30, options?.limit ?? 14));

  let filtered: NewsItem[];
  if (cat === 'all') {
    // Interleave across enabled categories so "All" stays balanced
    const tech = cachedItems.filter((i) => i.category === 'tech');
    const vn = cachedItems.filter((i) => i.category === 'vn');
    const world = cachedItems.filter((i) => i.category === 'world');
    filtered = [];
    for (let i = 0; filtered.length < limit && i < 15; i++) {
      if (tech[i]) filtered.push(tech[i]);
      if (vn[i] && filtered.length < limit) filtered.push(vn[i]);
      if (world[i] && filtered.length < limit) filtered.push(world[i]);
    }
  } else {
    filtered = cachedItems.filter((i) => i.category === cat).slice(0, limit);
  }

  return {
    items: filtered,
    updatedAt: cachedAt ? new Date(cachedAt).toISOString() : new Date().toISOString(),
    sources,
  };
}

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h === '::1' ||
    h === '0.0.0.0' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  ) {
    return true;
  }
  return false;
}

export async function proxyNewsImage(
  rawUrl: string
): Promise<{ data: Buffer; contentType: string } | null> {
  const clean = normalizeImageUrl(rawUrl);
  if (!clean) return null;

  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || isBlockedHost(parsed.hostname)) {
    return null;
  }

  const cached = imageProxyCache.get(clean);
  if (cached && Date.now() - cached.cachedAt < IMAGE_PROXY_TTL_MS) {
    return { data: cached.data, contentType: cached.contentType };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(clean, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: `${parsed.protocol}//${parsed.hostname}/`,
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ct.startsWith('image/')) return null;

    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0 || ab.byteLength > MAX_PROXY_IMAGE_BYTES) return null;
    const buf = Buffer.from(ab);

    imageProxyCache.set(clean, { data: buf, contentType: ct, cachedAt: Date.now() });
    if (imageProxyCache.size > 120) {
      const oldest = imageProxyCache.keys().next().value;
      if (oldest) imageProxyCache.delete(oldest);
    }
    return { data: buf, contentType: ct };
  } catch {
    return null;
  }
}
