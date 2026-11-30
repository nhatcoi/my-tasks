import { createCapture } from './captures.js';
import { getInternalSettings, setSetting } from './settings.js';
import type { Capture } from '../../shared/types.js';

const NOTION_VERSION = '2022-06-28';

interface NotionRichText {
  plain_text?: string;
}

interface NotionProperty {
  type?: string;
  title?: NotionRichText[];
  rich_text?: NotionRichText[];
  select?: { name?: string } | null;
  status?: { name?: string } | null;
  multi_select?: Array<{ name?: string }>;
  date?: { start?: string; end?: string | null } | null;
  people?: Array<{ name?: string }>;
  checkbox?: boolean;
  url?: string | null;
  number?: number | null;
}

interface NotionPage {
  id: string;
  url?: string;
  created_time?: string;
  last_edited_time?: string;
  properties?: Record<string, NotionProperty>;
}

/**
 * Extracts clean 32-char Notion ID from raw UUID or full Notion database/page URL.
 */
export function parseNotionIds(raw: string): string[] {
  const entries = raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const ids: string[] = [];
  for (const entry of entries) {
    // Strip query string if URL
    const noQuery = entry.split('?')[0];
    // Match 32 hex chars (with or without hyphens)
    const match = noQuery.match(
      /([0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12})/
    );
    if (match) {
      ids.push(match[1]);
    }
  }
  return Array.from(new Set(ids));
}

function readRichText(items?: NotionRichText[]): string {
  if (!Array.isArray(items)) return '';
  return items.map((i) => i.plain_text ?? '').join('').trim();
}

function formatNotionPropertyValue(prop: NotionProperty): string | null {
  switch (prop.type) {
    case 'title':
      return readRichText(prop.title) || null;
    case 'rich_text':
      return readRichText(prop.rich_text) || null;
    case 'status':
      return prop.status?.name ?? null;
    case 'select':
      return prop.select?.name ?? null;
    case 'multi_select':
      return prop.multi_select?.length
        ? prop.multi_select.map((m) => m.name).filter(Boolean).join(', ')
        : null;
    case 'date':
      if (!prop.date?.start) return null;
      return prop.date.end ? `${prop.date.start} → ${prop.date.end}` : prop.date.start;
    case 'people':
      return prop.people?.length
        ? prop.people.map((p) => p.name).filter(Boolean).join(', ')
        : null;
    case 'checkbox':
      return prop.checkbox ? 'Yes' : null;
    case 'url':
      return prop.url ?? null;
    case 'number':
      return typeof prop.number === 'number' ? String(prop.number) : null;
    default:
      return null;
  }
}

async function fetchPageSnippet(token: string, pageId: string): Promise<string> {
  try {
    const res = await fetch(
      `https://api.notion.com/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=12`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': NOTION_VERSION,
        },
      }
    );
    if (!res.ok) return '';
    const data = (await res.json()) as {
      results?: Array<{ type?: string; [k: string]: unknown }>;
    };
    const lines: string[] = [];
    for (const block of data.results ?? []) {
      const t = block.type;
      if (!t) continue;
      const payload = block[t] as { rich_text?: NotionRichText[] } | undefined;
      const text = readRichText(payload?.rich_text);
      if (text) lines.push(text);
    }
    return lines.join('\n').slice(0, 600);
  } catch {
    return '';
  }
}

export interface NotionSyncResult {
  syncedDatabases: number;
  scannedPages: number;
  createdCaptures: Capture[];
  skippedDuplicates: number;
  errors: string[];
}

export async function syncNotionDatabases(): Promise<NotionSyncResult> {
  const settings = getInternalSettings();
  const token = settings.notionToken.trim();
  const dbIds = parseNotionIds(settings.notionDatabaseIds);

  if (!token) {
    throw new Error('Notion Integration Token is not configured in Settings.');
  }
  if (!dbIds.length) {
    throw new Error('No Notion Database ID or URL configured in Settings.');
  }

  const createdCaptures: Capture[] = [];
  let scannedPages = 0;
  let skippedDuplicates = 0;
  const errors: string[] = [];

  for (const dbId of dbIds) {
    try {
      // Fetch database title first for clear sender label
      let dbTitle = 'Notion Database';
      const metaRes = await fetch(`https://api.notion.com/v1/databases/${encodeURIComponent(dbId)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Notion-Version': NOTION_VERSION,
        },
      });
      if (metaRes.ok) {
        const meta = (await metaRes.json()) as { title?: NotionRichText[] };
        const parsedTitle = readRichText(meta.title);
        if (parsedTitle) dbTitle = parsedTitle;
      }

      const res = await fetch(
        `https://api.notion.com/v1/databases/${encodeURIComponent(dbId)}/query`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            page_size: 25,
            sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
          }),
        }
      );

      if (!res.ok) {
        const errBody = await res.text();
        errors.push(`Database ${dbId.slice(0, 8)} error (${res.status}): ${errBody.slice(0, 180)}`);
        continue;
      }

      const data = (await res.json()) as { results?: NotionPage[] };
      const pages = data.results ?? [];
      scannedPages += pages.length;

      for (const page of pages) {
        const props = page.properties ?? {};
        let pageTitle = 'Notion Item';
        const propLines: string[] = [];

        for (const [name, prop] of Object.entries(props)) {
          const val = formatNotionPropertyValue(prop);
          if (!val) continue;
          if (prop.type === 'title') {
            pageTitle = val;
          } else {
            propLines.push(`${name}: ${val}`);
          }
        }

        const externalId = `notion:${page.id}:${page.last_edited_time ?? ''}`;
        const snippet = await fetchPageSnippet(token, page.id);
        const contentParts = [
          `[Notion: ${dbTitle}] ${pageTitle}`,
          propLines.length ? propLines.join(' | ') : '',
          snippet ? `\nContent:\n${snippet}` : '',
        ].filter(Boolean);

        const { capture, created } = createCapture({
          source: 'notion',
          externalId,
          sender: dbTitle,
          content: contentParts.join('\n'),
          sourceUrl: page.url ?? null,
          metadata: {
            notionPageId: page.id,
            notionDatabaseId: dbId,
            lastEditedTime: page.last_edited_time,
          },
        });

        if (created) {
          createdCaptures.push(capture);
        } else {
          skippedDuplicates++;
        }
      }
    } catch (err) {
      errors.push(`Database ${dbId.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  setSetting('notionLastSyncAt', new Date().toISOString());

  return {
    syncedDatabases: dbIds.length,
    scannedPages,
    createdCaptures,
    skippedDuplicates,
    errors,
  };
}

export async function testNotionConnection(): Promise<{ ok: boolean; message: string }> {
  const settings = getInternalSettings();
  const token = settings.notionToken.trim();
  if (!token) {
    return { ok: false, message: 'Notion Integration Token is missing.' };
  }

  try {
    const res = await fetch('https://api.notion.com/v1/users/me', {
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      return { ok: false, message: `Notion error (${res.status}): ${errText.slice(0, 200)}` };
    }
    const me = (await res.json()) as { name?: string; bot?: { owner?: { workspace?: boolean } } };
    const dbCount = parseNotionIds(settings.notionDatabaseIds).length;
    return {
      ok: true,
      message: `Connected to Notion (${me.name || 'Bot'}) — ${dbCount} database(s) configured.`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}
