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
  countHumanVoiceOccupants,
  ensureBotChannelPermissions,
  formatChannelName,
  isWithinCreationGraceWindow,
  loadUserCreatorPreset,
  OWNER_CLAIM_GRACE_MS,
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
    const botPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const channel = {
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['member-1', overwrite],
          ['bot-1', {
            allow: {
              has: (permission: bigint) => (botPermissions & permission) !== 0n
            }
          }]
        ]),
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

  it('counts human occupants from voice states, including states without cached members', () => {
    const human = { user: { bot: false } } as GuildMember;
    const bot = { user: { bot: true } } as GuildMember;
    const guild = {
      voiceStates: {
        cache: new Map([
          ['human-1', { id: 'human-1', channelId: 'temp-1', member: human }],
          ['uncached-human', { id: 'uncached-human', channelId: 'temp-1', member: null }],
          ['bot-1', { id: 'bot-1', channelId: 'temp-1', member: bot }],
          ['other-channel', { id: 'other-channel', channelId: 'temp-2', member: human }]
        ])
      },
      members: { cache: new Map() }
    } as unknown as Guild;

    expect(countHumanVoiceOccupants(guild, 'temp-1')).toBe(2);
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
    const guild = { id: 'guild-1', voiceStates: { cache: new Map() } } as unknown as Guild;
    const deleteChannel = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-1',
      type: ChannelType.GuildVoice,
      guild,
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['bot-1', {
            allow: {
              has: (permission: bigint) =>
                [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect,
                  PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers]
                  .includes(permission)
            }
          }]
        ])
      },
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
    const channelIds = ['unavailable', 'transient', 'unknown', 'empty', 'not-cached', 'young'];
    const insertActive = database.raw.prepare(
      `INSERT INTO active_temp_channels
        (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
       VALUES (?, ?, 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
    );
    for (const id of channelIds) {
      insertActive.run(id, `guild-${id}`);
    }

    database.raw
      .prepare("UPDATE active_temp_channels SET created_at_utc = ? WHERE channel_id = 'young'")
      .run(new Date().toISOString());
    const makeGuild = (
      id: string,
      available: boolean,
      fetch: (channelId: string) => Promise<unknown>
    ): Guild =>
      ({
        id,
        available,
        voiceStates: { cache: new Map() },
        channels: { cache: new Map(), fetch }
      }) as unknown as Guild;
    const emptyDelete = vi.fn().mockResolvedValue(undefined);
    const emptyChannel = {
      id: 'empty',
      type: ChannelType.GuildVoice,
      guild: { id: 'guild-empty', voiceStates: { cache: new Map() } },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([['bot-1', {
          allow: {
            has: (permission: bigint) =>
              [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect,
                PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers]
                .includes(permission)
          }
        }]])
      },
      delete: emptyDelete
    } as unknown as VoiceChannel;
    const youngDelete = vi.fn().mockResolvedValue(undefined);
    const youngChannel = {
      ...emptyChannel,
      id: 'young',
      guild: { id: 'guild-young', voiceStates: { cache: new Map() } },
      delete: youngDelete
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
      makeGuild('guild-not-cached', true, missingFetch),
      makeGuild('guild-young', true, vi.fn().mockResolvedValue(youngChannel))
    ];
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    await engine.reconcileOnReady(guilds);

    const remaining = database.raw
      .prepare('SELECT channel_id FROM active_temp_channels ORDER BY channel_id')
      .all() as Array<{ channel_id: string }>;
    expect(remaining.map(({ channel_id }) => channel_id)).toEqual([
      'not-cached',
      'transient',
      'unavailable',
      'young'
    ]);
    expect(unavailableFetch).not.toHaveBeenCalled();
    expect(transientFetch).toHaveBeenCalledWith('transient');
    expect(unknownFetch).toHaveBeenCalledWith('unknown');
    expect(missingFetch).toHaveBeenCalledWith('not-cached');
    expect(emptyDelete).toHaveBeenCalledOnce();
    expect(youngDelete).not.toHaveBeenCalled();
    expect(isWithinCreationGraceWindow(new Date().toISOString())).toBe(true);
    expect(isWithinCreationGraceWindow('2020-01-01T00:00:00.000Z')).toBe(false);
  });

  it('purges all persisted guild records when a guild is absent during reconciliation', async () => {
    database = new BotDatabase(':memory:');
    for (const guildId of ['departed', 'present']) {
      database.updateGuildConfiguration(guildId, { default_locale: 'en' });
      database.createCreatorChannel({
        channel_id: `creator-${guildId}`,
        guild_id: guildId,
        category_id: null,
        default_name: 'Room',
        default_limit: 0
      });
      database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
           VALUES (?, ?, ?, 'owner-1', ?)`
        )
        .run(
          `temp-${guildId}`,
          guildId,
          `creator-${guildId}`,
          new Date().toISOString()
        );
      database.raw
        .prepare(
          `INSERT INTO user_creator_presets
            (user_id, guild_id, creator_channel_id, updated_at_utc)
           VALUES ('user-1', ?, ?, ?)`
        )
        .run(guildId, `creator-${guildId}`, new Date().toISOString());
    }

    const presentGuild = {
      id: 'present',
      available: true,
      voiceStates: { cache: new Map() },
      members: { cache: new Map() },
      channels: {
        cache: new Map(),
        fetch: vi.fn().mockResolvedValue(null)
      }
    } as unknown as Guild;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    await engine.reconcileOnReady([presentGuild]);

    for (const table of [
      'active_temp_channels',
      'creator_channels',
      'user_creator_presets',
      'guild_settings'
    ]) {
      expect(
        database.raw.prepare(`SELECT guild_id FROM ${table} WHERE guild_id = ?`).get('departed')
      ).toBeUndefined();
      expect(
        database.raw.prepare(`SELECT guild_id FROM ${table} WHERE guild_id = ?`).get('present')
      ).toBeDefined();
    }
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
      const set = vi.fn().mockResolvedValue(undefined);
      const botAllow = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
        PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
      const channel = {
        guild: {
          id: 'guild-1',
          roles: {
            everyone: { id: 'guild-1' },
            cache: new Map(
              accessRoleId
                ? [[accessRoleId, { id: accessRoleId, managed: false }]]
                : []
            ),
            fetch: vi.fn()
          }
        },
        parent: null,
        client: { user: { id: 'bot-1' } },
        permissionOverwrites: {
          cache: new Map([['bot-1', {
            id: 'bot-1',
            type: 1,
            allow: { bitfield: botAllow, has: (permission: bigint) => (botAllow & permission) !== 0n },
            deny: { bitfield: 0n }
          }]]),
          set
        }
      } as unknown as VoiceChannel;
      const settings = {
        sync_category_perms: 0,
        access_role_id: accessRoleId
      } as GuildSettingsRecord;

      await applyChannelPrivacy(channel, settings, privacy);

      const overwrites = set.mock.calls[0]?.[0] as Array<{
        id: string;
        allow: bigint;
        deny: bigint;
      }>;
      const byId = new Map(overwrites.map((item) => [item.id, item]));
      expect(set).toHaveBeenCalledOnce();
      expect(byId.get('guild-1')).toMatchObject({
        allow: expectedEdits[0]?.[1].ViewChannel === true
          ? PermissionFlagsBits.ViewChannel
          : 0n
      });
      expect((byId.get('guild-1')?.deny ?? 0n) & PermissionFlagsBits.ViewChannel).toBe(
        expectedEdits[0]?.[1].ViewChannel === false ? PermissionFlagsBits.ViewChannel : 0n
      );
      expect((byId.get('guild-1')?.deny ?? 0n) & PermissionFlagsBits.Connect).toBe(
        expectedEdits[0]?.[1].Connect === false ? PermissionFlagsBits.Connect : 0n
      );
      if (accessRoleId) {
        const roleOverwrite = byId.get(accessRoleId);
        expect((roleOverwrite?.allow ?? 0n) & PermissionFlagsBits.ViewChannel).toBe(
          privacy === 'hidden' ? 0n : PermissionFlagsBits.ViewChannel
        );
        expect((roleOverwrite?.allow ?? 0n) & PermissionFlagsBits.Connect).toBe(
          privacy === 'public' ? PermissionFlagsBits.Connect : 0n
        );
        expect((roleOverwrite?.deny ?? 0n) & PermissionFlagsBits.Connect).toBe(
          privacy === 'public' ? 0n : PermissionFlagsBits.Connect
        );
      }
    }
  );

  it('clears stale everyone privacy overrides when returning to public without category sync', async () => {
    const staleDeny = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect;
    const set = vi.fn().mockResolvedValue(undefined);
    const botAllow = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const channel = {
      id: 'temp-1',
      guild: { roles: { everyone: { id: 'guild-1' } } },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['guild-1', {
            id: 'guild-1',
            type: 0,
            allow: { bitfield: 0n },
            deny: { bitfield: staleDeny }
          }],
          ['bot-1', {
            id: 'bot-1',
            type: 1,
            allow: {
              bitfield: botAllow,
              has: (permission: bigint) => (botAllow & permission) !== 0n
            },
            deny: { bitfield: 0n }
          }]
        ]),
        set
      }
    } as unknown as VoiceChannel;

    await applyChannelPrivacy(
      channel,
      { sync_category_perms: 0, access_role_id: null } as GuildSettingsRecord,
      'public'
    );

    const overwrites = set.mock.calls[0]?.[0] as Array<{
      id: string;
      allow: bigint;
      deny: bigint;
    }>;
    const everyone = overwrites.find(({ id }) => id === 'guild-1');
    expect((everyone?.deny ?? 0n) & staleDeny).toBe(0n);
  });

  it('clears a deleted access role and retries privacy overwrites without it', async () => {
    database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', { access_role_id: 'deleted-role' });
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-role-repair', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const set = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Unknown Role'), { code: 10011 }))
      .mockResolvedValue(undefined);
    const botAllow = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const guild = {
      id: 'guild-1',
      roles: {
        everyone: { id: 'guild-1' },
        cache: new Map([['deleted-role', { id: 'deleted-role', managed: false }]]),
        fetch: vi.fn()
      }
    };
    const channel = {
      id: 'temp-role-repair',
      guild,
      parent: null,
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([['bot-1', {
          id: 'bot-1',
          type: 1,
          allow: {
            bitfield: botAllow,
            has: (permission: bigint) => (botAllow & permission) !== 0n
          },
          deny: { bitfield: 0n }
        }]]),
        set
      }
    } as unknown as VoiceChannel;

    await applyChannelPrivacy(
      channel,
      { sync_category_perms: 0, access_role_id: 'deleted-role' } as GuildSettingsRecord,
      'hidden',
      undefined,
      'owner-1',
      { database, expectedOwnerId: 'owner-1' }
    );

    expect(set).toHaveBeenCalledTimes(2);
    expect(set.mock.calls[1]?.[0]).not.toContainEqual(
      expect.objectContaining({ id: 'deleted-role' })
    );
    expect(
      database.raw
        .prepare('SELECT access_role_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ access_role_id: null });
  });

  it('clears a missing configured access role before applying privacy', async () => {
    database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', { access_role_id: 'missing-role' });
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-missing-role', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const fetch = vi.fn().mockRejectedValue(
      Object.assign(new Error('Unknown Role'), { code: 10011 })
    );
    const set = vi.fn().mockResolvedValue(undefined);
    const botPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const channel = {
      id: 'temp-missing-role',
      guild: {
        id: 'guild-1',
        roles: {
          everyone: { id: 'guild-1' },
          cache: new Map(),
          fetch
        }
      },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([['bot-1', {
          id: 'bot-1',
          allow: {
            bitfield: botPermissions,
            has: (permission: bigint) => (botPermissions & permission) !== 0n
          },
          deny: { bitfield: 0n }
        }]]),
        set
      }
    } as unknown as VoiceChannel;

    await applyChannelPrivacy(
      channel,
      { sync_category_perms: 0, access_role_id: 'missing-role' } as GuildSettingsRecord,
      'locked',
      undefined,
      'owner-1',
      { database, expectedOwnerId: 'owner-1' }
    );

    expect(fetch).toHaveBeenCalledWith('missing-role');
    expect(set).toHaveBeenCalledOnce();
    expect(set.mock.calls[0]?.[0]).not.toContainEqual(
      expect.objectContaining({ id: 'missing-role' })
    );
    expect(
      database.raw
        .prepare('SELECT access_role_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ access_role_id: null });
  });

  it('rolls back permission overwrites if a transfer target leaves before commit', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-transfer-target', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const voiceStates = new Map<string, { id: string; channelId: string; member: { user: { bot: false } } }>([
      ['owner-1', { id: 'owner-1', channelId: 'temp-transfer-target', member: { user: { bot: false } } }],
      ['owner-2', { id: 'owner-2', channelId: 'temp-transfer-target', member: { user: { bot: false } } }]
    ]);
    const guild = {
      id: 'guild-1',
      voiceStates: { cache: voiceStates },
      members: { cache: new Map() },
      channels: { cache: new Map() }
    } as unknown as Guild;
    const botPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const overwriteSnapshot = [
      {
        id: 'owner-1',
        type: 1,
        allow: PermissionFlagsBits.ViewChannel,
        deny: 0n
      },
      { id: 'bot-1', type: 1, allow: botPermissions, deny: 0n }
    ];
    const edit = vi.fn(async (memberId: string) => {
      if (memberId === 'owner-2') {
        voiceStates.delete('owner-2');
      }
    });
    const set = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-transfer-target',
      guild,
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['owner-1', {
            id: 'owner-1',
            type: 1,
            allow: { bitfield: PermissionFlagsBits.ViewChannel },
            deny: { bitfield: 0n }
          }],
          ['bot-1', {
            id: 'bot-1',
            type: 1,
            allow: {
              bitfield: botPermissions,
              has: (permission: bigint) => (botPermissions & permission) !== 0n
            },
            deny: { bitfield: 0n }
          }]
        ]),
        edit,
        set
      }
    } as unknown as VoiceChannel;

    await expect(
      transferTempChannelOwnership(
        database,
        channel,
        'owner-1',
        'owner-2',
        'ownershipTransferred',
        true
      )
    ).rejects.toThrow('no longer eligible');

    expect(set).toHaveBeenCalledOnce();
    expect(set).toHaveBeenCalledWith(overwriteSnapshot);
    expect(
      database.raw
        .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
        .get(channel.id)
    ).toEqual({ owner_id: 'owner-1' });
  });

  it('reapplies complete category overwrite bases while layering privacy and owner/bot access', async () => {
    const categoryRoleAllow = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect;
    const categoryRoleDeny = PermissionFlagsBits.ManageChannels;
    const botAllow = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const category = {
      type: ChannelType.GuildCategory,
      permissionOverwrites: {
        cache: new Map([
          ['category-role', {
            id: 'category-role',
            type: 0,
            allow: {
              bitfield: categoryRoleAllow,
              has: (permission: bigint) => (categoryRoleAllow & permission) !== 0n
            },
            deny: {
              bitfield: categoryRoleDeny,
              has: (permission: bigint) => (categoryRoleDeny & permission) !== 0n
            }
          }]
        ])
      }
    };
    const set = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-1',
      parent: category,
      guild: { roles: { everyone: { id: 'guild-1' } } },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([['bot-1', {
          id: 'bot-1',
          type: 1,
          allow: {
            bitfield: botAllow,
            has: (permission: bigint) => (botAllow & permission) !== 0n
          },
          deny: { bitfield: 0n }
        }]]),
        set
      }
    } as unknown as VoiceChannel;

    await applyChannelPrivacy(
      channel,
      { sync_category_perms: 1, access_role_id: null } as GuildSettingsRecord,
      'hidden',
      undefined,
      'owner-1'
    );

    const overwrites = set.mock.calls[0]?.[0] as Array<{
      id: string;
      allow: bigint;
      deny: bigint;
    }>;
    const byId = new Map(overwrites.map((item) => [item.id, item]));
    expect(byId.get('category-role')).toMatchObject({
      allow: categoryRoleAllow,
      deny: categoryRoleDeny
    });
    expect((byId.get('guild-1')?.deny ?? 0n) & PermissionFlagsBits.ViewChannel).toBe(
      PermissionFlagsBits.ViewChannel
    );
    expect((byId.get('guild-1')?.deny ?? 0n) & PermissionFlagsBits.Connect).toBe(
      PermissionFlagsBits.Connect
    );
    expect((byId.get('owner-1')?.allow ?? 0n) & PermissionFlagsBits.Connect).toBe(
      PermissionFlagsBits.Connect
    );
    expect((byId.get('bot-1')?.allow ?? 0n) & PermissionFlagsBits.MoveMembers).toBe(
      PermissionFlagsBits.MoveMembers
    );
  });

  it('ages out a tracked channel after repeated permanent deletion failures', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-zombie', 'guild-1', 'creator-1', 'owner-1', '2026-01-01T00:00:00.000Z')`
      )
      .run();
    const logLines: string[] = [];
    const logger = new Logger('error', (line) => logLines.push(line));
    const editBotOverwrite = vi.fn().mockResolvedValue(undefined);
    const deleteChannel = vi.fn().mockRejectedValue(
      Object.assign(new Error('Missing Permissions'), { code: 50013 })
    );
    const channel = {
      id: 'temp-zombie',
      guild: { id: 'guild-1' },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map(),
        edit: editBotOverwrite
      },
      delete: deleteChannel
    } as unknown as VoiceChannel;
    const engine = new VoiceEngine(database, logger);

    expect(await engine.deleteTempChannel(channel)).toBe(false);
    expect(await engine.deleteTempChannel(channel)).toBe(false);
    expect(await engine.deleteTempChannel(channel)).toBe(false);

    expect(deleteChannel).toHaveBeenCalledTimes(3);
    expect(editBotOverwrite).toHaveBeenCalledWith('bot-1', {
      ViewChannel: true,
      Connect: true,
      ManageChannels: true,
      MoveMembers: true
    });
    expect(editBotOverwrite.mock.invocationCallOrder[0]).toBeLessThan(
      deleteChannel.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
    );
    expect(
      database.raw
        .prepare('SELECT channel_id FROM active_temp_channels WHERE channel_id = ?')
        .get(channel.id)
    ).toBeUndefined();
    expect(logLines.some((line) => line.includes('Removed a temporary channel record'))).toBe(true);
  });

    it('cancels empty-channel deletion when a join arrives during permission repair', async () => {
      database = new BotDatabase(':memory:');
      database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
           VALUES ('temp-delete-race', 'guild-1', 'creator-1', 'owner-1', ?)`
        )
        .run(new Date().toISOString());
      const guild = {
        id: 'guild-1',
        voiceStates: { cache: new Map() },
        members: { cache: new Map() },
        channels: { cache: new Map() }
      } as unknown as Guild;
      let releaseRepair!: () => void;
      const repairGate = new Promise<void>((resolve) => {
        releaseRepair = resolve;
      });
      const edit = vi.fn(() => repairGate);
      const deleteChannel = vi.fn().mockResolvedValue(undefined);
      const channel = {
        id: 'temp-delete-race',
        type: ChannelType.GuildVoice,
        guild,
        client: { user: { id: 'bot-1' } },
        permissionOverwrites: { cache: new Map(), edit },
        delete: deleteChannel
      } as unknown as VoiceChannel;
      const engine = new VoiceEngine(database, new Logger('error', () => undefined));
      const leaving = {
        id: 'leaver',
        channelId: channel.id,
        guild,
        channel,
        member: { user: { bot: false } }
      } as unknown as VoiceState;
      const disconnected = {
        id: 'leaver',
        channelId: null,
        guild,
        channel: null,
        member: null
      } as unknown as VoiceState;

      const deletion = engine.handleVoiceStateUpdate(leaving, disconnected);
      await vi.waitFor(() => expect(edit).toHaveBeenCalledOnce());

      const joiningMember = {
        id: 'joiner',
        user: { bot: false }
      } as unknown as GuildMember;
      await engine.handleVoiceStateUpdate(
        {
          id: 'joiner',
          channelId: null,
          guild,
          channel: null,
          member: null
        } as unknown as VoiceState,
        {
          id: 'joiner',
          channelId: channel.id,
          guild,
          channel,
          member: joiningMember
        } as unknown as VoiceState
      );
      releaseRepair();
      await deletion;

      expect(deleteChannel).not.toHaveBeenCalled();
      expect(
        database.raw
          .prepare('SELECT channel_id FROM active_temp_channels WHERE channel_id = ?')
          .get(channel.id)
      ).toEqual({ channel_id: channel.id });
    });

    it('still immediately deletes an empty tracked channel after permission repair', async () => {
      database = new BotDatabase(':memory:');
      database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
           VALUES ('temp-delete-empty', 'guild-1', 'creator-1', 'owner-1', ?)`
        )
        .run(new Date().toISOString());
      const guild = {
        id: 'guild-1',
        voiceStates: { cache: new Map() },
        members: { cache: new Map() },
        channels: { cache: new Map() }
      } as unknown as Guild;
      const botPermissions = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
        PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
      const deleteChannel = vi.fn().mockResolvedValue(undefined);
      const channel = {
        id: 'temp-delete-empty',
        type: ChannelType.GuildVoice,
        guild,
        client: { user: { id: 'bot-1' } },
        permissionOverwrites: {
          cache: new Map([['bot-1', {
            id: 'bot-1',
            allow: {
              has: (permission: bigint) => (botPermissions & permission) !== 0n
            }
          }]])
        },
        delete: deleteChannel
      } as unknown as VoiceChannel;
      const engine = new VoiceEngine(database, new Logger('error', () => undefined));

      await engine.handleVoiceStateUpdate(
        {
          id: 'leaver',
          channelId: channel.id,
          guild,
          channel,
          member: { user: { bot: false } }
        } as unknown as VoiceState,
        {
          id: 'leaver',
          channelId: null,
          guild,
          channel: null,
          member: null
        } as unknown as VoiceState
      );

      expect(deleteChannel).toHaveBeenCalledOnce();
    });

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
      ).toEqual({ owner_id: 'owner-1' });
    });
    const channel = {
      id: 'temp-1',
      guild: { id: 'guild-1', channels: { cache: new Map() } },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['owner-1', {
            id: 'owner-1',
            type: 1,
            allow: { bitfield: PermissionFlagsBits.ViewChannel },
            deny: { bitfield: 0n },
            delete: deleteOldOwner
          }],
          ['bot-1', {
            id: 'bot-1',
            type: 1,
            allow: {
              bitfield: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
                PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers,
              has: (permission: bigint) =>
                [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect,
                  PermissionFlagsBits.ManageChannels, PermissionFlagsBits.MoveMembers]
                  .includes(permission)
            },
            deny: { bitfield: 0n }
          }]
        ]),
        edit,
        set: vi.fn().mockResolvedValue(undefined)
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

  it('restores the previous owner and overwrite snapshot when transfer cleanup fails', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-transfer-rollback', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const required = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const ownerOverwrite = {
      id: 'owner-1',
      type: 1,
      allow: { bitfield: PermissionFlagsBits.ViewChannel },
      deny: { bitfield: 0n },
      delete: vi.fn().mockRejectedValue(
        Object.assign(new Error('Missing Permissions'), { code: 50013 })
      )
    };
    const set = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-transfer-rollback',
      guild: { id: 'guild-1' },
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['owner-1', ownerOverwrite],
          ['bot-1', {
            id: 'bot-1',
            type: 1,
            allow: {
              bitfield: required,
              has: (permission: bigint) => (required & permission) !== 0n
            },
            deny: { bitfield: 0n }
          }]
        ]),
        edit: vi.fn().mockResolvedValue(undefined),
        set
      }
    } as unknown as VoiceChannel;

    await expect(
      transferTempChannelOwnership(database, channel, 'owner-1', 'owner-2')
    ).rejects.toThrow('Missing Permissions');
    expect(
      database.raw
        .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
        .get(channel.id)
    ).toEqual({ owner_id: 'owner-1' });
    expect(set).toHaveBeenCalledOnce();
    expect(set.mock.calls[0]?.[0]).toMatchObject([
      { id: 'owner-1', allow: PermissionFlagsBits.ViewChannel, deny: 0n },
      { id: 'bot-1', allow: required, deny: 0n }
    ]);
  });

  it('revalidates channel ownership after waiting for the per-channel queue', async () => {
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-guard', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    const channel = {
      id: 'temp-guard',
      guild: { id: 'guild-1' }
    } as VoiceChannel;
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocker = engine.withChannelMutation(channel.id, async () => {
      started();
      await gate;
    });
    await entered;

    const action = vi.fn().mockResolvedValue(undefined);
    const mutation = engine.withOwnedChannelMutation(channel, 'owner-1', action);
    database.raw
      .prepare('UPDATE active_temp_channels SET owner_id = ? WHERE channel_id = ?')
      .run('owner-2', channel.id);
    release();
    await blocker;

    await expect(mutation).rejects.toThrow('ownership changed concurrently');
    expect(action).not.toHaveBeenCalled();
  });

  it('requires an owner-absence grace period before a claim can transfer ownership', async () => {
    vi.useFakeTimers();
    database = new BotDatabase(':memory:');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-claim', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    const required = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect |
      PermissionFlagsBits.ManageChannels | PermissionFlagsBits.MoveMembers;
    const ownerOverwrite = {
      id: 'owner-1',
      type: 1,
      allow: { bitfield: PermissionFlagsBits.ViewChannel },
      deny: { bitfield: 0n },
      delete: vi.fn().mockResolvedValue(undefined)
    };
    const botOverwrite = {
      id: 'bot-1',
      type: 1,
      allow: {
        bitfield: required,
        has: (permission: bigint) => (required & permission) !== 0n
      },
      deny: { bitfield: 0n }
    };
    const edit = vi.fn().mockResolvedValue(undefined);
    const claimant = { user: { bot: false } };
    const guild = {
      id: 'guild-1',
      voiceStates: {
        cache: new Map([['claimant', {
          id: 'claimant',
          channelId: 'temp-claim',
          member: claimant
        }]])
      },
      members: { cache: new Map([['claimant', claimant]]) }
    } as unknown as Guild;
    const channel = {
      id: 'temp-claim',
      guild,
      client: { user: { id: 'bot-1' } },
      permissionOverwrites: {
        cache: new Map([
          ['owner-1', ownerOverwrite],
          ['bot-1', botOverwrite]
        ]),
        edit,
        set: vi.fn().mockResolvedValue(undefined)
      }
    } as unknown as VoiceChannel;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    expect(await engine.claimTempChannelOwnership(channel, 'claimant')).toBe(false);
    vi.advanceTimersByTime(OWNER_CLAIM_GRACE_MS);
    expect(await engine.claimTempChannelOwnership(channel, 'claimant')).toBe(true);
    expect(
      database.raw
        .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
        .get(channel.id)
    ).toEqual({ owner_id: 'claimant' });
  });

  it('backs off bot overwrite repair when channel permissions preflight fails', async () => {
    const edit = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'permission-backoff-test',
      guild: {
        id: 'guild-1',
        members: { me: { id: 'bot-1' } }
      },
      client: { user: { id: 'bot-1' } },
      permissionsFor: () => ({ has: () => false }),
      permissionOverwrites: { cache: new Map(), edit }
    } as unknown as VoiceChannel;

    await expect(ensureBotChannelPermissions(channel)).rejects.toThrow('ManageChannels');
    await expect(ensureBotChannelPermissions(channel)).rejects.toThrow('backed off');
    expect(edit).not.toHaveBeenCalled();
  });
});
