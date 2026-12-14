import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChannelType,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
  type VoiceChannel,
  type VoiceState
} from 'discord.js';
import { BotDatabase } from '../src/database/db';
import { Logger } from '../src/core/logger';
import {
  applyChannelPrivacy,
  ChannelDeletionLocks,
  formatChannelName,
  loadUserCreatorPreset,
  removeMemberBlock,
  removeMemberTrust,
  shouldDeleteEmptyChannel,
  transferTempChannelOwnership,
  VoiceEngine,
  type GuildSettingsRecord
} from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe('voice engine helpers', () => {
  it('removes trust without clearing blocks and removes blocks without clearing trust', async () => {
    const member = { id: 'member-1' } as GuildMember;
    const overwrite = {
      allow: { has: (permission: bigint) => permission === PermissionFlagsBits.Connect },
      deny: { has: (permission: bigint) => permission === PermissionFlagsBits.ViewChannel }
    };
    const edit = vi.fn().mockResolvedValue(undefined);
    const channel = {
      permissionOverwrites: {
        cache: new Map([['member-1', overwrite]]),
        edit
      }
    } as unknown as VoiceChannel;

    await removeMemberTrust(channel, member);
    expect(edit).toHaveBeenLastCalledWith(member, {
      ViewChannel: false,
      Connect: null
    });

    await removeMemberBlock(channel, member);
    expect(edit).toHaveBeenLastCalledWith(member, {
      ViewChannel: null,
      Connect: true
    });
  });

  it('formats all supported default channel name placeholders', () => {
    expect(
      formatChannelName("{user}-{username}-{tag}-{count}", {
        user: 'Display Name',
        username: 'name',
        tag: 'name#1234',
        count: 7
      })
    ).toBe('Display Name-name-name#1234-7');
  });

  it('loads a saved preset only for its matching creator channel', () => {
    database = new BotDatabase(':memory:');
    database.createCreatorChannel({
      channel_id: 'creator-1',
      guild_id: 'guild-1',
      category_id: 'category-1',
      default_name: 'Games {user}',
      default_limit: 4
    });
    database.createCreatorChannel({
      channel_id: 'creator-2',
      guild_id: 'guild-1',
      category_id: 'category-2',
      default_name: 'Music {user}',
      default_limit: 8
    });
    const insertPreset = database.raw.prepare(
      `INSERT INTO user_creator_presets
        (user_id, guild_id, creator_channel_id, channel_name, user_limit,
         is_locked, is_hidden, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`
    );
    insertPreset.run('user-1', 'guild-1', 'creator-1', 'Games', 5, '2026-01-01T00:00:00.000Z');
    insertPreset.run('user-1', 'guild-1', 'creator-2', 'Music', 2, '2026-01-01T00:00:00.000Z');

    expect(loadUserCreatorPreset(database.raw, 'user-1', 'guild-1', 'creator-1')).toMatchObject({
      channel_name: 'Games',
      user_limit: 5
    });
    expect(loadUserCreatorPreset(database.raw, 'user-1', 'guild-1', 'creator-2')).toMatchObject({
      channel_name: 'Music',
      user_limit: 2
    });
    expect(
      database.raw
        .prepare(
          `SELECT category_id, default_name, default_limit
           FROM creator_channels WHERE channel_id = ?`
        )
        .get('creator-1')
    ).toEqual({
      category_id: 'category-1',
      default_name: 'Games {user}',
      default_limit: 4
    });
  });

  it('enables built-in voice chat panels by default', () => {
    database = new BotDatabase(':memory:');
    const column = database.raw
      .prepare('PRAGMA table_info(guild_settings)')
      .all()
      .find((entry) => (entry as { name?: string }).name === 'voice_chat_interface_enabled');

    expect(column).toBeDefined();
    database.raw
      .prepare(
        'INSERT INTO guild_settings (guild_id, updated_at_utc) VALUES (?, ?)'
      )
      .run('guild-1', '2026-01-01T00:00:00.000Z');
    const settings = database.raw
      .prepare('SELECT voice_chat_interface_enabled FROM guild_settings WHERE guild_id = ?')
      .get('guild-1') as { voice_chat_interface_enabled: number };

    expect(settings.voice_chat_interface_enabled).toBe(1);
  });

  it('deletes only tracked channels that are empty', () => {
    expect(shouldDeleteEmptyChannel(true, 0)).toBe(true);
    expect(shouldDeleteEmptyChannel(true, 1)).toBe(false);
    expect(shouldDeleteEmptyChannel(false, 0)).toBe(false);
  });

  it('immediately deletes a tracked channel when voiceStateUpdate sees zero members', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
      )
      .run();
    const guild = { id: 'guild-1' } as Guild;
    const deleteChannel = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-1',
      type: ChannelType.GuildVoice,
      guild,
      members: { size: 0 },
      delete: deleteChannel
    } as unknown as VoiceChannel;
    const oldState = {
      guild,
      channelId: channel.id,
      channel
    } as unknown as VoiceState;
    const newState = {
      guild,
      channelId: null,
      channel: null,
      id: 'owner-1'
    } as unknown as VoiceState;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    await engine.handleVoiceStateUpdate(oldState, newState);

    expect(deleteChannel).toHaveBeenCalledOnce();
    expect(
      database.raw
        .prepare('SELECT channel_id FROM active_temp_channels WHERE channel_id = ?')
        .get(channel.id)
    ).toBeUndefined();
  });

  it('suppresses a concurrent duplicate deletion and releases its lock afterward', async () => {
    const locks = new ChannelDeletionLocks();
    let releaseFirstAction = (): void => {};
    let firstActionStarted = (): void => {};
    const firstStarted = new Promise<void>((resolve) => {
      firstActionStarted = resolve;
    });
    const firstActionGate = new Promise<void>((resolve) => {
      releaseFirstAction = resolve;
    });

    const first = locks.run('channel-1', async () => {
      firstActionStarted();
      await firstActionGate;
      return true;
    });
    await firstStarted;

    expect(await locks.run('channel-1', async () => true)).toBe(false);
    releaseFirstAction();
    expect(await first).toBe(true);
    expect(await locks.run('channel-1', async () => true)).toBe(true);
  });

  it('keeps reconciliation records on unavailable guilds and transient channel fetches', async () => {
    database = new BotDatabase(':memory:');
    const channelIds = ['unavailable', 'transient', 'unknown', 'empty', 'not-cached'];
    const insertActive = database.raw.prepare(
      `INSERT INTO active_temp_channels
        (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
       VALUES (?, ?, 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
    );
    for (const id of channelIds) {
      insertActive.run(id, `guild-${id}`);
    }

    const makeGuild = (
      id: string,
      available: boolean,
      fetch: (channelId: string) => Promise<unknown>
    ): Guild =>
      ({
        id,
        available,
        channels: { cache: new Map(), fetch }
      }) as unknown as Guild;
    const emptyDelete = vi.fn().mockResolvedValue(undefined);
    const emptyChannel = {
      id: 'empty',
      type: ChannelType.GuildVoice,
      guild: { id: 'guild-empty' },
      members: { size: 0 },
      delete: emptyDelete
    } as unknown as VoiceChannel;

    const unavailableFetch = vi.fn().mockResolvedValue(null);
    const transientFetch = vi.fn().mockRejectedValue(
      Object.assign(new Error('temporary network failure'), { code: 50001 })
    );
    const unknownFetch = vi.fn().mockRejectedValue(
      Object.assign(new Error('Unknown Channel'), { code: 10003 })
    );
    const emptyFetch = vi.fn().mockResolvedValue(emptyChannel);
    const missingFetch = vi.fn().mockResolvedValue(null);
    const guilds = [
      makeGuild('guild-unavailable', false, unavailableFetch),
      makeGuild('guild-transient', true, transientFetch),
      makeGuild('guild-unknown', true, unknownFetch),
      makeGuild('guild-empty', true, emptyFetch),
      makeGuild('guild-not-cached', true, missingFetch)
    ];
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    await engine.reconcileOnReady(guilds);

    const remaining = database.raw
      .prepare('SELECT channel_id FROM active_temp_channels ORDER BY channel_id')
      .all() as Array<{ channel_id: string }>;
    expect(remaining.map(({ channel_id }) => channel_id)).toEqual([
      'not-cached',
      'transient',
      'unavailable'
    ]);
    expect(unavailableFetch).not.toHaveBeenCalled();
    expect(transientFetch).toHaveBeenCalledWith('transient');
    expect(unknownFetch).toHaveBeenCalledWith('unknown');
    expect(missingFetch).toHaveBeenCalledWith('not-cached');
    expect(emptyDelete).toHaveBeenCalledOnce();
  });

  it.each([
    ['public', null, [['guild-1', { ViewChannel: null, Connect: null }]]],
    [
      'public',
      'role-1',
      [
        ['guild-1', { ViewChannel: false, Connect: false }],
        ['role-1', { ViewChannel: true, Connect: true }]
      ]
    ],
    ['locked', null, [['guild-1', { ViewChannel: null, Connect: false }]]],
    [
      'locked',
      'role-1',
      [
        ['guild-1', { ViewChannel: false, Connect: false }],
        ['role-1', { Connect: false }]
      ]
    ],
    ['hidden', null, [['guild-1', { ViewChannel: false, Connect: false }]]],
    [
      'hidden',
      'role-1',
      [
        ['guild-1', { ViewChannel: false, Connect: false }],
        ['role-1', { ViewChannel: false, Connect: false }]
      ]
    ]
  ] as const)(
    'applies %s privacy with access role %s',
    async (privacy, accessRoleId, expectedEdits) => {
      const edit = vi.fn().mockResolvedValue(undefined);
      const channel = {
        guild: { roles: { everyone: { id: 'guild-1' } } },
        parent: null,
        permissionOverwrites: { edit }
      } as unknown as VoiceChannel;
      const settings = {
        sync_category_perms: 0,
        access_role_id: accessRoleId
      } as GuildSettingsRecord;

      await applyChannelPrivacy(channel, settings, privacy);

      expect(edit.mock.calls).toEqual(expectedEdits);
    }
  );

  it('toggles only the current channel control panel and preserves guild defaults', async () => {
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
    const channel = {
      id: 'temp-1',
      guild: { id: 'guild-1' },
      send,
      messages: { fetch: fetchMessage }
    } as unknown as VoiceChannel;
    const settings = {
      default_locale: 'en',
      panel_color: null,
      panel_title: null,
      panel_description: null,
      panel_image_url: null,
      panel_thumbnail_url: null,
      voice_chat_interface_enabled: 0
    } as GuildSettingsRecord;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    expect(await engine.toggleControlPanel(channel, settings)).toBe(true);
    expect(await engine.toggleControlPanel(channel, settings)).toBe(false);
    expect(send).toHaveBeenCalledOnce();
    expect(fetchMessage).toHaveBeenCalledWith('panel-1');
    expect(deleteMessage).toHaveBeenCalledOnce();
    expect(
      database.raw
        .prepare('SELECT voice_chat_interface_enabled FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ voice_chat_interface_enabled: 0 });
  });

  it('serializes competing ownership transfers and ignores a departed old owner', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
      )
      .run();

    const deleteOldOwner = vi.fn().mockRejectedValue(
      Object.assign(new Error('Unknown Member'), { code: 10007 })
    );
    const edit = vi.fn(async () => {
      expect(
        database?.raw
          .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
          .get('temp-1')
      ).toEqual({ owner_id: 'owner-2' });
    });
    const channel = {
      id: 'temp-1',
      guild: { id: 'guild-1', channels: { cache: new Map() } },
      permissionOverwrites: {
        cache: new Map([['owner-1', { delete: deleteOldOwner }]]),
        edit
      }
    } as unknown as VoiceChannel;

    const results = await Promise.allSettled([
      transferTempChannelOwnership(database, channel, 'owner-1', 'owner-2'),
      transferTempChannelOwnership(database, channel, 'owner-1', 'owner-3')
    ]);

    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(({ status }) => status === 'rejected')).toHaveLength(1);
    expect(
      database.raw
        .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
        .get('temp-1')
    ).toEqual({ owner_id: 'owner-2' });
    expect(deleteOldOwner).toHaveBeenCalledOnce();
    expect(edit).toHaveBeenCalledOnce();
    expect(edit.mock.calls[0]?.[1]).not.toHaveProperty('ManageChannels');
  });
});
