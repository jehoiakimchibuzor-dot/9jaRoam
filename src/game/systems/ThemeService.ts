export type ThemeName = 'dark' | 'light';

/** The app now uses a single fixed appearance for all glass UI. */
export function getTheme(): ThemeName {
  return 'dark';
}

/** Apply the fixed glass appearance and discard any legacy theme preference. */
export function initTheme(): void {
  try {
    window.localStorage.removeItem('9ja_roam_theme_v1');
  } catch {
    // Theme persistence is optional; the fixed appearance applies in memory.
  }
  document.documentElement.dataset.theme = 'dark';
  document.documentElement.dataset.themePreference = 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0a0d12');
}
