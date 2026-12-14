import {
  ChannelType,
  DiscordAPIError,
  OverwriteType,
  PermissionFlagsBits,
  type CategoryChannel,
  type Guild,
  type GuildChannelCreateOptions,
  type GuildMember,
  type OverwriteResolvable,
  type UserResolvable,
  type VoiceChannel,
  type VoiceState
} from 'discord.js';
import type BetterSqlite3 from 'better-sqlite3';
import { BotDatabase } from '../database/db';
import { Logger, logger as defaultLogger } from '../core/logger';
import { createInterfacePanel } from '../discord/components/interfacePanel';
import { logGuildActivity } from './activityLogger';

export interface GuildSettingsRecord {
  guild_id: string;
  default_locale: string;
  panel_color: string | null;
  panel_title: string | null;
  panel_description: string | null;
  panel_image_url: string | null;
  panel_thumbnail_url: string | null;
  sync_category_perms: number;
  access_role_id: string | null;
  recover_owner_settings: number;
  allow_rename: number;
  voice_chat_interface_enabled: number;
  log_channel_id: string | null;
  updated_at_utc: string;
}

export interface CreatorChannelRecord {
  channel_id: string;
  guild_id: string;
  category_id: string | null;
  default_name: string;
  default_limit: number;
  default_bitrate: number | null;
  interface_channel_id: string | null;
  interface_message_id: string | null;
  created_at_utc: string;
}

export interface UserCreatorPresetRecord {
  user_id: string;
  guild_id: string;
  creator_channel_id: string;
  channel_name: string | null;
  user_limit: number | null;
  is_locked: number;
  is_hidden: number;
  updated_at_utc: string;
}

export interface ActiveTempChannelRecord {
  channel_id: string;
  guild_id: string;
  creator_channel_id: string;
  owner_id: string;
  text_channel_id: string | null;
  control_message_id: string | null;
  created_at_utc: string;
}

export interface ChannelNameValues {
  user: string;
  username: string;
  tag: string;
  count: number;
}

export type ChannelPrivacy = 'public' | 'locked' | 'hidden';

export const MAX_ACTIVE_TEMP_CHANNELS_PER_GUILD = 50;

const userCreationCooldownMs = 4_000;
const renameWindowMs = 10 * 60 * 1_000;
const maxRenamesPerWindow = 2;

class ChannelMutationQueue {
  private readonly tails = new Map<string, Promise<void>>();

  run<T>(channelId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(channelId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => current);
    this.tails.set(channelId, tail);

    return previous.then(action).finally(() => {
      release();
      if (this.tails.get(channelId) === tail) {
        this.tails.delete(channelId);
      }
    });
  }
}

const channelMutationQueue = new ChannelMutationQueue();
const guildCreationQueue = new ChannelMutationQueue();

export function withChannelMutation<T>(
  channelId: string,
  action: () => Promise<T>
): Promise<T> {
  return channelMutationQueue.run(channelId, action);
}

type ChannelPermissionName = 'ViewChannel' | 'Connect' | 'SendMessages' |
  'ReadMessageHistory' | 'ManageChannels' | 'MoveMembers' | 'EmbedLinks';

function overwrite(
  id: string,
  type: OverwriteType,
  allow: ChannelPermissionName[],
  deny: ChannelPermissionName[] = []
): OverwriteResolvable {
  const allowBits = allow.reduce((permissions, name) => permissions | PermissionFlagsBits[name], 0n);
  const denyBits = deny.reduce((permissions, name) => permissions | PermissionFlagsBits[name], 0n);
  return { id, type, allow: allowBits, deny: denyBits };
}

function inheritedCategoryPermission(
  category: CategoryChannel | null,
  everyoneId: string,
  permission: 'ViewChannel' | 'Connect',
  shouldSync: boolean
): boolean | null {
  if (!shouldSync) {
    return null;
  }

  const everyoneOverwrite = category?.permissionOverwrites.cache.get(everyoneId);
  if (!everyoneOverwrite) {
    return null;
  }
  const flag = PermissionFlagsBits[permission];
  if (everyoneOverwrite.deny.has(flag)) {
    return false;
  }
  if (everyoneOverwrite.allow.has(flag)) {
    return true;
  }
  return null;
}

