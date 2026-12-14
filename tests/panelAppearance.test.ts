import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { BotDatabase } from '../src/database/db';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('panel appearance persistence', () => {
  it('persists custom appearance and resets each field to its default', () => {
    const directory = mkdtempSync(join(tmpdir(), 'temp-voice-appearance-'));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, 'bot.sqlite');
    const database = new BotDatabase(databasePath);

    expect(database.readPanelAppearance('guild-123')).toBeUndefined();
    database.updatePanelAppearance('guild-123', {
      panel_color: '#ff5555',
      panel_title: 'Custom title',
      panel_description: 'Custom description',
      panel_image_url: 'https://cdn.example.com/panel image.png',
      panel_thumbnail_url: 'https://cdn.example.com/thumb.png'
    });
    database.close();

    const reopened = new BotDatabase(databasePath);
    expect(reopened.readPanelAppearance('guild-123')).toEqual({
      panel_color: '#ff5555',
      panel_title: 'Custom title',
      panel_description: 'Custom description',
      panel_image_url: 'https://cdn.example.com/panel%20image.png',
      panel_thumbnail_url: 'https://cdn.example.com/thumb.png'
    });

    reopened.updatePanelAppearance('guild-123', { panel_title: null });
    reopened.updatePanelAppearance('guild-123', { panel_image_url: null });
    expect(reopened.readPanelAppearance('guild-123')).toEqual({
      panel_color: '#ff5555',
      panel_title: null,
      panel_description: 'Custom description',
      panel_image_url: null,
      panel_thumbnail_url: 'https://cdn.example.com/thumb.png'
    });
    reopened.resetPanelAppearance('guild-123');
    expect(reopened.readPanelAppearance('guild-123')).toEqual({
      panel_color: null,
      panel_title: null,
      panel_description: null,
      panel_image_url: null,
      panel_thumbnail_url: null
    });
    expect(() =>
      reopened.updatePanelAppearance('guild-123', { panel_color: 'not-a-color' })
    ).toThrow('Panel color must be a six-digit hex color or null.');
    expect(() =>
      reopened.updatePanelAppearance('guild-123', {
        panel_image_url: 'http://cdn.example.com/image.png'
      })
    ).toThrow('Panel media URLs must use HTTPS and be valid URLs.');

    reopened.close();
  });

  it('migrates existing non-null colors and adds nullable appearance columns', () => {
    const directory = mkdtempSync(join(tmpdir(), 'temp-voice-appearance-'));
    temporaryDirectories.push(directory);
    const databasePath = join(directory, 'legacy.sqlite');
    const legacy = new BetterSqlite3(databasePath);
    legacy.exec(`
      CREATE TABLE guild_settings (
        guild_id TEXT PRIMARY KEY,
        default_locale TEXT NOT NULL DEFAULT 'en',
        panel_color TEXT NOT NULL DEFAULT '#5865F2',
        sync_category_perms INTEGER NOT NULL DEFAULT 1,
        access_role_id TEXT,
        recover_owner_settings INTEGER NOT NULL DEFAULT 1,
        allow_rename INTEGER NOT NULL DEFAULT 1,
        voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1,
        updated_at_utc TEXT NOT NULL
      );
      INSERT INTO guild_settings (guild_id, default_locale, panel_color, updated_at_utc)
      VALUES ('guild-legacy', 'ar', '#5865F2', '2024-01-02T03:04:05.000Z');
      CREATE TABLE creator_channels (
        channel_id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        category_id TEXT,
        default_name TEXT NOT NULL,
        default_limit INTEGER NOT NULL DEFAULT 0,
        default_bitrate INTEGER,
        interface_channel_id TEXT,
        created_at_utc TEXT NOT NULL
      );
    `);
    legacy.close();

    const migrated = new BotDatabase(databasePath);
    expect(migrated.readPanelAppearance('guild-legacy')).toEqual({
      panel_color: '#5865F2',
      panel_title: null,
      panel_description: null,
      panel_image_url: null,
      panel_thumbnail_url: null
    });
    expect(
      (migrated.raw.pragma('table_info(guild_settings)') as Array<{
        name: string;
        notnull: number;
      }>).find((column) => column.name === 'panel_color')?.notnull
    ).toBe(0);
    expect(
      (migrated.raw.pragma('table_info(creator_channels)') as Array<{ name: string }>)
        .some((column) => column.name === 'interface_message_id')
    ).toBe(true);
    const migratedSettingsColumns = migrated.raw.pragma(
      'table_info(guild_settings)'
    ) as Array<{ name: string; notnull: number }>;
    expect(migratedSettingsColumns.find(({ name }) => name === 'panel_image_url')?.notnull).toBe(0);
    expect(
      migratedSettingsColumns.find(({ name }) => name === 'panel_thumbnail_url')?.notnull
    ).toBe(0);
    expect(
      migratedSettingsColumns.find(({ name }) => name === 'log_channel_id')?.notnull
    ).toBe(0);
    expect(
      migrated.raw
        .prepare('SELECT log_channel_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-legacy')
    ).toEqual({ log_channel_id: null });
    migrated.resetPanelAppearance('guild-legacy');
    expect(migrated.readPanelAppearance('guild-legacy')?.panel_color).toBeNull();
    migrated.close();

    const reopened = new BotDatabase(databasePath);
    expect(reopened.readPanelAppearance('guild-legacy')?.panel_color).toBeNull();
    expect(
      (reopened.raw.pragma('table_info(guild_settings)') as Array<{ name: string }>)
        .filter(({ name }) => name === 'panel_title')
    ).toHaveLength(1);
    reopened.close();
  });
});
