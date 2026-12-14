export function normalizeVoiceName(value: string): string | undefined {
  const name = value.trim();
  return Array.from(name).length > 0 && Array.from(name).length <= 100
    ? name
    : undefined;
}

export function isValidVoiceLimit(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 99;
}

export function getVoicePresetLimit(preset: string): number | undefined {
  switch (preset) {
    case 'duo':
      return 2;
    case 'squad':
      return 4;
    case 'unlimited':
      return 0;
    default:
      return undefined;
  }
}
