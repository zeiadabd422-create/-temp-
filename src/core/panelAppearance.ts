export const DEFAULT_PANEL_COLOR_NUMBER = 0x2b2d31;

export function isValidPanelColor(color: string): boolean {
  return /^#[\da-f]{6}$/i.test(color);
}

export function normalizePanelMediaUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      url.hostname.length > 0 &&
      url.username.length === 0 &&
      url.password.length === 0
    ) {
      return url.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function isValidPanelMediaUrl(value: string): boolean {
  return normalizePanelMediaUrl(value) !== undefined;
}

export function parsePanelColor(color: string | null | undefined): number {
  return color && isValidPanelColor(color)
    ? Number.parseInt(color.slice(1), 16)
    : DEFAULT_PANEL_COLOR_NUMBER;
}
