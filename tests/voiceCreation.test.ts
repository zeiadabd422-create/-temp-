import {
  ChannelType,
  OverwriteType,
  PermissionFlagsBits,
  type Guild,
  type GuildChannelCreateOptions,
  type GuildMember,
  type VoiceChannel,
  type VoiceState
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
import { VoiceEngine } from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  vi.useRealTimers();
  database?.close();
  database = undefined;
});

function createFixture(options: {
  accessRoleId?: string;
  roleFetchError?: unknown;
  privacy?: 'public' | 'locked' | 'hidden';
  categoryOverwrites?: Array<{ id: string; type: OverwriteType; allow: bigint; deny: bigint }>;
} = {}) {
  database = new BotDatabase(':memory:');
  database.createCreatorChannel({
    channel_id: 'creator-1',
    guild_id: 'guild-1',
    category_id: null,
    default_name: '{user} room',
    default_limit: 0
  });
  database.updateGuildConfiguration('guild-1', {
    access_role_id: options.accessRoleId ?? null
  });
  database.raw
    .prepare('UPDATE guild_settings SET voice_chat_interface_enabled = 0 WHERE guild_id = ?')
    .run('guild-1');
  if (options.privacy) {
    database.raw
      .prepare(
        `INSERT INTO user_creator_presets
          (user_id, guild_id, creator_channel_id, channel_name, user_limit,
           is_locked, is_hidden, updated_at_utc)
         VALUES ('owner-1', 'guild-1', 'creator-1', NULL, NULL, ?, ?, ?)`
      )
      .run(
        Number(options.privacy === 'locked'),
        Number(options.privacy === 'hidden'),
        new Date().toISOString()
      );
  }

  const creatorChannelId = 'creator-1';
  const currentVoice = { channelId: creatorChannelId };
  const setVoiceChannel = vi.fn(async (channel: VoiceChannel | null) => {
    currentVoice.channelId = channel?.id ?? '';
  });
  const member = {
    id: 'owner-1',
    displayName: 'Owner',
    user: { username: 'owner', tag: 'owner#0001', bot: false },
    voice: {
      get channelId() {
        return currentVoice.channelId || null;
      },
      setChannel: setVoiceChannel
    }
  } as unknown as GuildMember;

  const fetchedRole = { id: options.accessRoleId ?? 'role-1', managed: false };
  const fetchRole = vi.fn(async () => {
    if (options.roleFetchError) {
      throw options.roleFetchError;
    }
    return fetchedRole;
  });
  const roleCache = new Map<string, { id: string; managed: boolean }>();
  const createChannel = vi.fn(async (_createOptions: GuildChannelCreateOptions) => temporaryChannel);
  const categoryOverwrites = new Map(
    (options.categoryOverwrites ?? []).map((entry) => [
      entry.id,
      {
        ...entry,
        allow: {
          bitfield: entry.allow,
          has: (permission: bigint) => (entry.allow & permission) !== 0n
        },
        deny: {
          bitfield: entry.deny,
          has: (permission: bigint) => (entry.deny & permission) !== 0n
        }
      }
    ])
  );
  const category = {
    id: 'category-1',
    type: ChannelType.GuildCategory,
    permissionOverwrites: { cache: categoryOverwrites }
  };
  const creatorChannel = {
    id: creatorChannelId,
    type: ChannelType.GuildVoice,
    guild: undefined as unknown as Guild,
    client: { user: { id: 'bot-1' } },
    parent: category
  } as unknown as VoiceChannel;
  const temporaryChannel = {
    id: 'temp-1',
    type: ChannelType.GuildVoice,
    guild: undefined as unknown as Guild,
    client: { user: { id: 'bot-1' } },
    members: { size: 1 },
    delete: vi.fn().mockResolvedValue(undefined),
    setName: vi.fn().mockResolvedValue(undefined)
  } as unknown as VoiceChannel;
  const guild = {
    id: 'guild-1',
    maximumBitrate: 96_000,
    roles: {
      everyone: { id: 'guild-1' },
      cache: roleCache,
      fetch: fetchRole
    },
    channels: {
      cache: new Map([[creatorChannelId, creatorChannel], ['category-1', category]]),
      create: createChannel
    }
  } as unknown as Guild;
  Object.assign(creatorChannel, { guild });
  Object.assign(temporaryChannel, { guild });

  const engine = new VoiceEngine(database, new Logger('error', () => undefined));
  const triggerCreation = (): Promise<void> =>
    engine.handleVoiceStateUpdate(
      { guild, channelId: null, channel: null } as unknown as VoiceState,
      {
        guild,
        channelId: creatorChannelId,
        channel: creatorChannel,
        member,
        id: member.id
      } as unknown as VoiceState
    );

  return {
    engine,
    guild,
    member,
    temporaryChannel,
    createChannel,
    fetchRole,
    setVoiceChannel,
    triggerCreation
  };
}