function buildInitialPermissionOverwrites(
  guild: Guild,
  ownerId: string,
  botId: string,
  parent: CategoryChannel | null,
  settings: GuildSettingsRecord,
  privacy: ChannelPrivacy
): OverwriteResolvable[] {
  const everyoneId = guild.roles.everyone.id;
  const hasAccessRole = settings.access_role_id !== null;
  const everyoneAllow: ChannelPermissionName[] = [];
  const everyoneDeny: ChannelPermissionName[] = [];
  const setEveryone = (
    permission: 'ViewChannel' | 'Connect',
    value: boolean | null
  ): void => {
    if (value === true) {
      everyoneAllow.push(permission);
    } else if (value === false) {
      everyoneDeny.push(permission);
    }
  };

  if (privacy === 'public' && !hasAccessRole) {
    setEveryone(
      'ViewChannel',
      inheritedCategoryPermission(parent, everyoneId, 'ViewChannel', settings.sync_category_perms === 1)
    );
    setEveryone(
      'Connect',
      inheritedCategoryPermission(parent, everyoneId, 'Connect', settings.sync_category_perms === 1)
    );
  } else if (privacy === 'locked' && !hasAccessRole) {
    setEveryone(
      'ViewChannel',
      inheritedCategoryPermission(parent, everyoneId, 'ViewChannel', settings.sync_category_perms === 1)
    );
    setEveryone('Connect', false);
  } else {
    setEveryone('ViewChannel', false);
    setEveryone('Connect', false);
  }

  const overwrites: OverwriteResolvable[] = [
    overwrite(everyoneId, OverwriteType.Role, everyoneAllow, everyoneDeny),
    overwrite(
      ownerId,
      OverwriteType.Member,
      ['ViewChannel', 'Connect', 'SendMessages', 'ReadMessageHistory']
    ),
    overwrite(
      botId,
      OverwriteType.Member,
      ['ViewChannel', 'Connect', 'ManageChannels', 'MoveMembers', 'SendMessages',
        'ReadMessageHistory', 'EmbedLinks']
    )
  ];

  if (settings.access_role_id) {
    const roleAllow: ChannelPermissionName[] = [];
    const roleDeny: ChannelPermissionName[] = [];
    if (privacy === 'public' || privacy === 'locked') {
      roleAllow.push('ViewChannel');
    }
    if (privacy === 'public') {
      roleAllow.push('Connect');
    } else if (privacy !== 'locked') {
      roleDeny.push('ViewChannel', 'Connect');
    }
    if (privacy === 'locked') {
      roleDeny.push('Connect');
    }
    overwrites.push(
      overwrite(settings.access_role_id, OverwriteType.Role, roleAllow, roleDeny)
    );
  }

  return overwrites;
}

function inheritedPermission(
  channel: VoiceChannel,
  permission: 'ViewChannel' | 'Connect',
  shouldSync: boolean
): boolean | null {
  if (!shouldSync) {
    return null;
  }

  const everyoneOverwrite = channel.parent?.permissionOverwrites.cache.get(
    channel.guild.roles.everyone.id
  );
  if (!everyoneOverwrite) {
    return null;
  }

  const flag = PermissionFlagsBits[permission];
  if (everyoneOverwrite.deny.has(flag)) {
    return false;
  }
  if (everyoneOverwrite.allow.has(flag)) {
    return true;
  }
  return null;
}

export function formatChannelName(template: string, values: ChannelNameValues): string {
  return template.replace(/\{(user|username|tag|count)\}/g, (_placeholder, key: string) =>
    String(values[key as keyof ChannelNameValues])
  );
}

export function shouldDeleteEmptyChannel(isTracked: boolean, memberCount: number): boolean {
  return isTracked && memberCount === 0;
}

export class ChannelDeletionLocks {
  private readonly lockedChannels = new Set<string>();

