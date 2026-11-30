// Manifest V3 Service Worker for My Tasks (Chrome & Microsoft Edge)
// Ephemeral by design: reads daemonUrl from chrome.storage.local on every event.

const DEFAULT_DAEMON_URL = 'http://127.0.0.1:3010';
const MENU_CAPTURE_ID = 'my-tasks-save-to-inbox';

async function getDaemonUrl() {
  try {
    const { daemonUrl } = await chrome.storage.local.get('daemonUrl');
    return (daemonUrl || DEFAULT_DAEMON_URL).replace(/\/+$/, '');
  } catch {
    return DEFAULT_DAEMON_URL;
  }
}

async function setupExtensionFeatures() {
  try {
    if (chrome.sidePanel?.setPanelBehavior) {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    }
  } catch (err) {
    console.warn('[My Tasks SW] sidePanel setup skipped:', err);
  }

  try {
    await chrome.contextMenus.removeAll();
    chrome.contextMenus.create({
      id: MENU_CAPTURE_ID,
      title: 'Save to My Tasks Inbox',
      contexts: ['selection', 'link', 'page'],
    });
  } catch (err) {
    console.warn('[My Tasks SW] contextMenus setup error:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void setupExtensionFeatures();
});

chrome.runtime.onStartup.addListener(() => {
  void setupExtensionFeatures();
});

async function flashBadge(text, color) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text });
    chrome.alarms?.clear?.('clear-badge');
  } catch {
    // ignore if badge unavailable
  }
}

async function showNotification(title, message) {
  try {
    await chrome.notifications.create(`my-tasks-${Date.now()}`, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title,
      message,
    });
  } catch (err) {
    console.warn('[My Tasks SW] notification failed:', err);
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_CAPTURE_ID) return;

  const pageUrl = info.linkUrl || info.pageUrl || tab?.url || '';
  const pageTitle = tab?.title || '';
  const selected = (info.selectionText || '').trim();

  let source = 'manual';
  if (/notion\.so|notion\.site/i.test(pageUrl)) source = 'notion';
  else if (/telegram\.org|t\.me/i.test(pageUrl)) source = 'telegram';

  const content = selected || pageTitle || pageUrl;
  if (!content) return;

  const daemonUrl = await getDaemonUrl();

  try {
    const res = await fetch(`${daemonUrl}/api/captures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source,
        sender: pageTitle ? `Web: ${pageTitle.slice(0, 60)}` : 'Browser',
        content,
        sourceUrl: pageUrl || undefined,
      }),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    const data = await res.json();
    await flashBadge('OK', '#20744A');
    await showNotification(
      'Saved to My Tasks Inbox',
      `#${data.capture?.id ?? ''} (${source}): ${content.slice(0, 100)}`
    );
  } catch (err) {
    await flashBadge('!', '#c64f43');
    await showNotification(
      'Cannot connect to My Tasks Daemon',
      `Make sure the server is running at ${daemonUrl}. (${err instanceof Error ? err.message : String(err)})`
    );
  }
});