describe('temporary channel creation safeguards', () => {
  it.each([
    ['public', PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect, 0n],
    ['locked', PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect],
    ['hidden', 0n, PermissionFlagsBits.ViewChannel | PermissionFlagsBits.Connect]
  ] as const)(
    'creates %s channel with atomic role overwrites and no owner ManageChannels',
    async (privacy, accessAllow, accessDeny) => {
      const fixture = createFixture({ accessRoleId: 'role-1', privacy });
      await fixture.triggerCreation();

      expect(fixture.fetchRole.mock.invocationCallOrder[0]).toBeLessThan(
        fixture.createChannel.mock.invocationCallOrder[0] ?? Number.POSITIVE_INFINITY
      );
      const createOptions = fixture.createChannel.mock.calls[0]?.[0];
      expect(createOptions).toBeDefined();
      const overwrites = createOptions?.permissionOverwrites;
      expect(Array.isArray(overwrites)).toBe(true);
      const entries = overwrites as Array<{
        id: string;
        type: OverwriteType;
        allow?: bigint;
        deny?: bigint;
      }>;
      const ownerOverwrite = entries.find(({ id }) => id === fixture.member.id);
      const accessOverwrite = entries.find(({ id }) => id === 'role-1');

      expect(entries).toHaveLength(4);
      expect(ownerOverwrite?.type).toBe(OverwriteType.Member);
      expect((ownerOverwrite?.allow ?? 0n) & PermissionFlagsBits.ManageChannels).toBe(0n);
      expect(accessOverwrite).toMatchObject({
        type: OverwriteType.Role,
        allow: accessAllow,
        deny: accessDeny
      });
      expect(fixture.setVoiceChannel).toHaveBeenCalledOnce();
      expect(
        database?.raw
          .prepare('SELECT owner_id FROM active_temp_channels WHERE channel_id = ?')
          .get('temp-1')
      ).toEqual({ owner_id: 'owner-1' });
    }
  );

  it('clears a deleted access role and continues creating without its overwrite', async () => {
    const fixture = createFixture({
      accessRoleId: 'deleted-role',
      roleFetchError: Object.assign(new Error('Unknown Role'), { code: 10011 })
    });

    await fixture.triggerCreation();

    expect(fixture.fetchRole).toHaveBeenCalledWith('deleted-role', { force: true });
    expect(fixture.createChannel).toHaveBeenCalledOnce();
    expect(
      database?.raw
        .prepare('SELECT access_role_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ access_role_id: null });
    expect(fixture.createChannel.mock.calls[0]?.[0].permissionOverwrites).toHaveLength(3);
  });

  it('retries creation without a role rejected by the create request', async () => {
    const fixture = createFixture({ accessRoleId: 'deleted-role' });
    fixture.createChannel.mockRejectedValueOnce(
      Object.assign(new Error('Unknown Role'), { code: 10011 })
    );

    await fixture.triggerCreation();

    expect(fixture.createChannel).toHaveBeenCalledTimes(2);
    expect(fixture.createChannel.mock.calls[1]?.[0].permissionOverwrites).toHaveLength(3);
    expect(
      database?.raw
        .prepare('SELECT access_role_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ access_role_id: null });
  });

  it('clones full parent category overwrites before applying owner and bot layers', async () => {
    const fixture = createFixture({
      categoryOverwrites: [
        {
          id: 'guild-1',
          type: OverwriteType.Role,
          allow: PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages,
          deny: PermissionFlagsBits.Connect
        },
        {
          id: 'category-role',
          type: OverwriteType.Role,
          allow: PermissionFlagsBits.Connect,
          deny: PermissionFlagsBits.ManageChannels
        }
      ]
    });

    await fixture.triggerCreation();

    const overwrites = fixture.createChannel.mock.calls[0]?.[0]
      .permissionOverwrites as Array<{
        id: string;
        type: OverwriteType;
        allow: bigint;
        deny: bigint;
      }>;
    const categoryRole = overwrites.find(({ id }) => id === 'category-role');
    const everyone = overwrites.find(({ id }) => id === 'guild-1');
    expect(categoryRole).toMatchObject({
      type: OverwriteType.Role,
      allow: PermissionFlagsBits.Connect,
      deny: PermissionFlagsBits.ManageChannels
    });
    expect((everyone?.allow ?? 0n) & PermissionFlagsBits.SendMessages).toBe(
      PermissionFlagsBits.SendMessages
    );
    expect((everyone?.deny ?? 0n) & PermissionFlagsBits.Connect).toBe(
      PermissionFlagsBits.Connect
    );
  });

  it('keeps everyone hidden from locked channels when an access role is configured', async () => {
    const fixture = createFixture({ accessRoleId: 'role-1', privacy: 'locked' });

    await fixture.triggerCreation();

    const overwrites = fixture.createChannel.mock.calls[0]?.[0]
      .permissionOverwrites as Array<{ id: string; allow: bigint; deny: bigint }>;
    const everyone = overwrites.find(({ id }) => id === 'guild-1');
    const accessRole = overwrites.find(({ id }) => id === 'role-1');
    expect((everyone?.deny ?? 0n) & PermissionFlagsBits.ViewChannel).toBe(
      PermissionFlagsBits.ViewChannel
    );
    expect((accessRole?.allow ?? 0n) & PermissionFlagsBits.ViewChannel).toBe(
      PermissionFlagsBits.ViewChannel
    );
    expect((accessRole?.deny ?? 0n) & PermissionFlagsBits.Connect).toBe(
      PermissionFlagsBits.Connect
    );
  });

  it('applies a per-user creation cooldown', async () => {
    const fixture = createFixture();
    await fixture.triggerCreation();
    await fixture.triggerCreation();
    expect(fixture.createChannel).toHaveBeenCalledOnce();
  });

  it('enforces the per-guild active-channel cap', async () => {
    const capped = createFixture();
    const insertActive = database?.raw.prepare(
      `INSERT INTO active_temp_channels
        (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
       VALUES (?, 'guild-1', 'creator-1', 'owner-1', ?)`
    );
    for (let index = 0; index < 50; index += 1) {
      insertActive?.run(`active-${index}`, new Date().toISOString());
    }
    await capped.triggerCreation();
    expect(capped.createChannel).not.toHaveBeenCalled();
  });

  it('limits renames to two per channel in the rolling ten-minute window', async () => {
    const fixture = createFixture();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    expect(await fixture.engine.renameTemporaryChannel(fixture.temporaryChannel, 'One')).toBe(true);
    expect(await fixture.engine.renameTemporaryChannel(fixture.temporaryChannel, 'Two')).toBe(true);
    expect(await fixture.engine.renameTemporaryChannel(fixture.temporaryChannel, 'Three')).toBe(false);
    vi.advanceTimersByTime(10 * 60 * 1_000);
    expect(await fixture.engine.renameTemporaryChannel(fixture.temporaryChannel, 'Four')).toBe(true);
    expect(fixture.temporaryChannel.setName).toHaveBeenCalledTimes(3);
  });
});