  async run(channelId: string, action: () => Promise<boolean>): Promise<boolean> {
    if (this.lockedChannels.has(channelId)) {
      return false;
    }

    this.lockedChannels.add(channelId);
    try {
      return await action();
    } finally {
      this.lockedChannels.delete(channelId);
    }
  }
}

export function loadUserCreatorPreset(
  database: BetterSqlite3.Database,
  userId: string,
  guildId: string,
  creatorChannelId: string
): UserCreatorPresetRecord | undefined {
  return database
    .prepare(
      `SELECT user_id, guild_id, creator_channel_id, channel_name, user_limit,
              is_locked, is_hidden, updated_at_utc
       FROM user_creator_presets
       WHERE user_id = ? AND guild_id = ? AND creator_channel_id = ?`
    )
    .get(userId, guildId, creatorChannelId) as UserCreatorPresetRecord | undefined;
}

export function loadGuildSettings(
  database: BetterSqlite3.Database,
  guildId: string
): GuildSettingsRecord | undefined {
  return database
    .prepare('SELECT * FROM guild_settings WHERE guild_id = ?')
    .get(guildId) as GuildSettingsRecord | undefined;
}

export async function removeMemberTrust(
  channel: VoiceChannel,
  member: GuildMember
): Promise<void> {
  const overwrite = channel.permissionOverwrites.cache.get(member.id);
  if (!overwrite) {
    return;
  }
  await channel.permissionOverwrites.edit(member, {
    ViewChannel: overwrite.deny.has(PermissionFlagsBits.ViewChannel) ? false : null,
    Connect: overwrite.deny.has(PermissionFlagsBits.Connect) ? false : null
  });
}

export async function removeMemberBlock(
  channel: VoiceChannel,
  member: GuildMember
): Promise<void> {
  const overwrite = channel.permissionOverwrites.cache.get(member.id);
  if (!overwrite) {
    return;
  }
  await channel.permissionOverwrites.edit(member, {
    ViewChannel: overwrite.allow.has(PermissionFlagsBits.ViewChannel) ? true : null,
    Connect: overwrite.allow.has(PermissionFlagsBits.Connect) ? true : null
  });
}

export function loadActiveTempChannel(
  database: BetterSqlite3.Database,
  channelId: string,
  guildId?: string
): ActiveTempChannelRecord | undefined {
  if (guildId) {
    return database
      .prepare('SELECT * FROM active_temp_channels WHERE channel_id = ? AND guild_id = ?')
      .get(channelId, guildId) as ActiveTempChannelRecord | undefined;
  }

  return database
    .prepare('SELECT * FROM active_temp_channels WHERE channel_id = ?')
    .get(channelId) as ActiveTempChannelRecord | undefined;
}

export function saveUserCreatorPreset(
  database: BetterSqlite3.Database,
  userId: string,
  guildId: string,
  creatorChannelId: string,
  changes: Partial<
    Pick<UserCreatorPresetRecord, 'channel_name' | 'user_limit' | 'is_locked' | 'is_hidden'>
  >
): void {
  const existing = loadUserCreatorPreset(database, userId, guildId, creatorChannelId);
  const updatedAt = new Date().toISOString();
  const next = {
    channel_name: changes.channel_name ?? existing?.channel_name ?? null,
    user_limit: changes.user_limit ?? existing?.user_limit ?? null,
    is_locked: changes.is_locked ?? existing?.is_locked ?? 0,
    is_hidden: changes.is_hidden ?? existing?.is_hidden ?? 0
  };

  database
    .prepare(
      `INSERT INTO user_creator_presets
        (user_id, guild_id, creator_channel_id, channel_name, user_limit, is_locked, is_hidden, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, guild_id, creator_channel_id) DO UPDATE SET
         channel_name = excluded.channel_name,
         user_limit = excluded.user_limit,
         is_locked = excluded.is_locked,
         is_hidden = excluded.is_hidden,
         updated_at_utc = excluded.updated_at_utc`
    )
    .run(
      userId,
      guildId,
      creatorChannelId,
      next.channel_name,
      next.user_limit,
      next.is_locked,
      next.is_hidden,
      updatedAt
    );
}

