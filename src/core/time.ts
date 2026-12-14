export type DiscordTimestampStyle = 'R' | 'F' | 't';

export function utcNow(): string {
  return new Date().toISOString();
}

export function toUnixTimestamp(date: Date = new Date()): number {
  return Math.floor(date.getTime() / 1000);
}

export function discordTimestamp(
  date: Date | number,
  style: DiscordTimestampStyle
): string {
  const unixSeconds = typeof date === 'number' ? Math.floor(date) : toUnixTimestamp(date);
  return `<t:${unixSeconds}:${style}>`;
}

export function relativeTimestamp(date: Date | number): string {
  return discordTimestamp(date, 'R');
}

export function fullTimestamp(date: Date | number): string {
  return discordTimestamp(date, 'F');
}

export function timeTimestamp(date: Date | number): string {
  return discordTimestamp(date, 't');
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function assertValidTimeZone(timeZone: string): void {
  if (!isValidTimeZone(timeZone)) {
    throw new RangeError(`Invalid IANA time zone: ${timeZone}`);
  }
}
