import { PermissionFlagsBits, type ChatInputCommandInteraction } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import {
  getVoicePresetLimit,
  isValidVoiceLimit,
  normalizeVoiceName
} from '../src/core/voice';
import { isVoiceRegion } from '../src/core/voiceRegions';
import { BotDatabase } from '../src/database/db';
import { panelCommand } from '../src/discord/commands/panel';
import { creatorCommand } from '../src/discord/commands/creator';
import {
  settingsCommand,
  executeSettingsCommand,
  validateAccessRole,
  validateCreatorDefaults
} from '../src/discord/commands/settings';
import { executeVoiceCommand, voiceCommand } from '../src/discord/commands/voice';
import { VoiceEngine } from '../src/services/voiceEngine';

describe('slash command definitions', () => {
  it('exposes all required voice actions and quick presets', () => {
    const data = voiceCommand.toJSON();
    expect(data.name).toBe('voice');
    expect(data.options.map((option) => option.name)).toEqual([
      'name',
      'limit',
      'privacy',
      'trust',
      'untrust',
      'block',
      'unblock',
      'kick',
      'claim',
      'transfer',
      'region',
      'delete',
      'preset'
    ]);
  });

  it('restricts settings to guild managers and exposes guild and creator settings', () => {
    const data = settingsCommand.toJSON();
    expect(data.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
    expect(data.options.map((option) => option.name)).toEqual(['guild', 'creator']);
    expect(data.options[0]?.options?.map((option) => option.name)).toContain('log_channel');
    expect(data.options[0]?.options?.map((option) => option.name)).toContain('clear_log_channel');
  });

  it('restricts adding creator channels to guild managers', () => {
    const data = creatorCommand.toJSON();
    expect(data.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
    expect(data.options[0]?.name).toBe('add');
    expect(data.options[0]?.options?.map((option) => option.name)).toEqual([
      'name',
      'default_limit',
      'category'
    ]);
  });

  it('supports media appearance controls and reset on the panel command', () => {
    expect(panelCommand.toJSON().options.map((option) => option.name)).toEqual([
      'color',
      'text',
      'image',
      'thumbnail',
      'reset'
    ]);
  });
});

describe('voice command validation', () => {
  it('normalizes names and enforces the supported user limit', () => {
    expect(normalizeVoiceName('  Game room  ')).toBe('Game room');
    expect(normalizeVoiceName('   ')).toBeUndefined();
    expect(normalizeVoiceName('x'.repeat(101))).toBeUndefined();
    expect(isValidVoiceLimit(0)).toBe(true);
    expect(isValidVoiceLimit(99)).toBe(true);
    expect(isValidVoiceLimit(100)).toBe(false);
    expect(isValidVoiceLimit(1.5)).toBe(false);
  });

  it('maps quick presets to their exact channel limits', () => {
    expect(getVoicePresetLimit('duo')).toBe(2);
    expect(getVoicePresetLimit('squad')).toBe(4);
    expect(getVoicePresetLimit('unlimited')).toBe(0);
    expect(getVoicePresetLimit('other')).toBeUndefined();
    expect(isVoiceRegion('us-east')).toBe(true);
    expect(isVoiceRegion('not-a-region')).toBe(false);
  });

  it.each(['block', 'untrust', 'unblock', 'kick', 'transfer'])(
    'rejects the bot itself as a %s target',
    async (action) => {
    const database = new BotDatabase(':memory:');
    try {
      database.raw
        .prepare(
          `INSERT INTO guild_settings (guild_id, updated_at_utc)
           VALUES ('guild-1', '2026-01-01T00:00:00.000Z')`
        )
        .run();
      database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
           VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
        )
        .run();

      const owner = { id: 'owner-1', voice: { channelId: 'temp-1' } };
      const channel = {
        id: 'temp-1',
        type: 2,
        members: new Map(),
        permissionOverwrites: { edit: vi.fn(), delete: vi.fn() }
      };
      const fetchMember = vi.fn();
      const guild = {
        id: 'guild-1',
        members: {
          cache: new Map([['owner-1', owner]]),
          fetch: fetchMember
        },
        channels: { cache: new Map([['temp-1', channel]]) }
      };
      let deferred = false;
      const editReply = vi.fn();
      const interaction = {
        guild,
        user: { id: 'owner-1' },
        client: { user: { id: 'bot-1' } },
        options: {
          getSubcommand: () => action,
          getUser: () => ({ id: 'bot-1' })
        },
        get deferred() {
          return deferred;
        },
        deferReply: vi.fn(async () => {
          deferred = true;
        }),
        editReply
      } as unknown as ChatInputCommandInteraction;

      await executeVoiceCommand(
        interaction,
        database,
        new VoiceEngine(database, new Logger('error', () => undefined))
      );

      expect(editReply).toHaveBeenCalledWith({
        content: 'The bot cannot be targeted for this action.'
        }
      );
      expect(fetchMember).not.toHaveBeenCalled();
      expect(channel.permissionOverwrites.edit).not.toHaveBeenCalled();
    } finally {
      database.close();
    }
  });
});

describe('settings command validation and persistence', () => {
  it('rejects @everyone and managed access roles', () => {
    expect(validateAccessRole(null, 'guild-1')).toBeUndefined();
    expect(validateAccessRole({ id: 'guild-1', managed: false }, 'guild-1')).toBe(
      'settingsAccessRoleEveryone'
    );
    expect(validateAccessRole({ id: 'role-1', managed: true }, 'guild-1')).toBe(
      'settingsAccessRoleManaged'
    );
    expect(validateAccessRole({ id: 'role-2', managed: false }, 'guild-1')).toBeUndefined();
  });

  it('returns localized errors when invalid access roles are configured', async () => {
    const database = new BotDatabase(':memory:');
    for (const [role, message] of [
      [{ id: 'guild-1', managed: false }, 'The @everyone role cannot be used as the access role.'],
      [{ id: 'role-managed', managed: true }, 'Managed integration roles cannot be used as the access role.']
    ] as const) {
      const reply = vi.fn();
      const interaction = {
        guild: { id: 'guild-1' },
        memberPermissions: { has: () => true },
        options: {
          getSubcommand: () => 'guild',
          getRole: () => role,
          getChannel: () => null,
          getBoolean: () => false
        },
        reply
      } as unknown as ChatInputCommandInteraction;

      await executeSettingsCommand(interaction, database);

      expect(reply).toHaveBeenCalledWith({ content: message, ephemeral: true });
    }
    database.close();
  });

  it('validates partial creator defaults and requires at least one value', () => {
    expect(validateCreatorDefaults('  The {user} room ', null)).toEqual({
      valid: true,
      changes: { default_name: 'The {user} room' }
    });
    expect(validateCreatorDefaults(null, 4)).toEqual({
      valid: true,
      changes: { default_limit: 4 }
    });
    expect(validateCreatorDefaults(' ', null)).toEqual({
      valid: false,
      error: 'invalidName'
    });
    expect(validateCreatorDefaults(null, 100)).toEqual({
      valid: false,
      error: 'invalidLimit'
    });
    expect(validateCreatorDefaults(null, null)).toEqual({
      valid: false,
      error: 'settingsCreatorRequired'
    });
  });

  it('persists guild options and updates creator defaults for the guild', () => {
    const database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', {
      default_locale: 'ar',
      allow_rename: false,
      recover_owner_settings: true,
      sync_category_perms: false,
      access_role_id: null,
      log_channel_id: 'text-log-1'
    });
    expect(
      database.raw
        .prepare(
          `SELECT default_locale, allow_rename, recover_owner_settings,
                  sync_category_perms, access_role_id, log_channel_id
           FROM guild_settings WHERE guild_id = ?`
        )
        .get('guild-1')
    ).toEqual({
      default_locale: 'ar',
      allow_rename: 0,
      recover_owner_settings: 1,
      sync_category_perms: 0,
      access_role_id: null,
      log_channel_id: 'text-log-1'
    });

    database.raw
      .prepare(
        `INSERT INTO creator_channels
          (channel_id, guild_id, default_name, created_at_utc)
         VALUES (?, ?, ?, ?)`
      )
      .run('creator-1', 'guild-1', '{user} room', '2026-01-01T00:00:00.000Z');
    expect(
      database.updateCreatorDefaults('guild-1', {
        default_name: 'Team room',
        default_limit: 4
      })
    ).toBe(1);
    expect(
      database.raw
        .prepare('SELECT default_name, default_limit FROM creator_channels WHERE channel_id = ?')
        .get('creator-1')
    ).toEqual({ default_name: 'Team room', default_limit: 4 });
    expect(() =>
      database.updateCreatorDefaults('guild-1', { default_limit: 100 })
    ).toThrow('Default voice channel limit must be an integer from 0 to 99.');
    database.updateGuildConfiguration('guild-1', { log_channel_id: null });
    expect(
      database.raw
        .prepare('SELECT log_channel_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ log_channel_id: null });

    database.createCreatorChannel({
      channel_id: 'creator-2',
      guild_id: 'guild-1',
      category_id: 'category-2',
      default_name: 'Games {user}',
      default_limit: 6
    });
    expect(
      database.raw
        .prepare(
          `SELECT category_id, default_name, default_limit, default_bitrate
           FROM creator_channels WHERE channel_id = ?`
        )
        .get('creator-2')
    ).toEqual({
      category_id: 'category-2',
      default_name: 'Games {user}',
      default_limit: 6,
      default_bitrate: null
    });
    database.close();
  });
});
