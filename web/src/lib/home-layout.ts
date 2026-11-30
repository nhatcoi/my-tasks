export interface HomeLayoutConfig {
  showGreeting: boolean;
  showTasks: boolean;
  showSearch: boolean;
  showShortcuts: boolean;
  showNews: boolean;
}

export const HOME_LAYOUT_STORAGE_KEY = 'my-tasks.home-layout.v1';

export const DEFAULT_HOME_LAYOUT: HomeLayoutConfig = {
  showGreeting: true,
  showTasks: true,
  showSearch: true,
  showShortcuts: true,
  showNews: true,
};

import type { TranslationKey } from '../i18n';

export const HOME_LAYOUT_ITEMS: Array<{ key: keyof HomeLayoutConfig; labelKey: TranslationKey }> = [
  { key: 'showGreeting', labelKey: 'settings.layoutGreeting' },
  { key: 'showTasks', labelKey: 'settings.layoutTasks' },
  { key: 'showSearch', labelKey: 'settings.layoutSearch' },
  { key: 'showShortcuts', labelKey: 'settings.layoutShortcuts' },
  { key: 'showNews', labelKey: 'settings.layoutNews' },
];

export function loadHomeLayout(): HomeLayoutConfig {
  try {
    const raw = localStorage.getItem(HOME_LAYOUT_STORAGE_KEY);
    if (!raw) return DEFAULT_HOME_LAYOUT;
    const parsed = JSON.parse(raw) as Partial<HomeLayoutConfig>;
    return {
      showGreeting: typeof parsed.showGreeting === 'boolean' ? parsed.showGreeting : true,
      showTasks: typeof parsed.showTasks === 'boolean' ? parsed.showTasks : true,
      showSearch: typeof parsed.showSearch === 'boolean' ? parsed.showSearch : true,
      showShortcuts: typeof parsed.showShortcuts === 'boolean' ? parsed.showShortcuts : true,
      showNews: typeof parsed.showNews === 'boolean' ? parsed.showNews : true,
    };
  } catch {
    return DEFAULT_HOME_LAYOUT;
  }
}

export function saveHomeLayout(cfg: HomeLayoutConfig): void {
  try {
    localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage quota errors
  }
}
