import BetterSqlite3 from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isValidPanelColor } from '../core/panelAppearance';

export interface PanelAppearance {
  panel_color: string | null;
  panel_title: string | null;
  panel_description: string | null;
}

const schema = `
  CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id TEXT PRIMARY KEY,
    default_locale TEXT NOT NULL DEFAULT 'en',
    panel_color TEXT DEFAULT NULL,
    panel_title TEXT,
    panel_description TEXT,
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
    interface_message_id TEXT,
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
    this.migrateCreatorChannels();
  }

  get raw(): BetterSqlite3.Database {
    return this.connection;
  }

  close(): void {
    this.connection.close();
  }

  readPanelAppearance(guildId: string): PanelAppearance | undefined {
    return this.connection
      .prepare(
        `SELECT panel_color, panel_title, panel_description
         FROM guild_settings WHERE guild_id = ?`
      )
      .get(guildId) as PanelAppearance | undefined;
  }

  updatePanelAppearance(
    guildId: string,
    changes: Partial<PanelAppearance>
  ): void {
    if (
      changes.panel_color !== undefined &&
      changes.panel_color !== null &&
      !isValidPanelColor(changes.panel_color)
    ) {
      throw new Error('Panel color must be a six-digit hex color or null.');
    }

    const fields: Array<keyof PanelAppearance> = [
      'panel_color',
      'panel_title',
      'panel_description'
    ];
    const updates = fields.filter((field) => changes[field] !== undefined);
    if (updates.length === 0) {
      return;
    }

    const now = new Date().toISOString();
    this.connection
      .prepare(
        `INSERT INTO guild_settings (guild_id, updated_at_utc)
         VALUES (?, ?)
         ON CONFLICT (guild_id) DO NOTHING`
      )
      .run(guildId, now);

    const assignments = updates.map((field) => `${field} = ?`);
    const values = updates.map((field) => changes[field]);
    this.connection
      .prepare(
        `UPDATE guild_settings
         SET ${assignments.join(', ')}, updated_at_utc = ?
         WHERE guild_id = ?`
      )
      .run(...values, now, guildId);
  }

  resetPanelAppearance(guildId: string): void {
    this.updatePanelAppearance(guildId, {
      panel_color: null,
      panel_title: null,
      panel_description: null
    });
  }

  private migrateGuildSettings(): void {
    const columns = this.connection.pragma('table_info(guild_settings)') as Array<{
      name: string;
      notnull: number;
    }>;

    if (!columns.some((column) => column.name === 'voice_chat_interface_enabled')) {
      this.connection.exec(
        'ALTER TABLE guild_settings ADD COLUMN voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1'
      );
    }

    if (!columns.some((column) => column.name === 'panel_title')) {
      this.connection.exec('ALTER TABLE guild_settings ADD COLUMN panel_title TEXT');
    }
    if (!columns.some((column) => column.name === 'panel_description')) {
      this.connection.exec('ALTER TABLE guild_settings ADD COLUMN panel_description TEXT');
    }

    const colorColumn = columns.find((column) => column.name === 'panel_color');
    if (colorColumn?.notnull === 1) {
      this.connection.transaction(() => {
        this.connection.exec(`
          CREATE TABLE guild_settings_migrated (
            guild_id TEXT PRIMARY KEY,
            default_locale TEXT NOT NULL DEFAULT 'en',
            panel_color TEXT DEFAULT NULL,
            panel_title TEXT,
            panel_description TEXT,
            sync_category_perms INTEGER NOT NULL DEFAULT 1,
            access_role_id TEXT,
            recover_owner_settings INTEGER NOT NULL DEFAULT 1,
            allow_rename INTEGER NOT NULL DEFAULT 1,
            voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1,
            updated_at_utc TEXT NOT NULL
          );
          INSERT INTO guild_settings_migrated
            (guild_id, default_locale, panel_color, panel_title, panel_description,
             sync_category_perms, access_role_id, recover_owner_settings, allow_rename,
             voice_chat_interface_enabled, updated_at_utc)
          SELECT guild_id, default_locale, panel_color, panel_title, panel_description,
                 sync_category_perms, access_role_id, recover_owner_settings, allow_rename,
                 voice_chat_interface_enabled, updated_at_utc
          FROM guild_settings;
          DROP TABLE guild_settings;
          ALTER TABLE guild_settings_migrated RENAME TO guild_settings;
        `);
      })();
    }
  }

  private migrateCreatorChannels(): void {
    const columns = this.connection.pragma('table_info(creator_channels)') as Array<{
      name: string;
    }>;
    if (!columns.some((column) => column.name === 'interface_message_id')) {
      this.connection.exec('ALTER TABLE creator_channels ADD COLUMN interface_message_id TEXT');
    }
  }
}
