export function normalizeArabicIndicDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
    const codePoint = digit.charCodeAt(0);
    const zeroCodePoint = codePoint <= 0x0669 ? 0x0660 : 0x06f0;
    return String.fromCharCode(codePoint - zeroCodePoint + 0x30);
  });
}

export function sanitizeVoiceName(value: string): string {
  return value.replace(/[\p{Cf}\u3164\u2800]/gu, '').trim();
}

export function normalizeVoiceName(value: string): string | undefined {
  const name = sanitizeVoiceName(value);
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
