import BetterSqlite3 from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const schema = `
  CREATE TABLE IF NOT EXISTS guild_settings (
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

  CREATE TABLE IF NOT EXISTS creator_channels (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    category_id TEXT,
    default_name TEXT NOT NULL,
    default_limit INTEGER NOT NULL DEFAULT 0,
    default_bitrate INTEGER,
    interface_channel_id TEXT,
    created_at_utc TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_creator_presets (
    user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL,
    creator_channel_id TEXT NOT NULL,
    channel_name TEXT,
    user_limit INTEGER,
    is_locked INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    updated_at_utc TEXT NOT NULL,
    PRIMARY KEY (user_id, guild_id, creator_channel_id)
  );

  CREATE TABLE IF NOT EXISTS active_temp_channels (
    channel_id TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    creator_channel_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    text_channel_id TEXT,
    control_message_id TEXT,
    created_at_utc TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_creator_channels_guild
    ON creator_channels (guild_id);
  CREATE INDEX IF NOT EXISTS idx_user_creator_presets_guild_user
    ON user_creator_presets (guild_id, user_id);
  CREATE INDEX IF NOT EXISTS idx_active_temp_channels_guild
    ON active_temp_channels (guild_id);
  CREATE INDEX IF NOT EXISTS idx_active_temp_channels_creator
    ON active_temp_channels (creator_channel_id);
`;

export class BotDatabase {
  private readonly connection: BetterSqlite3.Database;

  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    }

    this.connection = new BetterSqlite3(databasePath);
    this.connection.pragma('journal_mode = WAL');
    this.connection.pragma('foreign_keys = ON');
    this.connection.exec(schema);
    this.migrateGuildSettings();
  }

  get raw(): BetterSqlite3.Database {
    return this.connection;
  }

  close(): void {
    this.connection.close();
  }

  private migrateGuildSettings(): void {
    const columns = this.connection.pragma('table_info(guild_settings)') as Array<{
      name: string;
    }>;

    if (!columns.some((column) => column.name === 'voice_chat_interface_enabled')) {
      this.connection.exec(
        'ALTER TABLE guild_settings ADD COLUMN voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1'
      );
    }
  }
}
