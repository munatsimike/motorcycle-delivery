export type AppearanceMode = 'system' | 'light' | 'dark';
export type ColorScheme = 'light' | 'dark';

export const LIGHT_SYSTEM_BAR = '#ffffff';
export const DARK_SYSTEM_BAR = '#101614';
export const WELCOME_STATUS_BAR = '#f1f7f3';

export function systemBarColor(scheme: ColorScheme): string {
  return scheme === 'dark' ? DARK_SYSTEM_BAR : LIGHT_SYSTEM_BAR;
}

export function statusBarColor(scheme: ColorScheme, welcome: boolean): string {
  if (scheme === 'dark') return DARK_SYSTEM_BAR;
  return welcome ? WELCOME_STATUS_BAR : LIGHT_SYSTEM_BAR;
}

export function showsWelcomeStatusBar(
  pathname: string,
  status: 'loading' | 'signed-in' | 'signed-out',
  restoringSession: boolean,
): boolean {
  if (pathname !== '/') return false;
  if (status === 'signed-in') return false;
  if (status === 'signed-out') return true;
  return !restoringSession;
}

export function applyStatusBarColor(color: string): void {
  document.querySelectorAll('meta[name="theme-color"]').forEach((theme) => {
    if (theme.getAttribute('media') === '(prefers-color-scheme: dark)') return;
    theme.setAttribute('content', color);
  });
}

export const APPEARANCE_STORAGE_KEY = 'riders.customer.appearance';

export function parseAppearanceMode(value: string | null | undefined): AppearanceMode {
  const mode = value?.trim();
  if (mode === 'light' || mode === 'dark' || mode === 'system') return mode;
  return 'system';
}

export function appearanceLabel(mode: AppearanceMode): string {
  if (mode === 'light') return 'Light';
  if (mode === 'dark') return 'Dark';
  return 'System default';
}

export function resolvedScheme(mode: AppearanceMode, system: ColorScheme): ColorScheme {
  return mode === 'system' ? system : mode;
}

export function readStoredAppearance(storage: { getItem(key: string): string | null }): AppearanceMode {
  try {
    return parseAppearanceMode(storage.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return 'system';
  }
}

export function writeStoredAppearance(storage: { setItem(key: string, value: string): void }, mode: AppearanceMode): void {
  storage.setItem(APPEARANCE_STORAGE_KEY, mode);
}

export function profileSignOutRequest(): { path: '/'; replace: true; leftAccount: true } {
  return { path: '/', replace: true, leftAccount: true };
}
