import {
  ChannelType,
  type Guild,
  type GuildBasedChannel,
  type NewsChannel,
  type TextChannel
} from 'discord.js';
import { relativeTimestamp } from '../core/time';
import { t, type Locale, type TranslationKey } from '../core/i18n';
import { Logger, logger as defaultLogger } from '../core/logger';
import { BotDatabase } from '../database/db';

export type ActivityEvent =
  | 'channelCreated'
  | 'channelDeletedEmpty'
  | 'channelDeletedManual'
  | 'memberKicked'
  | 'memberBlocked'
  | 'memberUnblocked'
  | 'ownershipClaimed'
  | 'ownershipTransferred';

export interface ActivityDetails {
  channelId: string;
  actorId?: string;
  memberId?: string;
  ownerId?: string;
}

const eventKeys: Record<ActivityEvent, TranslationKey> = {
  channelCreated: 'activityChannelCreated',
  channelDeletedEmpty: 'activityChannelDeletedEmpty',
  channelDeletedManual: 'activityChannelDeletedManual',
  memberKicked: 'activityMemberKicked',
  memberBlocked: 'activityMemberBlocked',
  memberUnblocked: 'activityMemberUnblocked',
  ownershipClaimed: 'activityOwnershipClaimed',
  ownershipTransferred: 'activityOwnershipTransferred'
};

export function formatActivityLog(
  locale: Locale,
  event: ActivityEvent,
  details: ActivityDetails,
  occurredAt: Date = new Date()
): string {
  return t(locale, eventKeys[event], {
    channel: details.channelId,
    actor: details.actorId ?? '',
    member: details.memberId ?? '',
    owner: details.ownerId ?? '',
    timestamp: relativeTimestamp(occurredAt)
  });
}

function isSupportedLogChannel(
  channel: GuildBasedChannel | null | undefined
): channel is TextChannel | NewsChannel {
  return channel?.type === ChannelType.GuildText ||
    channel?.type === ChannelType.GuildAnnouncement;
}

function isUnavailableLogChannelError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return error.code === 10003 || error.code === 50001 || error.code === 50013;
}

function clearLogChannel(
  database: BotDatabase,
  guildId: string,
  channelId: string
): void {
  database.raw
    .prepare(
      `UPDATE guild_settings
       SET log_channel_id = NULL, updated_at_utc = ?
       WHERE guild_id = ? AND log_channel_id = ?`
    )
    .run(new Date().toISOString(), guildId, channelId);
}

export async function logGuildActivity(
  database: BotDatabase,
  guild: Guild,
  event: ActivityEvent,
  details: ActivityDetails,
  log: Logger = defaultLogger
): Promise<void> {
  const settings = database.raw
    .prepare('SELECT default_locale, log_channel_id FROM guild_settings WHERE guild_id = ?')
    .get(guild.id) as { default_locale: string; log_channel_id: string | null } | undefined;
  if (!settings?.log_channel_id) {
    return;
  }

  const cachedChannel = guild.channels.cache.get(settings.log_channel_id);
  let channel: GuildBasedChannel | null | undefined = cachedChannel;
  if (!channel) {
    try {
      channel = await guild.channels.fetch(settings.log_channel_id);
    } catch (error) {
      if (isUnavailableLogChannelError(error)) {
        clearLogChannel(database, guild.id, settings.log_channel_id);
      }
      log.warn('Could not resolve the configured activity log channel.', {
        guildId: guild.id,
        channelId: settings.log_channel_id,
        error
      });
      return;
    }
  }

  if (!isSupportedLogChannel(channel)) {
    return;
  }

  try {
    await channel.send({
      content: formatActivityLog(
        settings.default_locale === 'ar' ? 'ar' : 'en',
        event,
        details
      ),
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    if (isUnavailableLogChannelError(error)) {
      clearLogChannel(database, guild.id, settings.log_channel_id);
    }
    log.warn('Could not send an activity log entry.', {
      guildId: guild.id,
      channelId: settings.log_channel_id,
      error
    });
  }
}
