"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerChannelLifecycle = registerChannelLifecycle;
const discord_js_1 = require("discord.js");
const logger_1 = require("../../core/logger");
function registerChannelLifecycle(client, database, engine, log = logger_1.logger) {
    const pendingTasks = new Set();
    const track = (task) => {
        pendingTasks.add(task);
        void task.then(() => pendingTasks.delete(task), () => pendingTasks.delete(task));
    };
    const onChannelDelete = (channel) => {
        if (channel.isDMBased()) {
            return;
        }
        const task = engine
            .withChannelMutation(channel.id, async () => {
            database.raw.transaction(() => {
                database.raw
                    .prepare('DELETE FROM active_temp_channels WHERE guild_id = ? AND channel_id = ?')
                    .run(channel.guildId, channel.id);
                const deletedCreator = database.raw
                    .prepare('DELETE FROM creator_channels WHERE guild_id = ? AND channel_id = ?')
                    .run(channel.guildId, channel.id);
                if (deletedCreator.changes > 0) {
                    database.raw
                        .prepare('DELETE FROM user_creator_presets WHERE guild_id = ? AND creator_channel_id = ?')
                        .run(channel.guildId, channel.id);
                }
                database.raw
                    .prepare(`UPDATE guild_settings
               SET log_channel_id = NULL, updated_at_utc = ?
               WHERE guild_id = ? AND log_channel_id = ?`)
                    .run(new Date().toISOString(), channel.guildId, channel.id);
                database.raw
                    .prepare('UPDATE creator_channels SET category_id = NULL WHERE guild_id = ? AND category_id = ?')
                    .run(channel.guildId, channel.id);
                database.raw
                    .prepare(`UPDATE creator_channels
               SET interface_channel_id = NULL, interface_message_id = NULL
               WHERE guild_id = ? AND interface_channel_id = ?`)
                    .run(channel.guildId, channel.id);
            })();
            engine.forgetDeletedChannel(channel.id);
        })
            .catch((error) => {
            log.error('Failed to clean up records for a deleted channel.', {
                channelId: channel.id,
                guildId: channel.guildId,
                error
            });
        });
        track(task);
    };
    const onGuildDelete = (guild) => {
        const task = (async () => {
            const activeChannelIds = database.raw
                .prepare('SELECT channel_id FROM active_temp_channels WHERE guild_id = ?')
                .all(guild.id);
            await Promise.all(activeChannelIds.map(({ channel_id: channelId }) => engine.withChannelMutation(channelId, async () => undefined)));
            database.raw.transaction(() => {
                database.raw
                    .prepare('DELETE FROM active_temp_channels WHERE guild_id = ?')
                    .run(guild.id);
                database.raw
                    .prepare('DELETE FROM user_creator_presets WHERE guild_id = ?')
                    .run(guild.id);
                database.raw
                    .prepare('DELETE FROM creator_channels WHERE guild_id = ?')
                    .run(guild.id);
                database.raw
                    .prepare('DELETE FROM guild_settings WHERE guild_id = ?')
                    .run(guild.id);
            })();
            for (const { channel_id: channelId } of activeChannelIds) {
                engine.forgetDeletedChannel(channelId);
            }
        })().catch((error) => {
            log.error('Failed to clean up records for a deleted guild.', {
                guildId: guild.id,
                error
            });
        });
        track(task);
    };
    client.on(discord_js_1.Events.ChannelDelete, onChannelDelete);
    client.on(discord_js_1.Events.GuildDelete, onGuildDelete);
    return async () => {
        client.off(discord_js_1.Events.ChannelDelete, onChannelDelete);
        client.off(discord_js_1.Events.GuildDelete, onGuildDelete);
        await Promise.all([...pendingTasks]);
    };
}
