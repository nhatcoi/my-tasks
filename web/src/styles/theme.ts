/**
 * Paseo Design System Tokens & Wallpaper Manager.
 */

export type PaseoTint = 'paseo' | 'zinc' | 'midnight' | 'claude' | 'ghostty';

export type WallpaperPreset = 'alpine' | 'aurora' | 'dusk' | 'nordic' | 'minimal' | 'custom';

export interface PaseoTintPreset {
  id: PaseoTint;
  label: string;
  accent: string;
}

export const PASEO_TINT_PRESETS: PaseoTintPreset[] = [
  { id: 'paseo', label: 'Paseo', accent: '#20744A' },
  { id: 'zinc', label: 'Zinc', accent: '#a1a1aa' },
  { id: 'midnight', label: 'Midnight', accent: '#3b6fcf' },
  { id: 'claude', label: 'Claude', accent: '#d97757' },
  { id: 'ghostty', label: 'Ghostty', accent: '#3570e0' },
];

export const WALLPAPER_PRESETS: Array<{
  id: Exclude<WallpaperPreset, 'custom'>;
  label: string;
  previewCss: string;
}> = [
  {
    id: 'alpine',
    label: 'Alpine',
    previewCss: 'url("./wallpapers/alpine-twilight.jpg") center / cover',
  },
  {
    id: 'aurora',
    label: 'Aurora',
    previewCss:
      'radial-gradient(circle at 20% 20%, rgba(32,116,74,0.7), transparent 60%), radial-gradient(circle at 80% 30%, rgba(59,111,207,0.65), transparent 60%), linear-gradient(180deg, #0d141c, #141c24)',
  },
  {
    id: 'dusk',
    label: 'Dusk',
    previewCss:
      'radial-gradient(ellipse at 50% 62%, rgba(245,158,11,0.55), transparent 55%), linear-gradient(180deg, #1b2234 0%, #3d354b 52%, #191a24 100%)',
  },
  {
    id: 'nordic',
    label: 'Nordic',
    previewCss:
      'radial-gradient(ellipse at 70% 20%, rgba(96,165,250,0.38), transparent 58%), linear-gradient(180deg, #111827 0%, #1e293b 55%, #0f172a 100%)',
  },
  {
    id: 'minimal',
    label: 'Solid',
    previewCss: 'linear-gradient(135deg, #181b1a, #272a29)',
  },
];

const TINT_KEY = 'paseo-tint';
const WALLPAPER_KEY = 'copilot-wallpaper';
const CUSTOM_WP_KEY = 'copilot-wallpaper-custom';

export function readStoredTint(): PaseoTint {
  try {
    const val = localStorage.getItem(TINT_KEY) as PaseoTint | null;
    if (val && PASEO_TINT_PRESETS.some((p) => p.id === val)) return val;
  } catch {
    // ignore
  }
  return 'paseo';
}

export function applyPaseoTint(tint: PaseoTint): void {
  document.documentElement.setAttribute('data-paseo-tint', tint);
  try {
    localStorage.setItem(TINT_KEY, tint);
  } catch {
    // ignore
  }
}

export function readStoredWallpaper(): WallpaperPreset {
  try {
    const val = localStorage.getItem(WALLPAPER_KEY) as WallpaperPreset | null;
    if (
      val === 'alpine' ||
      val === 'aurora' ||
      val === 'dusk' ||
      val === 'nordic' ||
      val === 'minimal' ||
      val === 'custom'
    ) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'alpine';
}

export function applyWallpaperPreset(preset: WallpaperPreset): void {
  try {
    localStorage.setItem(WALLPAPER_KEY, preset);
  } catch {
    // ignore
  }
}

export function readCustomWallpaper(): string {
  try {
    return localStorage.getItem(CUSTOM_WP_KEY) || '';
  } catch {
    return '';
  }
}

export function saveCustomWallpaper(value: string): void {
  try {
    if (!value.trim()) {
      localStorage.removeItem(CUSTOM_WP_KEY);
    } else {
      localStorage.setItem(CUSTOM_WP_KEY, value.trim());
    }
  } catch {
    throw new Error('Image is too large for local storage. Try a smaller image or paste a URL.');
  }
}

/**
 * Compresses an uploaded image to <= 1920px JPEG data URL so it loads instantly
 * offline in both Web UI and Chrome/Edge New Tab extension.
 */
export async function compressWallpaperFile(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read image file.'));
      el.src = objectUrl;
    });

    const maxW = 1920;
    const scale = img.width > maxW ? maxW / img.width : 1;
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Browser does not support canvas image processing.');
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.84);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