export async function applyChannelPrivacy(
  channel: VoiceChannel,
  settings: GuildSettingsRecord,
  privacy: ChannelPrivacy,
  onApplied?: () => void
): Promise<void> {
  await withChannelMutation(channel.id, async () => {
    const everyoneId = channel.guild.roles.everyone.id;
    const accessRoleId = settings.access_role_id;
    const categoryViewPermission = inheritedPermission(
      channel,
      'ViewChannel',
      settings.sync_category_perms === 1
    );
    const categoryConnectPermission = inheritedPermission(
      channel,
      'Connect',
      settings.sync_category_perms === 1
    );

    if (privacy === 'public') {
      if (accessRoleId) {
        await channel.permissionOverwrites.edit(everyoneId, {
          ViewChannel: false,
          Connect: false
        });
        await channel.permissionOverwrites.edit(accessRoleId, {
          ViewChannel: true,
          Connect: true
        });
      } else {
        await channel.permissionOverwrites.edit(everyoneId, {
          ViewChannel: categoryViewPermission,
          Connect: categoryConnectPermission
        });
      }
      onApplied?.();
      return;
    }

    if (privacy === 'locked') {
      await channel.permissionOverwrites.edit(everyoneId, {
        ViewChannel: accessRoleId ? false : categoryViewPermission,
        Connect: false
      });
      if (accessRoleId) {
        await channel.permissionOverwrites.edit(accessRoleId, {
          Connect: false
        });
      }
      onApplied?.();
      return;
    }

    await channel.permissionOverwrites.edit(everyoneId, {
      ViewChannel: false,
      Connect: false
    });
    if (accessRoleId) {
      await channel.permissionOverwrites.edit(accessRoleId, {
        ViewChannel: false,
        Connect: false
      });
    }
    onApplied?.();
  });
}

export class VoiceEngine {
  private readonly creatingMembers = new Set<string>();
  private readonly creationCooldowns = new Map<string, number>();
  private readonly renameHistory = new Map<string, number[]>();

  constructor(
    private readonly database: BotDatabase,
    private readonly log: Logger = defaultLogger
  ) {}

  withChannelMutation<T>(channelId: string, action: () => Promise<T>): Promise<T> {
    return withChannelMutation(channelId, action);
  }

  async renameTemporaryChannel(
    channel: VoiceChannel,
    name: string,
    onRenamed?: () => void
  ): Promise<boolean> {
    return this.withChannelMutation(channel.id, async () => {
      const now = Date.now();
      const recentRenames = (this.renameHistory.get(channel.id) ?? [])
        .filter((timestamp) => now - timestamp < renameWindowMs);
      if (recentRenames.length >= maxRenamesPerWindow) {
        this.renameHistory.set(channel.id, recentRenames);
        return false;
      }

      recentRenames.push(now);
      this.renameHistory.set(channel.id, recentRenames);
      await channel.setName(name);
      onRenamed?.();
      return true;
    });
  }

  forgetDeletedChannel(channelId: string): void {
    this.renameHistory.delete(channelId);
  }

  async handleVoiceStateUpdate(oldState: VoiceState, newState: VoiceState): Promise<void> {
    if (
      oldState.channelId &&
      oldState.channelId !== newState.channelId &&
      oldState.channel?.type === ChannelType.GuildVoice
    ) {
      await this.deleteIfEmpty(oldState.channel.id, oldState.guild, oldState.channel);
    }

    if (
      newState.channelId &&
      newState.channelId !== oldState.channelId &&
      newState.channel?.type === ChannelType.GuildVoice &&
      newState.member &&
      !newState.member.user.bot
    ) {
      await this.createTemporaryChannel(newState.member, newState.channel);
    }
  }

