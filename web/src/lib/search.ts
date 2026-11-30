/**
 * Runs a web search in a NEW TAB using the browser's active default search engine:
 * - In Chrome / Edge MV3 Extension: uses `chrome.search.query({ text, disposition: 'NEW_TAB' })`
 *   which automatically respects whichever search engine the browser is configured with.
 * - On direct localhost web: opens a new tab with the detected browser default engine (Edge -> Bing, else Google).
 */
export function runBrowserSearchInNewTab(rawQuery: string): void {
  const query = rawQuery.trim();
  if (!query) return;

  // Direct URL navigation if the user entered a URL or domain
  if (/^https?:\/\//i.test(query)) {
    window.open(query, '_blank', 'noopener,noreferrer');
    return;
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(query) && !query.includes(' ')) {
    window.open(`https://${query}`, '_blank', 'noopener,noreferrer');
    return;
  }

  const chromeSearch = (
    globalThis as unknown as {
      chrome?: {
        search?: {
          query?: (
            info: { text: string; disposition?: 'CURRENT_TAB' | 'NEW_TAB' | 'NEW_WINDOW' },
            cb?: () => void
          ) => void;
        };
      };
    }
  ).chrome?.search;

  if (chromeSearch?.query) {
    try {
      chromeSearch.query({ text: query, disposition: 'NEW_TAB' });
      return;
    } catch {
      // fall back to window.open
    }
  }

  // Fallback when opened as regular webpage (outside extension)
  const isEdge = typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent);
  const searchUrl = isEdge
    ? `https://www.bing.com/search?q=${encodeURIComponent(query)}`
    : `https://www.google.com/search?q=${encodeURIComponent(query)}`;
  window.open(searchUrl, '_blank', 'noopener,noreferrer');
}

export function getSearchEngineLabel(): string {
  const hasChromeSearch = Boolean(
    (globalThis as unknown as { chrome?: { search?: { query?: unknown } } }).chrome?.search?.query
  );
  if (hasChromeSearch) return 'Browser';
  const isEdge = typeof navigator !== 'undefined' && /\bEdg\//.test(navigator.userAgent);
  return isEdge ? 'Bing' : 'Google';
}
