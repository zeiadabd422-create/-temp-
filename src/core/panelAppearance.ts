export const DEFAULT_PANEL_COLOR_NUMBER = 0x2b2d31;

export function isValidPanelColor(color: string): boolean {
  return /^#[\da-f]{6}$/i.test(color);
}

export function parsePanelColor(color: string | null | undefined): number {
  return color && isValidPanelColor(color)
    ? Number.parseInt(color.slice(1), 16)
    : DEFAULT_PANEL_COLOR_NUMBER;
}