  async reconcileOnReady(guilds: Iterable<Guild>): Promise<void> {
    const records = this.database.raw
      .prepare('SELECT * FROM active_temp_channels')
      .all() as ActiveTempChannelRecord[];
    const guildById = new Map([...guilds].map((guild) => [guild.id, guild]));

    for (const record of records) {
      try {
        const guild = guildById.get(record.guild_id);
        if (!guild || !guild.available) {
          continue;
        }

        let channel = guild.channels.cache.get(record.channel_id);
        if (!channel) {
          try {
            channel = await guild.channels.fetch(record.channel_id) ?? undefined;
          } catch (error) {
            if (hasDiscordErrorCode(error, 10003)) {
              this.removeActiveRecord(record.channel_id);
            } else {
              this.log.warn('Could not fetch a tracked temporary voice channel during reconciliation.', {
                channelId: record.channel_id,
                guildId: record.guild_id,
                error
              });
            }
            continue;
          }
        }
        if (!channel) {
          continue;
        }

        if (channel.type !== ChannelType.GuildVoice) {
          this.log.warn('Tracked temporary channel is not a voice channel.', {
            channelId: record.channel_id,
            guildId: record.guild_id
          });
          continue;
        }

        if (shouldDeleteEmptyChannel(true, channel.members.size)) {
          await this.deleteTempChannel(channel, true);
        }
      } catch (error) {
        this.log.error('Failed to reconcile a temporary voice channel.', {
          channelId: record.channel_id,
          guildId: record.guild_id,
          error
        });
      }
    }
  }

  async deleteTempChannel(
    channel: VoiceChannel,
    requireEmpty = false,
    actorId?: string
  ): Promise<boolean> {
    return this.withChannelMutation(channel.id, async () => {
      const activeChannel = loadActiveTempChannel(
        this.database.raw,
        channel.id,
        channel.guild.id
      );
      if (!activeChannel || (requireEmpty && !shouldDeleteEmptyChannel(true, channel.members.size))) {
        return false;
      }

      try {
        await channel.delete('Temporary voice channel cleanup');
      } catch (error) {
        if (hasDiscordErrorCode(error, 10003)) {
          this.removeActiveRecord(channel.id);
          this.forgetDeletedChannel(channel.id);
          return true;
        }
        this.log.error('Failed to delete a temporary voice channel.', {
          channelId: channel.id,
          guildId: channel.guild.id,
          error
        });
        return false;
      }

      this.removeActiveRecord(channel.id);
      this.forgetDeletedChannel(channel.id);
      if (requireEmpty) {
        await logGuildActivity(this.database, channel.guild, 'channelDeletedEmpty', {
          channelId: channel.id,
          ownerId: activeChannel.owner_id
        }, this.log);
      } else if (actorId) {
        await logGuildActivity(this.database, channel.guild, 'channelDeletedManual', {
          channelId: channel.id,
          actorId
        }, this.log);
      }
      return true;
    });
  }

  async sendFreshControlPanel(channel: VoiceChannel, settings: GuildSettingsRecord): Promise<string> {
    return this.withChannelMutation(channel.id, () =>
      this.sendFreshControlPanelUnlocked(channel, settings)
    );
  }

  async toggleControlPanel(
    channel: VoiceChannel,
    settings: GuildSettingsRecord
  ): Promise<boolean> {
    return this.withChannelMutation(channel.id, async () => {
      const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
      if (!active) {
        throw new Error('Temporary channel is no longer tracked.');
      }

      if (active.control_message_id) {
        await this.deleteCurrentControlPanelUnlocked(channel);
        return false;
      }

      await this.sendFreshControlPanelUnlocked(channel, settings);
      return true;
    });
  }

  async deleteCurrentControlPanel(channel: VoiceChannel): Promise<void> {
    await this.withChannelMutation(channel.id, () =>
      this.deleteCurrentControlPanelUnlocked(channel)
    );
  }

