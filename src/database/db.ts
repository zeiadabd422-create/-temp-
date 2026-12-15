import BetterSqlite3 from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  isValidPanelColor,
  normalizePanelMediaUrl
} from '../core/panelAppearance';
import { isValidVoiceLimit, normalizeVoiceName } from '../core/voice';

export interface PanelAppearance {
  panel_color: string | null;
  panel_title: string | null;
  panel_description: string | null;
  panel_image_url: string | null;
  panel_thumbnail_url: string | null;
}

export interface GuildConfigurationChanges {
  default_locale?: 'en' | 'ar';
  allow_rename?: boolean;
  recover_owner_settings?: boolean;
  sync_category_perms?: boolean;
  access_role_id?: string | null;
  log_channel_id?: string | null;
}

export interface CreatorDefaultsChanges {
  default_name?: string;
  default_limit?: number;
}

export interface NewCreatorChannel {
  channel_id: string;
  guild_id: string;
  category_id: string | null;
  default_name: string;
  default_limit: number;
}

const schema = `
  CREATE TABLE IF NOT EXISTS guild_settings (
    guild_id TEXT PRIMARY KEY,
    default_locale TEXT NOT NULL DEFAULT 'en',
    panel_color TEXT DEFAULT NULL,
    panel_title TEXT,
    panel_description TEXT,
    panel_image_url TEXT,
    panel_thumbnail_url TEXT,
    sync_category_perms INTEGER NOT NULL DEFAULT 1,
    access_role_id TEXT,
    recover_owner_settings INTEGER NOT NULL DEFAULT 1,
    allow_rename INTEGER NOT NULL DEFAULT 1,
    voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1,
    log_channel_id TEXT,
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
    this.connection.pragma('busy_timeout = 5000');
    this.connection.pragma('synchronous = NORMAL');
    this.connection.pragma('foreign_keys = ON');
    this.connection.transaction(() => {
      this.connection.exec(schema);
      this.migrateGuildSettings();
      this.migrateCreatorChannels();
    })();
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
        `SELECT panel_color, panel_title, panel_description, panel_image_url, panel_thumbnail_url
         FROM guild_settings WHERE guild_id = ?`
      )
      .get(guildId) as PanelAppearance | undefined;
  }

  updatePanelAppearance(
    guildId: string,
    changes: Partial<PanelAppearance>
  ): void {
    const normalizedChanges = { ...changes };
    if (
      normalizedChanges.panel_color !== undefined &&
      normalizedChanges.panel_color !== null &&
      !isValidPanelColor(normalizedChanges.panel_color)
    ) {
      throw new Error('Panel color must be a six-digit hex color or null.');
    }
    for (const field of ['panel_image_url', 'panel_thumbnail_url'] as const) {
      const url = normalizedChanges[field];
      if (url !== undefined && url !== null) {
        const normalizedUrl = normalizePanelMediaUrl(url);
        if (!normalizedUrl) {
          throw new Error('Panel media URLs must use HTTPS and be valid URLs.');
        }
        normalizedChanges[field] = normalizedUrl;
      }
    }

    const fields: Array<keyof PanelAppearance> = [
      'panel_color',
      'panel_title',
      'panel_description',
      'panel_image_url',
      'panel_thumbnail_url'
    ];
    const updates = fields.filter((field) => normalizedChanges[field] !== undefined);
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
    const values = updates.map((field) => normalizedChanges[field]);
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
      panel_description: null,
      panel_image_url: null,
      panel_thumbnail_url: null
    });
  }

  updateGuildConfiguration(
    guildId: string,
    changes: GuildConfigurationChanges
  ): void {
    const columns = {
      default_locale: changes.default_locale,
      allow_rename: changes.allow_rename === undefined ? undefined : Number(changes.allow_rename),
      recover_owner_settings:
        changes.recover_owner_settings === undefined
          ? undefined
          : Number(changes.recover_owner_settings),
      sync_category_perms:
        changes.sync_category_perms === undefined
          ? undefined
          : Number(changes.sync_category_perms),
      access_role_id: changes.access_role_id,
      log_channel_id: changes.log_channel_id
    };
    const updates = Object.entries(columns).filter(([, value]) => value !== undefined);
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
    this.connection
      .prepare(
        `UPDATE guild_settings
         SET ${updates.map(([field]) => `${field} = ?`).join(', ')}, updated_at_utc = ?
         WHERE guild_id = ?`
      )
      .run(...updates.map(([, value]) => value), now, guildId);
  }

  createCreatorChannel(creator: NewCreatorChannel): void {
    const defaultName = normalizeVoiceName(creator.default_name);
    if (!isValidVoiceLimit(creator.default_limit)) {
      throw new Error('Default voice channel limit must be an integer from 0 to 99.');
    }
    if (defaultName === undefined) {
      throw new Error('Default channel name must contain 1 to 100 characters.');
    }
    const create = this.connection.transaction(() => {
      const now = new Date().toISOString();
      this.connection
        .prepare(
          `INSERT INTO guild_settings (guild_id, updated_at_utc)
           VALUES (?, ?)
           ON CONFLICT (guild_id) DO NOTHING`
        )
        .run(creator.guild_id, now);
      this.connection
        .prepare(
          `INSERT INTO creator_channels
            (channel_id, guild_id, category_id, default_name, default_limit,
             default_bitrate, created_at_utc)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(
          creator.channel_id,
          creator.guild_id,
          creator.category_id,
          defaultName,
          creator.default_limit,
          now
        );
    });
    create();
  }

  updateCreatorDefaults(guildId: string, changes: CreatorDefaultsChanges): number {
    if (
      changes.default_limit !== undefined &&
      !isValidVoiceLimit(changes.default_limit)
    ) {
      throw new Error('Default voice channel limit must be an integer from 0 to 99.');
    }
    const normalizedChanges = { ...changes };
    if (normalizedChanges.default_name !== undefined) {
      const defaultName = normalizeVoiceName(normalizedChanges.default_name);
      if (defaultName === undefined) {
        throw new Error('Default voice channel name must contain 1 to 100 characters.');
      }
      normalizedChanges.default_name = defaultName;
    }

    const updates = Object.entries(normalizedChanges).filter(([, value]) => value !== undefined);
    if (updates.length === 0) {
      return 0;
    }
    const result = this.connection
      .prepare(
        `UPDATE creator_channels
         SET ${updates.map(([field]) => `${field} = ?`).join(', ')}
         WHERE guild_id = ?`
      )
      .run(...updates.map(([, value]) => value), guildId);
    return result.changes;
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
    if (!columns.some((column) => column.name === 'panel_image_url')) {
      this.connection.exec('ALTER TABLE guild_settings ADD COLUMN panel_image_url TEXT');
    }
    if (!columns.some((column) => column.name === 'panel_thumbnail_url')) {
      this.connection.exec('ALTER TABLE guild_settings ADD COLUMN panel_thumbnail_url TEXT');
    }
    if (!columns.some((column) => column.name === 'log_channel_id')) {
      this.connection.exec('ALTER TABLE guild_settings ADD COLUMN log_channel_id TEXT');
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
            panel_image_url TEXT,
            panel_thumbnail_url TEXT,
            sync_category_perms INTEGER NOT NULL DEFAULT 1,
            access_role_id TEXT,
            recover_owner_settings INTEGER NOT NULL DEFAULT 1,
            allow_rename INTEGER NOT NULL DEFAULT 1,
            voice_chat_interface_enabled INTEGER NOT NULL DEFAULT 1,
            log_channel_id TEXT,
            updated_at_utc TEXT NOT NULL
          );
          INSERT INTO guild_settings_migrated
            (guild_id, default_locale, panel_color, panel_title, panel_description,
             panel_image_url, panel_thumbnail_url,
             sync_category_perms, access_role_id, recover_owner_settings, allow_rename,
             voice_chat_interface_enabled, log_channel_id, updated_at_utc)
          SELECT guild_id, default_locale, panel_color, panel_title, panel_description,
                 panel_image_url, panel_thumbnail_url,
                 sync_category_perms, access_role_id, recover_owner_settings, allow_rename,
                 voice_chat_interface_enabled, log_channel_id, updated_at_utc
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
