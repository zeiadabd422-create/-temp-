import {
  ChannelType,
  PermissionFlagsBits,
  type ChatInputCommandInteraction,
  type GuildChannel
} from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import {
  isValidVoiceLimit,
  normalizeArabicIndicDigits,
  normalizeVoiceName
} from '../src/core/voice';
import { t, type TranslationKey } from '../src/core/i18n';
import { isVoiceRegion } from '../src/core/voiceRegions';
import { BotDatabase } from '../src/database/db';
import { creatorCommand, executeCreatorCommand } from '../src/discord/commands/creator';
import { executePanelCommand, panelCommand } from '../src/discord/commands/panel';
import { executeSetupCommand, setupCommand } from '../src/discord/commands/setup';
import {
  settingsCommand,
  executeSettingsCommand,
  validateAccessRole,
  validateCreatorDefaults
} from '../src/discord/commands/settings';
import { applicationCommands } from '../src/discord/deploy-commands';

describe('slash command definitions', () => {
  const arabicDescriptionKeys = [
    'setupDescription',
    'setupLanguageDescription',
    'setupColorDescription',
    'creatorCommandDescription',
    'creatorAddDescription',
    'creatorNameOption',
    'creatorLimitOption',
    'creatorCategoryOption',
    'panelCommandDescription',
    'panelColorDescription',
    'panelColorOptionDescription',
    'panelTextDescription',
    'panelTitleOptionDescription',
    'panelDescriptionOptionDescription',
    'panelImageDescription',
    'panelMediaUrlDescription',
    'panelThumbnailDescription',
    'panelResetDescription',
    'settingsCommandDescription',
    'settingsGuildDescription',
    'settingsCreatorDescription',
    'settingsLocaleOption',
    'settingsRenameOption',
    'settingsRecoverOption',
    'settingsSyncOption',
    'settingsAccessRoleOption',
    'settingsClearRoleOption',
    'settingsLogChannelOption',
    'settingsClearLogChannelOption',
    'settingsCreatorLimitOption',
    'settingsCreatorNameOption'
  ] as const satisfies readonly TranslationKey[];

  it('restricts setup to guild managers and exposes optional setup choices', () => {
    const data = setupCommand.toJSON();
    expect(data.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
    expect(data.options.map((option) => option.name)).toEqual(['language', 'color']);
    expect(data.options.every((option) => !option.required)).toBe(true);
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

  it('registers only the four administrative commands with valid descriptions and localizations', () => {
    const commands = applicationCommands.map((command) => command.toJSON());
    expect(commands.map(({ name }) => name).sort()).toEqual([
      'creator',
      'panel',
      'settings',
      'setup'
    ]);

    for (const command of commands) {
      expectDescription(command.description, command.description_localizations);
      for (const option of command.options ?? []) {
        expectDescription(option.description, option.description_localizations);
        for (const nestedOption of option.options ?? []) {
          expectDescription(nestedOption.description, nestedOption.description_localizations);
          for (const choice of nestedOption.choices ?? []) {
            expectDescription(choice.name, choice.name_localizations);
          }
        }
        for (const choice of option.choices ?? []) {
          expectDescription(choice.name, choice.name_localizations);
        }
      }
    }

    for (const key of arabicDescriptionKeys) {
      expectDescription(t('ar', key));
    }
  });
});

function expectDescription(
  description: string,
  localizations?: object | null
): void {
  expect(description.length).toBeGreaterThanOrEqual(1);
  expect(description.length).toBeLessThanOrEqual(100);
  for (const localization of Object.values(localizations ?? {})) {
    if (typeof localization === 'string') {
      expect(localization.length).toBeGreaterThanOrEqual(1);
      expect(localization.length).toBeLessThanOrEqual(100);
    }
  }
}

describe('voice input validation', () => {
  it('normalizes names and enforces the supported user limit', () => {
    expect(normalizeVoiceName('  Game room  ')).toBe('Game room');
    expect(normalizeVoiceName('   ')).toBeUndefined();
    expect(normalizeVoiceName('x'.repeat(101))).toBeUndefined();
    expect(normalizeVoiceName('  room\u202e\u3164\u2800 name  ')).toBe('room name');
    expect(normalizeArabicIndicDigits('١٢٣ ۴۵')).toBe('123 45');
    expect(isValidVoiceLimit(0)).toBe(true);
    expect(isValidVoiceLimit(99)).toBe(true);
    expect(isValidVoiceLimit(100)).toBe(false);
    expect(isValidVoiceLimit(1.5)).toBe(false);
  });

  describe('setup and creator persistence', () => {
    it('stores sanitized creator default names at the database boundary', () => {
      const database = new BotDatabase(':memory:');
      try {
        database.createCreatorChannel({
          channel_id: 'creator-sanitized',
          guild_id: 'guild-sanitized',
          category_id: null,
          default_name: '  Room\u202e\u3164\u2800 name  ',
          default_limit: 0
        });
        expect(
          database.raw
            .prepare('SELECT default_name FROM creator_channels WHERE channel_id = ?')
            .get('creator-sanitized')
        ).toEqual({ default_name: 'Room name' });

        database.updateCreatorDefaults('guild-sanitized', {
          default_name: '  Safe\u202e name  '
        });
        expect(
          database.raw
            .prepare('SELECT default_name FROM creator_channels WHERE channel_id = ?')
            .get('creator-sanitized')
        ).toEqual({ default_name: 'Safe name' });
      } finally {
        database.close();
      }
    });

    it('defers panel changes before refreshing the Discord panel', async () => {
      const database = new BotDatabase(':memory:');
      database.createCreatorChannel({
        channel_id: 'creator-1',
        guild_id: 'guild-1',
        category_id: null,
        default_name: 'Room',
        default_limit: 0
      });
      database.raw
        .prepare(
          `UPDATE creator_channels
           SET interface_channel_id = 'interface-1', interface_message_id = 'message-1'
           WHERE channel_id = 'creator-1'`
        )
        .run();

      const order: string[] = [];
      const interfaceChannel = {
        id: 'interface-1',
        type: ChannelType.GuildText,
        messages: {
          fetch: vi.fn(async () => {
            order.push('fetch-message');
            return { edit: vi.fn().mockResolvedValue(undefined) };
          })
        }
      };
      const interaction = {
        guild: {
          id: 'guild-1',
          channels: {
            fetch: vi.fn(async () => {
              order.push('fetch-channel');
              return interfaceChannel;
            })
          }
        },
        memberPermissions: { has: () => true },
        options: {
          getSubcommand: () => 'color',
          getString: () => '#abcdef'
        },
        deferReply: vi.fn(async () => {
          order.push('defer');
        }),
        editReply: vi.fn().mockResolvedValue(undefined)
      } as unknown as ChatInputCommandInteraction;

      try {
        await executePanelCommand(interaction, database);
        expect(order[0]).toBe('defer');
        expect(order.indexOf('defer')).toBeLessThan(order.indexOf('fetch-channel'));
        expect(order.indexOf('defer')).toBeLessThan(order.indexOf('fetch-message'));
      } finally {
        database.close();
      }
    });

    it('defers locale settings before refreshing the interface panel', async () => {
      const database = new BotDatabase(':memory:');
      database.createCreatorChannel({
        channel_id: 'creator-settings',
        guild_id: 'guild-settings',
        category_id: null,
        default_name: 'Room',
        default_limit: 0
      });
      database.raw
        .prepare(
          `UPDATE creator_channels
           SET interface_channel_id = 'interface-settings',
               interface_message_id = 'message-settings'
           WHERE channel_id = 'creator-settings'`
        )
        .run();

      const order: string[] = [];
      const interfaceChannel = {
        id: 'interface-settings',
        type: ChannelType.GuildText,
        messages: {
          fetch: vi.fn(async () => {
            order.push('fetch-message');
            return { edit: vi.fn().mockResolvedValue(undefined) };
          })
        }
      };
      const interaction = {
        guild: {
          id: 'guild-settings',
          channels: {
            fetch: vi.fn(async () => {
              order.push('fetch-channel');
              return interfaceChannel;
            })
          }
        },
        memberPermissions: { has: () => true },
        options: {
          getSubcommand: () => 'guild',
          getRole: () => null,
          getChannel: () => null,
          getBoolean: () => false,
          getString: () => 'ar'
        },
        deferReply: vi.fn(async () => {
          order.push('defer');
        }),
        editReply: vi.fn().mockResolvedValue(undefined)
      } as unknown as ChatInputCommandInteraction;

      try {
        await executeSettingsCommand(interaction, database);
        expect(order[0]).toBe('defer');
        expect(order.indexOf('defer')).toBeLessThan(order.indexOf('fetch-channel'));
        expect(order.indexOf('defer')).toBeLessThan(order.indexOf('fetch-message'));
      } finally {
        database.close();
      }
    });

    it('reuses an existing setup and preserves panel color when setup is repeated', async () => {
      const database = new BotDatabase(':memory:');
      database.createCreatorChannel({
        channel_id: 'creator-1',
        guild_id: 'guild-1',
        category_id: 'category-1',
        default_name: 'Room',
        default_limit: 0
      });
      database.updatePanelAppearance('guild-1', { panel_color: '#123456' });
      database.raw
        .prepare(
          `UPDATE creator_channels
           SET interface_channel_id = 'interface-1', interface_message_id = 'message-1'
           WHERE channel_id = 'creator-1'`
        )
        .run();

      const messageEdit = vi.fn().mockResolvedValue(undefined);
      const interfaceChannel = {
        id: 'interface-1',
        type: ChannelType.GuildText,
        name: 'voice-interface',
        messages: { fetch: vi.fn().mockResolvedValue({ edit: messageEdit }) }
      } as unknown as GuildChannel;
      const category = {
        id: 'category-1',
        type: ChannelType.GuildCategory,
        name: 'voice-category'
      } as GuildChannel;
      const creator = {
        id: 'creator-1',
        type: ChannelType.GuildVoice,
        name: 'voice-creator'
      } as GuildChannel;
      const createChannel = vi.fn();
      const guild = {
        id: 'guild-1',
        channels: {
          cache: new Map([
            [category.id, category],
            [creator.id, creator],
            [interfaceChannel.id, interfaceChannel]
          ]),
          fetch: vi.fn().mockResolvedValue(interfaceChannel),
          create: createChannel
        }
      };
      const interaction = {
        guild,
        memberPermissions: { has: () => true },
        options: { getString: () => null },
        deferReply: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined)
      } as unknown as ChatInputCommandInteraction;

      try {
        await executeSetupCommand(interaction, database, new Logger('error', () => undefined));
        expect(createChannel).not.toHaveBeenCalled();
        expect(messageEdit).toHaveBeenCalledOnce();
        expect(database.readPanelAppearance('guild-1')?.panel_color).toBe('#123456');
        expect(interaction.deferReply).toHaveBeenCalledOnce();
      } finally {
        database.close();
      }
    });

    it('creates default guild settings when /creator add runs before /setup', async () => {
      const database = new BotDatabase(':memory:');
      const category = {
        id: 'category-1',
        type: ChannelType.GuildCategory,
        name: 'category'
      };
      const creator = {
        id: 'creator-1',
        type: ChannelType.GuildVoice,
        name: 'creator',
        lockPermissions: vi.fn().mockResolvedValue(undefined),
        permissionOverwrites: { edit: vi.fn().mockResolvedValue(undefined) },
        parent: category
      };
      const create = vi.fn(async (options: { type: ChannelType }) =>
        options.type === ChannelType.GuildCategory ? category : creator
      );
      const interaction = {
        guild: {
          id: 'guild-1',
          channels: { cache: new Map(), create }
        },
        client: { user: { id: 'bot-1' } },
        memberPermissions: { has: () => true },
        options: {
          getSubcommand: () => 'add',
          getString: () => null,
          getInteger: () => null,
          getChannel: () => null
        },
        deferReply: vi.fn().mockResolvedValue(undefined),
        editReply: vi.fn().mockResolvedValue(undefined)
      } as unknown as ChatInputCommandInteraction;

      try {
        await executeCreatorCommand(interaction, database, new Logger('error', () => undefined));
        expect(
          database.raw
            .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
            .get('guild-1')
        ).toEqual({ default_locale: 'en' });
        expect(
          database.raw
            .prepare('SELECT channel_id FROM creator_channels WHERE guild_id = ?')
            .get('guild-1')
        ).toEqual({ channel_id: 'creator-1' });
      } finally {
        database.close();
      }
    });
  });

  it('validates voice region values', () => {
    expect(isVoiceRegion('us-east')).toBe(true);
    expect(isVoiceRegion('not-a-region')).toBe(false);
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