  private async sendFreshControlPanelUnlocked(
    channel: VoiceChannel,
    settings: GuildSettingsRecord
  ): Promise<string> {
    const message = await channel.send(
      createInterfacePanel(
        settings.default_locale,
        settings.panel_color,
        settings.panel_title,
        settings.panel_description,
        settings.panel_image_url,
        settings.panel_thumbnail_url
      )
    );
    this.database.raw
      .prepare('UPDATE active_temp_channels SET control_message_id = ? WHERE channel_id = ?')
      .run(message.id, channel.id);
    return message.id;
  }

  private async deleteCurrentControlPanelUnlocked(channel: VoiceChannel): Promise<void> {
    const record = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
    if (!record?.control_message_id) {
      return;
    }

    try {
      const message = await channel.messages.fetch(record.control_message_id);
      await message.delete();
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === 10008)) {
        throw error;
      }
    }
    this.database.raw
      .prepare('UPDATE active_temp_channels SET control_message_id = NULL WHERE channel_id = ?')
      .run(channel.id);
  }

  private async deleteIfEmpty(
    channelId: string,
    guild: Guild,
    channel: VoiceChannel
  ): Promise<void> {
    if (!loadActiveTempChannel(this.database.raw, channelId, guild.id)) {
      return;
    }

    await this.withChannelMutation(channelId, async () => {
      const tracked = loadActiveTempChannel(this.database.raw, channelId, guild.id);
      if (!tracked || !shouldDeleteEmptyChannel(true, channel.members.size)) {
        return false;
      }

      try {
        await channel.delete('Temporary voice channel is empty');
      } catch (error) {
        if (hasDiscordErrorCode(error, 10003)) {
          this.removeActiveRecord(channelId);
          this.forgetDeletedChannel(channelId);
          return true;
        }
        this.log.error('Failed to immediately delete an empty temporary channel.', {
          channelId,
          guildId: guild.id,
          error
        });
        return false;
      }

      this.removeActiveRecord(channelId);
      this.forgetDeletedChannel(channelId);
      await logGuildActivity(this.database, guild, 'channelDeletedEmpty', {
        channelId,
        ownerId: tracked.owner_id
      }, this.log);
      this.log.info('Deleted empty temporary voice channel.', { channelId, guildId: guild.id });
      return true;
    });
  }

  private async createTemporaryChannel(
    member: GuildMember,
    creatorChannel: VoiceChannel
  ): Promise<void> {
    const guildId = creatorChannel.guild.id;
    const creationKey = `${guildId}:${member.id}`;
    const now = Date.now();
    for (const [key, expiresAt] of this.creationCooldowns) {
      if (expiresAt <= now) {
        this.creationCooldowns.delete(key);
      }
    }
    if (
      this.creatingMembers.has(creationKey) ||
      (this.creationCooldowns.get(creationKey) ?? 0) > now
    ) {
      return;
    }
    this.creatingMembers.add(creationKey);
    this.creationCooldowns.set(creationKey, now + userCreationCooldownMs);

    try {
      await guildCreationQueue.run(guildId, async () => {
        await this.createTemporaryChannelForMember(member, creatorChannel);
      });
    } finally {
      this.creatingMembers.delete(creationKey);
    }
  }

  private async createTemporaryChannelForMember(
    member: GuildMember,
    creatorChannel: VoiceChannel
  ): Promise<void> {
    const guild = creatorChannel.guild;
    let channel: VoiceChannel | undefined;
    try {
      const creator = this.database.raw
        .prepare('SELECT * FROM creator_channels WHERE channel_id = ? AND guild_id = ?')
        .get(creatorChannel.id, guild.id) as CreatorChannelRecord | undefined;
      let settings = loadGuildSettings(this.database.raw, guild.id);
      if (!creator || !settings) {
        return;
      }

      const activeCount = this.database.raw
        .prepare('SELECT COUNT(*) AS count FROM active_temp_channels WHERE guild_id = ?')
        .get(guild.id) as { count: number };
      if (activeCount.count >= MAX_ACTIVE_TEMP_CHANNELS_PER_GUILD) {
        this.log.warn('Temporary voice channel creation skipped because the guild cap was reached.', {
          guildId: guild.id,
          activeChannelCount: activeCount.count
        });
        return;
      }

      if (settings.access_role_id) {
        const configuredRoleId = settings.access_role_id;
        let accessRole;
        try {
          accessRole = await guild.roles.fetch(configuredRoleId, { force: true });
        } catch (error) {
          if (!hasDiscordErrorCode(error, 10011)) {
            throw error;
          }
          accessRole = null;
        }
        if (
          !accessRole ||
          accessRole.id === guild.id ||
          accessRole.managed
        ) {
          this.database.updateGuildConfiguration(guild.id, { access_role_id: null });
          settings = { ...settings, access_role_id: null };
          this.log.warn('Cleared an invalid temporary voice access role.', {
            guildId: guild.id,
            roleId: accessRole?.id ?? configuredRoleId
          });
        }
      }

      const preset =
        settings.recover_owner_settings === 1
          ? loadUserCreatorPreset(
              this.database.raw,
              member.id,
              guild.id,
              creatorChannel.id
            )
          : undefined;
      const nextCount = this.database.raw
        .prepare(
          'SELECT COUNT(*) AS count FROM active_temp_channels WHERE creator_channel_id = ?'
        )
        .get(creator.channel_id) as { count: number };
      const formattedName = formatChannelName(creator.default_name, {
        user: member.displayName,
        username: member.user.username,
        tag: member.user.tag,
        count: nextCount.count + 1
      });
      const channelName = Array.from(preset?.channel_name?.trim() || formattedName)
        .slice(0, 100)
        .join('');
      const parentId = this.resolveParentCategoryId(creator, creatorChannel);
      const limit = preset?.user_limit ?? creator.default_limit;
      const bitrate =
        creator.default_bitrate === null || creator.default_bitrate <= 0
          ? undefined
          : Math.min(Math.max(creator.default_bitrate, 8_000), guild.maximumBitrate);
      const botId = creatorChannel.client.user?.id;
      if (!botId) {
        throw new Error('Discord client user is unavailable during temporary channel creation.');
      }
      const privacy: ChannelPrivacy = preset?.is_hidden === 1
        ? 'hidden'
        : preset?.is_locked === 1
          ? 'locked'
          : 'public';
      const permissionOverwrites = buildInitialPermissionOverwrites(
        guild,
        member.id,
        botId,
        creatorChannel.parent?.type === ChannelType.GuildCategory
          ? creatorChannel.parent
          : null,
        settings,
        privacy
      );

      const createOptions = {
        name: channelName || Array.from(member.displayName).slice(0, 100).join(''),
        type: ChannelType.GuildVoice as const,
        ...(parentId ? { parent: parentId } : {}),
        userLimit: Math.min(Math.max(limit, 0), 99),
        ...(bitrate ? { bitrate } : {}),
        permissionOverwrites
      } satisfies GuildChannelCreateOptions;
      let created;
      try {
        created = await guild.channels.create(createOptions);
      } catch (error) {
        if (!settings.access_role_id || !hasDiscordErrorCode(error, 10011)) {
          throw error;
        }
        const invalidRoleId = settings.access_role_id;
        this.database.updateGuildConfiguration(guild.id, { access_role_id: null });
        settings = { ...settings, access_role_id: null };
        this.log.warn('Cleared an invalid temporary voice access role.', {
          guildId: guild.id,
          roleId: invalidRoleId
        });
        created = await guild.channels.create({
          ...createOptions,
          permissionOverwrites: buildInitialPermissionOverwrites(
            guild,
            member.id,
            botId,
            creatorChannel.parent?.type === ChannelType.GuildCategory
              ? creatorChannel.parent
              : null,
            settings,
            privacy
          )
        });
      }

      if (created.type !== ChannelType.GuildVoice) {
        await created.delete('Unexpected channel type while creating temporary voice channel');
        throw new Error('Temporary channel creation returned a non-voice channel.');
      }
      channel = created;

      this.database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, text_channel_id,
             control_message_id, created_at_utc)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(
          channel.id,
          guild.id,
          creator.channel_id,
          member.id,
          channel.id,
          new Date().toISOString()
        );

      if (member.voice.channelId !== creatorChannel.id) {
        await this.deleteTempChannel(channel);
        return;
      }

      await member.voice.setChannel(channel, 'Created temporary voice channel');

      if (settings.voice_chat_interface_enabled === 1) {
        try {
          await this.sendFreshControlPanel(channel, settings);
        } catch (error) {
          this.log.error('Failed to post a control panel in a temporary voice channel.', {
            channelId: channel.id,
            guildId: guild.id,
            error
          });
        }
      }

      this.log.info('Created temporary voice channel.', {
        channelId: channel.id,
        guildId: guild.id,
        ownerId: member.id
      });
      await logGuildActivity(this.database, guild, 'channelCreated', {
        channelId: channel.id,
        ownerId: member.id
      }, this.log);
    } catch (error) {
      if (channel) {
        this.removeActiveRecord(channel.id);
        try {
          await channel.delete('Clean up after temporary channel creation failure');
        } catch (cleanupError) {
          this.log.error('Failed to clean up a partially created temporary channel.', {
            channelId: channel.id,
            error: cleanupError
          });
        }
      }
      throw error;
    }
  }

  private resolveParentCategoryId(
    creator: CreatorChannelRecord,
    creatorChannel: VoiceChannel
  ): string | undefined {
    const configured = creator.category_id
      ? creatorChannel.guild.channels.cache.get(creator.category_id)
      : undefined;
    if (configured?.type === ChannelType.GuildCategory) {
      return configured.id;
    }

    const parent = creatorChannel.parent;
    return parent?.type === ChannelType.GuildCategory ? parent.id : undefined;
  }

  private removeActiveRecord(channelId: string): void {
    this.database.raw
      .prepare('DELETE FROM active_temp_channels WHERE channel_id = ?')
      .run(channelId);
  }
}

