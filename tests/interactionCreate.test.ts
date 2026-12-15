import { EventEmitter } from 'node:events';
import {
  ChannelType,
  Events,
  type ButtonInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type VoiceChannel,
  type UserSelectMenuInteraction
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { t } from '../src/core/i18n';
import { BotDatabase } from '../src/database/db';
import { registerInteractionCreate } from '../src/discord/events/interactionCreate';
import { VoiceEngine } from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe('chat control button', () => {
  it('uses the configured guild locale in the generic interaction error handler', async () => {
    database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', { default_locale: 'ar' });
    const client = new EventEmitter() as unknown as Client;
    registerInteractionCreate(
      client,
      database,
      new VoiceEngine(database, new Logger('error', () => undefined)),
      new Logger('error', () => undefined)
    );
    const reply = vi.fn().mockResolvedValue(undefined);
    const interaction = {
      id: 'interaction-failure',
      guildId: 'guild-1',
      isChatInputCommand: () => {
        throw new Error('dispatch failure');
      },
      isRepliable: () => true,
      replied: false,
      deferred: false,
      reply
    } as unknown as import('discord.js').Interaction;

    client.emit(Events.InteractionCreate, interaction);
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith({
        content: t('ar', 'errorGeneric'),
        ephemeral: true
      })
    );
  });

  it('normalizes Arabic-Indic digits in the user-limit modal', async () => {
    database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', { default_locale: 'ar' });
    database.createCreatorChannel({
      channel_id: 'creator-1',
      guild_id: 'guild-1',
      category_id: null,
      default_name: 'Room',
      default_limit: 0
    });
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());

    const member = {
      id: 'owner-1',
      user: { bot: false },
      voice: { channelId: 'temp-1' }
    } as unknown as GuildMember;
    const setUserLimit = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-1',
      type: ChannelType.GuildVoice,
      setUserLimit
    } as unknown as VoiceChannel;
    const guild = {
      id: 'guild-1',
      voiceStates: {
        cache: new Map([['owner-1', {
          id: 'owner-1',
          channelId: 'temp-1',
          member
        }]])
      },
      members: { cache: new Map([['owner-1', member]]) },
      channels: { cache: new Map([['temp-1', channel]]) }
    } as unknown as Guild;
    Object.assign(channel, { guild });

    const client = new EventEmitter() as unknown as Client;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    registerInteractionCreate(client, database, engine, new Logger('error', () => undefined));
    let deferred = false;
    const editReply = vi.fn().mockResolvedValue(undefined);
    const interaction = {
      id: 'interaction-limit',
      guildId: 'guild-1',
      guild,
      user: { id: 'owner-1' },
      customId: 'tv:limit:temp-1',
      fields: { getTextInputValue: () => '٠٧' },
      get deferred() {
        return deferred;
      },
      replied: false,
      isChatInputCommand: () => false,
      isButton: () => false,
      isModalSubmit: () => true,
      isStringSelectMenu: () => false,
      isUserSelectMenu: () => false,
      isRepliable: () => true,
      deferReply: vi.fn(async () => {
        deferred = true;
      }),
      editReply
    };

    client.emit(Events.InteractionCreate, interaction);
    await vi.waitFor(() =>
      expect(editReply).toHaveBeenCalledWith({ content: t('ar', 'limitSaved') })
    );
    expect(setUserLimit).toHaveBeenCalledWith(7);
  });

  it('toggles only the current temporary channel panel', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO guild_settings (guild_id, voice_chat_interface_enabled, updated_at_utc)
         VALUES ('guild-1', 0, '2026-01-01T00:00:00.000Z')`
      )
      .run();
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
      )
      .run();

    const deleteMessage = vi.fn().mockResolvedValue(undefined);
    const send = vi.fn().mockResolvedValue({ id: 'panel-1' });
    const fetchMessage = vi.fn().mockResolvedValue({ delete: deleteMessage });
    const channelCache = new Map<string, VoiceChannel>();
    const memberCache = new Map<string, GuildMember>();
    const guild = {
      id: 'guild-1',
      channels: { cache: channelCache },
      members: { cache: memberCache }
    } as unknown as Guild;
    const member = {
      id: 'owner-1',
      voice: { channelId: 'temp-1' }
    } as unknown as GuildMember;
    const channel = {
      id: 'temp-1',
      type: ChannelType.GuildVoice,
      guild,
      members: new Map(),
      send,
      messages: { fetch: fetchMessage }
    } as unknown as VoiceChannel;
    channelCache.set(channel.id, channel);
    memberCache.set(member.id, member);

    const client = new EventEmitter() as unknown as Client;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    registerInteractionCreate(client, database, engine, new Logger('error', () => undefined));

    const makeInteraction = (): ButtonInteraction => {
      let deferred = false;
      return {
        id: 'interaction-1',
        guildId: 'guild-1',
        guild,
        user: { id: 'owner-1' },
        customId: 'tv:chat',
        get deferred() {
          return deferred;
        },
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => true,
        isModalSubmit: () => false,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => false,
        isRepliable: () => true,
        deferReply: vi.fn(async () => {
          deferred = true;
        }),
        editReply: vi.fn(async () => ({}))
      } as unknown as ButtonInteraction;
    };

    const enabledInteraction = makeInteraction();
    client.emit(Events.InteractionCreate, enabledInteraction);
    await vi.waitFor(() => expect(enabledInteraction.editReply).toHaveBeenCalledWith({
      content: 'A control panel was posted in this temporary channel only.'
    }));

    const disabledInteraction = makeInteraction();
    client.emit(Events.InteractionCreate, disabledInteraction);
    await vi.waitFor(() => expect(disabledInteraction.editReply).toHaveBeenCalledWith({
      content: 'The control panel was removed from this temporary channel only.'
    }));

    expect(send).toHaveBeenCalledOnce();
    expect(fetchMessage).toHaveBeenCalledWith('panel-1');
    expect(deleteMessage).toHaveBeenCalledOnce();
    expect(
      database.raw
        .prepare('SELECT voice_chat_interface_enabled FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ voice_chat_interface_enabled: 0 });
  });

  describe('user selection safety', () => {
    it.each(['block', 'untrust', 'unblock', 'kick', 'transfer'])(
      'rejects selecting the bot itself for %s before fetching or changing permissions',
      async (action) => {
      database = new BotDatabase(':memory:');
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
      const fetchMember = vi.fn();
      const channel = {
        id: 'temp-1',
        type: ChannelType.GuildVoice,
        members: new Map(),
        permissionOverwrites: { edit: vi.fn(), delete: vi.fn() }
      };
      const guild = {
        id: 'guild-1',
        members: { cache: new Map([['owner-1', owner]]), fetch: fetchMember },
        channels: { cache: new Map([['temp-1', channel]]) }
      } as unknown as Guild;
      const client = Object.assign(new EventEmitter(), { user: { id: 'bot-1' } }) as Client;
      const engine = new VoiceEngine(database, new Logger('error', () => undefined));
      registerInteractionCreate(client, database, engine, new Logger('error', () => undefined));

      let deferred = false;
      const editReply = vi.fn(async () => ({}));
      const interaction = {
        id: 'interaction-2',
        guildId: 'guild-1',
        guild,
        client,
        user: { id: 'owner-1' },
        customId: `tv:${action}:temp-1`,
        values: ['bot-1'],
        get deferred() {
          return deferred;
        },
        replied: false,
        isChatInputCommand: () => false,
        isButton: () => false,
        isModalSubmit: () => false,
        isStringSelectMenu: () => false,
        isUserSelectMenu: () => true,
        isRepliable: () => true,
        deferReply: vi.fn(async () => {
          deferred = true;
        }),
        editReply
      } as unknown as UserSelectMenuInteraction;

      client.emit(Events.InteractionCreate, interaction);
      await vi.waitFor(() =>
        expect(editReply).toHaveBeenCalledWith({
          content: 'The bot cannot be targeted for this action.',
          components: []
        })
      );

      expect(fetchMember).not.toHaveBeenCalled();
      expect(channel.permissionOverwrites.edit).not.toHaveBeenCalled();
      }
    );
  });
});
