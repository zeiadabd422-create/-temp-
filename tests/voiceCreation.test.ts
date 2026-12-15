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
  cachedAccessRole?: boolean;
  roleFetchError?: unknown;
  privacy?: 'public' | 'locked' | 'hidden';
  categoryChannelCount?: number;
  moveError?: unknown;
  enablePanel?: boolean;
  enableLog?: boolean;
  panelSend?: () => Promise<unknown>;
  activityLogSend?: () => Promise<unknown>;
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
    .prepare(
      'UPDATE guild_settings SET voice_chat_interface_enabled = ?, log_channel_id = ? WHERE guild_id = ?'
    )
    .run(Number(options.enablePanel ?? false), options.enableLog ? 'log-1' : null, 'guild-1');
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
    if (options.moveError) {
      throw options.moveError;
    }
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
  if (options.cachedAccessRole) {
    roleCache.set(fetchedRole.id, fetchedRole);
  }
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
    permissionOverwrites: { cache: categoryOverwrites },
    children: {
      cache: new Map(
        Array.from({ length: options.categoryChannelCount ?? 0 }, (_, index) => [
          `category-child-${index}`,
          {}
        ])
      )
    }
  };
  const panelSend = vi.fn(options.panelSend ?? (async () => ({ id: 'panel-1' })));
  const activityLogSend = vi.fn(options.activityLogSend ?? (async () => ({})));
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
    send: panelSend,
    delete: vi.fn().mockResolvedValue(undefined),
    setName: vi.fn().mockResolvedValue(undefined)
  } as unknown as VoiceChannel;
  const guild = {
    id: 'guild-1',
    available: true,
    maximumBitrate: 96_000,
    voiceStates: { cache: new Map() },
    members: { cache: new Map([['owner-1', member]]) },
    roles: {
      everyone: { id: 'guild-1' },
      cache: roleCache,
      fetch: fetchRole
    },
    channels: {
      cache: new Map([
        [creatorChannelId, creatorChannel],
        ['category-1', category],
        ['log-1', { type: ChannelType.GuildText, send: activityLogSend }]
      ]),
      create: createChannel
    }
  } as unknown as Guild;
  Object.assign(creatorChannel, { guild });
  Object.assign(temporaryChannel, { guild });

  const engine = new VoiceEngine(database, new Logger('error', () => undefined));
  const triggerCreation = (): Promise<void> =>
    triggerCreationFor(member.id);
  const triggerCreationFor = (memberId: string): Promise<void> => {
    const joiningMember = memberId === member.id
      ? member
      : ({
          id: memberId,
          displayName: memberId,
          user: { username: memberId, tag: `${memberId}#0001`, bot: false },
          voice: { channelId: creatorChannelId, setChannel: vi.fn().mockResolvedValue(undefined) }
        } as unknown as GuildMember);
    return engine.handleVoiceStateUpdate(
      { guild, channelId: null, channel: null } as unknown as VoiceState,
      {
        guild,
        channelId: creatorChannelId,
        channel: creatorChannel,
        member: joiningMember,
        id: joiningMember.id
      } as unknown as VoiceState
    );
  };
  const triggerNormalJoin = (): Promise<void> =>
    engine.handleVoiceStateUpdate(
      { guild, channelId: null, channel: null } as unknown as VoiceState,
      {
        guild,
        channelId: 'normal-voice',
        channel: {
          id: 'normal-voice',
          type: ChannelType.GuildVoice,
          guild
        },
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
    panelSend,
    activityLogSend,
    triggerCreation,
    triggerCreationFor,
    triggerNormalJoin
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

    expect(fixture.fetchRole).toHaveBeenCalledWith('deleted-role');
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

  it('does not apply the creator cooldown when a member joins a normal voice channel', async () => {
    const fixture = createFixture();

    await fixture.triggerNormalJoin();
    await fixture.triggerCreation();

    expect(fixture.createChannel).toHaveBeenCalledOnce();
  });

  it('serializes competing joins against the guild capacity before creating', async () => {
    const fixture = createFixture();
    const insertActive = database?.raw.prepare(
      `INSERT INTO active_temp_channels
        (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
       VALUES (?, 'guild-1', 'creator-1', 'owner-1', ?)`
    );
    for (let index = 0; index < 49; index += 1) {
      insertActive?.run(`active-${index}`, new Date().toISOString());
    }

    await Promise.all([
      fixture.triggerCreation(),
      fixture.triggerCreationFor('owner-2')
    ]);

    expect(fixture.createChannel).toHaveBeenCalledOnce();
    expect(
      database?.raw
        .prepare('SELECT COUNT(*) AS count FROM active_temp_channels WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ count: 50 });
  });

  it('skips creation when the configured parent category is full', async () => {
    const fixture = createFixture({ categoryChannelCount: 50 });

    await fixture.triggerCreation();

    expect(fixture.createChannel).not.toHaveBeenCalled();
  });

  it('uses a cached access role without fetching it', async () => {
    const fixture = createFixture({ accessRoleId: 'role-1', cachedAccessRole: true });

    await fixture.triggerCreation();

    expect(fixture.fetchRole).not.toHaveBeenCalled();
    expect(fixture.createChannel).toHaveBeenCalledOnce();
  });

  it('does not wait for secondary panel and activity-log sends to finish', async () => {
    let finishPanel!: (value: unknown) => void;
    let finishLog!: (value: unknown) => void;
    const panelGate = new Promise<unknown>((resolve) => {
      finishPanel = resolve;
    });
    const logGate = new Promise<unknown>((resolve) => {
      finishLog = resolve;
    });
    const fixture = createFixture({
      enablePanel: true,
      enableLog: true,
      panelSend: () => panelGate,
      activityLogSend: () => logGate
    });

    await fixture.triggerCreation();
    await vi.waitFor(() => {
      expect(fixture.panelSend).toHaveBeenCalledOnce();
      expect(fixture.activityLogSend).toHaveBeenCalledOnce();
    });

    finishPanel({ id: 'panel-1' });
    finishLog({});
    await fixture.engine.waitForIdle();
  });

  it('attempts channel deletion even when creation rollback cannot delete the DB row', async () => {
    const fixture = createFixture({ moveError: new Error('voice move failed') });
    database?.raw.exec(
      `CREATE TRIGGER reject_active_record_delete
       BEFORE DELETE ON active_temp_channels
       BEGIN SELECT RAISE(FAIL, 'database cleanup failed'); END;`
    );

    await expect(fixture.triggerCreation()).rejects.toThrow('voice move failed');

    expect(fixture.temporaryChannel.delete).toHaveBeenCalledOnce();
    expect(
      database?.raw
        .prepare('SELECT channel_id FROM active_temp_channels WHERE channel_id = ?')
        .get('temp-1')
    ).toEqual({ channel_id: 'temp-1' });
  });

  it('serves a member already present in a configured creator channel', async () => {
    const fixture = createFixture();
    fixture.guild.voiceStates.cache.set(fixture.member.id, {
      id: fixture.member.id,
      channelId: 'creator-1',
      member: fixture.member
    });

    await fixture.engine.serveExistingCreatorOccupants([fixture.guild]);

    expect(fixture.createChannel).toHaveBeenCalledOnce();
    expect(fixture.setVoiceChannel).toHaveBeenCalledOnce();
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