export function grantOwnerPermissions(
  channel: VoiceChannel,
  member: UserResolvable
): Promise<unknown> {
  return channel.permissionOverwrites.edit(member, {
    ViewChannel: true,
    Connect: true,
    SendMessages: true,
    ReadMessageHistory: true
  });
}

function hasDiscordErrorCode(error: unknown, code: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

export async function revokeOwnerPermissions(
  channel: VoiceChannel,
  memberId: string
): Promise<void> {
  const overwrite = channel.permissionOverwrites.cache.get(memberId);
  if (overwrite) {
    await overwrite.delete();
  }
}

export async function syncOwnerOverwrites(
  channel: VoiceChannel,
  newOwnerId: string,
  previousOwnerId: string
): Promise<void> {
  const previousOverwrite = channel.permissionOverwrites.cache.get(previousOwnerId);
  if (previousOverwrite) {
    try {
      await previousOverwrite.delete();
    } catch (error) {
      if (!hasDiscordErrorCode(error, 10007)) {
        throw error;
      }
    }
  }
  await grantOwnerPermissions(channel, newOwnerId);
}

export async function transferTempChannelOwnership(
  database: BotDatabase,
  channel: VoiceChannel,
  oldOwnerId: string,
  newOwnerId: string,
  event: 'ownershipClaimed' | 'ownershipTransferred' = 'ownershipTransferred'
): Promise<void> {
  await withChannelMutation(channel.id, async () => {
    const result = database.raw
      .prepare(
        'UPDATE active_temp_channels SET owner_id = ? WHERE channel_id = ? AND owner_id = ?'
      )
      .run(newOwnerId, channel.id, oldOwnerId);
    if (result.changes !== 1) {
      throw new Error('Temporary channel ownership changed concurrently.');
    }
    await syncOwnerOverwrites(channel, newOwnerId, oldOwnerId);
  });
  await logGuildActivity(database, channel.guild, event, {
    channelId: channel.id,
    actorId: event === 'ownershipClaimed' ? newOwnerId : oldOwnerId,
    memberId: event === 'ownershipTransferred' ? newOwnerId : undefined,
    ownerId: event === 'ownershipClaimed' ? oldOwnerId : undefined
  });
}
