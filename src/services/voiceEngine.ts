import {
  ChannelType,
  DiscordAPIError,
  PermissionFlagsBits,
  type Guild,
  type GuildMember,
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
  privacy: ChannelPrivacy
): Promise<void> {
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
}

export class VoiceEngine {
  private readonly deletionLocks = new ChannelDeletionLocks();
  private readonly creatingMembers = new Set<string>();

  constructor(
    private readonly database: BotDatabase,
    private readonly log: Logger = defaultLogger
  ) {}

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
    return this.deletionLocks.run(channel.id, async () => {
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

  async toggleControlPanel(
    channel: VoiceChannel,
    settings: GuildSettingsRecord
  ): Promise<boolean> {
    const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
    if (!active) {
      throw new Error('Temporary channel is no longer tracked.');
    }

    if (active.control_message_id) {
      await this.deleteCurrentControlPanel(channel);
      return false;
    }

    await this.sendFreshControlPanel(channel, settings);
    return true;
  }

  async deleteCurrentControlPanel(channel: VoiceChannel): Promise<void> {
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

    await this.deletionLocks.run(channelId, async () => {
      const tracked = loadActiveTempChannel(this.database.raw, channelId, guild.id);
      if (!tracked || !shouldDeleteEmptyChannel(true, channel.members.size)) {
        return false;
      }

      try {
        await channel.delete('Temporary voice channel is empty');
      } catch (error) {
        if (hasDiscordErrorCode(error, 10003)) {
          this.removeActiveRecord(channelId);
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
    if (this.creatingMembers.has(member.id)) {
      return;
    }
    this.creatingMembers.add(member.id);

    let channel: VoiceChannel | undefined;
    try {
      const creator = this.database.raw
        .prepare('SELECT * FROM creator_channels WHERE channel_id = ? AND guild_id = ?')
        .get(creatorChannel.id, creatorChannel.guild.id) as CreatorChannelRecord | undefined;
      const settings = loadGuildSettings(this.database.raw, creatorChannel.guild.id);
      if (!creator || !settings) {
        return;
      }

      const preset =
        settings.recover_owner_settings === 1
          ? loadUserCreatorPreset(
              this.database.raw,
              member.id,
              creatorChannel.guild.id,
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
          : Math.min(Math.max(creator.default_bitrate, 8_000), creatorChannel.guild.maximumBitrate);

      const created = await creatorChannel.guild.channels.create({
        name: channelName || Array.from(member.displayName).slice(0, 100).join(''),
        type: ChannelType.GuildVoice,
        ...(parentId ? { parent: parentId } : {}),
        userLimit: Math.min(Math.max(limit, 0), 99),
        ...(bitrate ? { bitrate } : {})
      });

      if (created.type !== ChannelType.GuildVoice) {
        await created.delete('Unexpected channel type while creating temporary voice channel');
        throw new Error('Temporary channel creation returned a non-voice channel.');
      }
      channel = created;

      if (settings.sync_category_perms === 1 && parentId) {
        await channel.lockPermissions();
      }

      this.database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, text_channel_id,
             control_message_id, created_at_utc)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(
          channel.id,
          creatorChannel.guild.id,
          creator.channel_id,
          member.id,
          channel.id,
          new Date().toISOString()
        );

      await this.applyBasePermissions(channel, member, settings);
      if (preset?.is_hidden === 1) {
        await applyChannelPrivacy(channel, settings, 'hidden');
      } else if (preset?.is_locked === 1) {
        await applyChannelPrivacy(channel, settings, 'locked');
      } else {
        await applyChannelPrivacy(channel, settings, 'public');
      }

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
            guildId: creatorChannel.guild.id,
            error
          });
        }
      }

      this.log.info('Created temporary voice channel.', {
        channelId: channel.id,
        guildId: creatorChannel.guild.id,
        ownerId: member.id
      });
      await logGuildActivity(this.database, creatorChannel.guild, 'channelCreated', {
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
    } finally {
      this.creatingMembers.delete(member.id);
    }
  }

  private async applyBasePermissions(
    channel: VoiceChannel,
    owner: GuildMember,
    settings: GuildSettingsRecord
  ): Promise<void> {
    const botUserId = channel.client.user?.id;
    if (!botUserId) {
      throw new Error('Discord client user is unavailable during temporary channel creation.');
    }

    if (settings.access_role_id) {
      const accessRole =
        channel.guild.roles.cache.get(settings.access_role_id) ??
        (await channel.guild.roles.fetch(settings.access_role_id));
      if (!accessRole) {
        throw new Error('Configured temporary voice access role was not found.');
      }

      await channel.permissionOverwrites.edit(channel.guild.roles.everyone, {
        ViewChannel: false,
        Connect: false
      });
      await channel.permissionOverwrites.edit(accessRole, {
        ViewChannel: true,
        Connect: true
      });
    }

    await channel.permissionOverwrites.edit(owner, {
      ViewChannel: true,
      Connect: true,
      ManageChannels: true,
      SendMessages: true,
      ReadMessageHistory: true
    });
    await channel.permissionOverwrites.edit(botUserId, {
      ViewChannel: true,
      Connect: true,
      ManageChannels: true,
      MoveMembers: true,
      SendMessages: true,
      ReadMessageHistory: true,
      EmbedLinks: true
    });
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
    ManageChannels: true,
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

export async function transferTempChannelOwnership(
  database: BotDatabase,
  channel: VoiceChannel,
  oldOwnerId: string,
  newOwnerId: string,
  event: 'ownershipClaimed' | 'ownershipTransferred' = 'ownershipTransferred'
): Promise<void> {
  await revokeOwnerPermissions(channel, oldOwnerId);
  try {
    await grantOwnerPermissions(channel, newOwnerId);
    const result = database.raw
      .prepare(
        'UPDATE active_temp_channels SET owner_id = ? WHERE channel_id = ? AND owner_id = ?'
      )
      .run(newOwnerId, channel.id, oldOwnerId);
    if (result.changes !== 1) {
      throw new Error('Temporary channel ownership changed concurrently.');
    }
    await logGuildActivity(database, channel.guild, event, {
      channelId: channel.id,
      actorId: event === 'ownershipClaimed' ? newOwnerId : oldOwnerId,
      memberId: event === 'ownershipTransferred' ? newOwnerId : undefined,
      ownerId: event === 'ownershipClaimed' ? oldOwnerId : undefined
    });
  } catch (error) {
    await revokeOwnerPermissions(channel, newOwnerId);
    await grantOwnerPermissions(channel, oldOwnerId);
    throw error;
  }
}
