import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadEnv } from '../src/config/env';
import { t } from '../src/core/i18n';
import { Logger } from '../src/core/logger';
import {
  assertValidTimeZone,
  discordTimestamp,
  fullTimestamp,
  isValidTimeZone,
  relativeTimestamp,
  timeTimestamp,
  toUnixTimestamp,
  utcNow
} from '../src/core/time';
import { BotDatabase } from '../src/database/db';

const temporaryDirectories: string[] = [];

describe('environment configuration', () => {
  it('validates required credentials without validating them at module import', () => {
    expect(() => loadEnv({})).toThrow();
    expect(
      loadEnv({
        DISCORD_TOKEN: 'test-token',
        DISCORD_CLIENT_ID: 'test-client'
      })
    ).toMatchObject({
      discordToken: 'test-token',
      discordClientId: 'test-client',
      nodeEnv: 'development',
      logLevel: 'info',
      databasePath: './data/bot.sqlite'
    });
  });
});

describe('logger', () => {
  it('writes structured UTC logs and redacts sensitive metadata keys', () => {
    const lines: string[] = [];
    const testLogger = new Logger('debug', (line) => lines.push(line));

    testLogger.info('Credentials received.', {
      token: 'secret-token',
      nested: { authorization: 'Bearer secret-token' },
      guildId: 'guild-123'
    });

    const output = lines[0] ?? '';
    expect(output).toContain('"timestamp":"');
    expect(output).toContain('"level":"info"');
    expect(output).toContain('"token":"[REDACTED]"');
    expect(output).toContain('"authorization":"[REDACTED]"');
    expect(output).toContain('"guildId":"guild-123"');
    expect(output).not.toContain('secret-token');
  });
});

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('i18n', () => {
  it('interpolates English messages', () => {
    expect(t('en', 'greeting', { name: 'Sam' })).toBe('Hello, Sam!');
  });

  it('supports Arabic and falls back to English for unknown locales', () => {
    expect(t('ar', 'greeting', { name: 'سارة' })).toBe('مرحبًا، سارة!');
    expect(t('fr', 'channelCreated')).toBe('Your temporary channel is ready.');
  });

  it('leaves placeholders intact when a parameter is missing', () => {
    expect(t('en', 'greeting')).toBe('Hello, {{name}}!');
  });
});

describe('time helpers', () => {
  it('formats UTC and Discord timestamps', () => {
    const date = new Date('2024-01-02T03:04:05.000Z');

    expect(utcNow()).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(toUnixTimestamp(date)).toBe(1704164645);
    expect(relativeTimestamp(date)).toBe('<t:1704164645:R>');
    expect(fullTimestamp(date)).toBe('<t:1704164645:F>');
    expect(timeTimestamp(date)).toBe('<t:1704164645:t>');
    expect(discordTimestamp(1704164645.9, 't')).toBe('<t:1704164645:t>');
  });

  it('validates IANA time zones', () => {
    expect(isValidTimeZone('Asia/Tokyo')).toBe(true);
    expect(isValidTimeZone('Not/A_Timezone')).toBe(false);
    expect(() => assertValidTimeZone('Not/A_Timezone')).toThrow(RangeError);
  });
});

describe('SQLite persistence', () => {
  it('creates tables and persists guild settings across connections', () => {
    const directory = mkdtempSync(join(tmpdir(), 'temp-voice-db-'));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, 'nested', 'bot.sqlite');

    const firstConnection = new BotDatabase(databasePath);
    firstConnection.raw
      .prepare(
        `INSERT INTO guild_settings
          (guild_id, default_locale, updated_at_utc)
         VALUES (?, ?, ?)`
      )
      .run('guild-123', 'ar', '2024-01-02T03:04:05.000Z');
    expect(firstConnection.raw.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(firstConnection.raw.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(firstConnection.raw.pragma('synchronous', { simple: true })).toBe(1);
    expect(firstConnection.raw.pragma('foreign_keys', { simple: true })).toBe(1);
    firstConnection.close();

    const reopenedConnection = new BotDatabase(databasePath);
    const settings = reopenedConnection.raw
      .prepare('SELECT guild_id, default_locale FROM guild_settings WHERE guild_id = ?')
      .get('guild-123') as { guild_id: string; default_locale: string } | undefined;

    expect(settings).toEqual({ guild_id: 'guild-123', default_locale: 'ar' });
    reopenedConnection.close();
  });
});
