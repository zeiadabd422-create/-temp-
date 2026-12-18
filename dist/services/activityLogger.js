"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatActivityLog = formatActivityLog;
exports.logGuildActivity = logGuildActivity;
const discord_js_1 = require("discord.js");
const time_1 = require("../core/time");
const i18n_1 = require("../core/i18n");
const logger_1 = require("../core/logger");
const eventKeys = {
    channelCreated: 'activityChannelCreated',
    channelDeletedEmpty: 'activityChannelDeletedEmpty',
    channelDeletedManual: 'activityChannelDeletedManual',
    memberKicked: 'activityMemberKicked',
    memberBlocked: 'activityMemberBlocked',
    memberUnblocked: 'activityMemberUnblocked',
    ownershipClaimed: 'activityOwnershipClaimed',
    ownershipTransferred: 'activityOwnershipTransferred'
};
function formatActivityLog(locale, event, details, occurredAt = new Date()) {
    return (0, i18n_1.t)(locale, eventKeys[event], {
        channel: details.channelId,
        actor: details.actorId ?? '',
        member: details.memberId ?? '',
        owner: details.ownerId ?? '',
        timestamp: (0, time_1.relativeTimestamp)(occurredAt)
    });
}
function isSupportedLogChannel(channel) {
    return channel?.type === discord_js_1.ChannelType.GuildText ||
        channel?.type === discord_js_1.ChannelType.GuildAnnouncement;
}
function isUnavailableLogChannelError(error) {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
        return false;
    }
    return error.code === 10003 || error.code === 50001 || error.code === 50013;
}
function clearLogChannel(database, guildId, channelId) {
    database.raw
        .prepare(`UPDATE guild_settings
       SET log_channel_id = NULL, updated_at_utc = ?
       WHERE guild_id = ? AND log_channel_id = ?`)
        .run(new Date().toISOString(), guildId, channelId);
}
async function logGuildActivity(database, guild, event, details, log = logger_1.logger) {
    const settings = database.raw
        .prepare('SELECT default_locale, log_channel_id FROM guild_settings WHERE guild_id = ?')
        .get(guild.id);
    if (!settings?.log_channel_id) {
        return;
    }
    const cachedChannel = guild.channels.cache.get(settings.log_channel_id);
    let channel = cachedChannel;
    if (!channel) {
        try {
            channel = await guild.channels.fetch(settings.log_channel_id);
        }
        catch (error) {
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
            content: formatActivityLog(settings.default_locale === 'ar' ? 'ar' : 'en', event, details),
            allowedMentions: { parse: [] }
        });
    }
    catch (error) {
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
