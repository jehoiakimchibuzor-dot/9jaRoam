export type ThemeName = 'dark' | 'light';
export type ThemePreference = 'default' | ThemeName;

export interface ThemeState {
  /** What the player chose. `default` follows the device setting. */
  preference: ThemePreference;
  /** The theme currently painted in the UI. */
  resolved: ThemeName;
}

export const THEME_STORAGE_KEY = '9ja_roam_theme_v1';

const listeners = new Set<(state: ThemeState) => void>();
let preference: ThemePreference | null = null;
let resolvedTheme: ThemeName = 'dark';
let systemWatcher: MediaQueryList | null = null;

function isThemeName(value: string | null): value is ThemeName {
  return value === 'dark' || value === 'light';
}

function readPreference(): ThemePreference {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeName(saved) || saved === 'default' ? saved : 'default';
  } catch {
    return 'default';
  }
}

function systemPrefersLight(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches;
}

function resolve(pref: ThemePreference): ThemeName {
  return pref === 'default' ? (systemPrefersLight() ? 'light' : 'dark') : pref;
}

function themeMetaColor(theme: ThemeName): string {
  return theme === 'light' ? '#f7f4ea' : '#0a0d12';
}

function emit(): void {
  const state = getThemeState();
  for (const listener of listeners) listener(state);
}

function paint(): void {
  resolvedTheme = resolve(preference ?? 'default');
  document.documentElement.dataset.theme = resolvedTheme;
  document.documentElement.dataset.themePreference = preference ?? 'default';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeMetaColor(resolvedTheme));
  emit();
}

function watchSystemTheme(): void {
  if (typeof window.matchMedia !== 'function') return;
  systemWatcher?.removeEventListener('change', onSystemThemeChange);
  systemWatcher = window.matchMedia('(prefers-color-scheme: light)');
  systemWatcher.addEventListener('change', onSystemThemeChange);
}

function onSystemThemeChange(): void {
  if ((preference ?? 'default') === 'default') paint();
}

export function getThemeState(): ThemeState {
  if (!preference) preference = readPreference();
  return { preference, resolved: resolvedTheme };
}

/** The resolved theme, for code that only needs dark vs light. */
export function getTheme(): ThemeName {
  return getThemeState().resolved;
}

export function getThemePreference(): ThemePreference {
  return getThemeState().preference;
}

/** Apply the stored preference early so the first frame never flashes. */
export function initTheme(): ThemeState {
  preference = readPreference();
  watchSystemTheme();
  paint();
  return getThemeState();
}

export function setThemePreference(next: ThemePreference): ThemeState {
  preference = next;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Storage can be unavailable in private mode; the in-memory theme still applies.
  }
  paint();
  return getThemeState();
}

export function setTheme(theme: ThemeName): ThemeState {
  return setThemePreference(theme);
}

export function toggleTheme(): ThemeName {
  return setThemePreference(getTheme() === 'dark' ? 'light' : 'dark').resolved;
}

export function subscribeTheme(listener: (state: ThemeState) => void): () => void {
  listeners.add(listener);
  listener(getThemeState());
  return () => listeners.delete(listener);
}

function normalizePreference(value: string | undefined): ThemePreference {
  return value === 'default' || isThemeName(value ?? null) ? (value as ThemePreference) : 'default';
}

/** Wire every `[data-theme-set]` button, including the pre-game auth switch. */
export function bindThemeButtons(): void {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-theme-set]'));
  for (const button of buttons) {
    button.addEventListener('click', () => {
      setThemePreference(normalizePreference(button.dataset.themeSet));
    });
  }
  subscribeTheme((state) => {
    for (const button of buttons) {
      const selected = normalizePreference(button.dataset.themeSet) === state.preference;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  });
}
