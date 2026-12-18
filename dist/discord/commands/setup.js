"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setupCommand = void 0;
exports.executeSetupCommand = executeSetupCommand;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const logger_1 = require("../../core/logger");
const interfacePanel_1 = require("../components/interfacePanel");
exports.setupCommand = new discord_js_1.SlashCommandBuilder()
    .setName('setup')
    .setDescription((0, i18n_1.t)('en', 'setupDescription'))
    .setDefaultMemberPermissions(discord_js_1.PermissionFlagsBits.ManageGuild)
    .addStringOption((option) => option
    .setName('language')
    .setDescription((0, i18n_1.t)('en', 'setupLanguageDescription'))
    .setRequired(false)
    .addChoices({ name: 'English', value: 'en' }, { name: 'Arabic', value: 'ar' }))
    .addStringOption((option) => option
    .setName('color')
    .setDescription((0, i18n_1.t)('en', 'setupColorDescription'))
    .setRequired(false)
    .setMinLength(7)
    .setMaxLength(7));
async function executeSetupCommand(interaction, database, log = logger_1.logger) {
    const requestedLocale = interaction.options.getString('language');
    const currentSettings = interaction.guild
        ? database.raw
            .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
            .get(interaction.guild.id)
        : undefined;
    const locale = requestedLocale === 'ar' ||
        (requestedLocale === null && currentSettings?.default_locale === 'ar')
        ? 'ar'
        : 'en';
    const color = interaction.options.getString('color');
    if (color !== null && !/^#[\da-f]{6}$/i.test(color)) {
        await interaction.reply({ content: (0, i18n_1.t)(locale, 'setupInvalidColor'), ephemeral: true });
        return;
    }
    if (!interaction.guild || !interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: (0, i18n_1.t)(locale, 'setupFailed'), ephemeral: true });
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const guild = interaction.guild;
    const existingSetup = database.raw
        .prepare(`SELECT channel_id, category_id, interface_channel_id
       FROM creator_channels
       WHERE guild_id = ? AND interface_channel_id IS NOT NULL
       ORDER BY created_at_utc DESC
       LIMIT 1`)
        .get(guild.id);
    if (existingSetup?.category_id) {
        try {
            const getChannel = async (id) => guild.channels.cache.get(id) ?? (await guild.channels.fetch(id));
            const [category, creatorChannel, interfaceChannel] = await Promise.all([
                getChannel(existingSetup.category_id),
                getChannel(existingSetup.channel_id),
                getChannel(existingSetup.interface_channel_id)
            ]);
            if (category?.type === discord_js_1.ChannelType.GuildCategory &&
                creatorChannel?.type === discord_js_1.ChannelType.GuildVoice &&
                interfaceChannel?.type === discord_js_1.ChannelType.GuildText) {
                database.raw
                    .prepare(`INSERT INTO guild_settings (guild_id, default_locale, panel_color, updated_at_utc)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (guild_id) DO UPDATE SET
               default_locale = excluded.default_locale,
               panel_color = COALESCE(excluded.panel_color, guild_settings.panel_color),
               updated_at_utc = excluded.updated_at_utc`)
                    .run(guild.id, locale, color, new Date().toISOString());
                const refreshed = await (0, interfacePanel_1.refreshInterfacePanel)(guild, database);
                if (!refreshed) {
                    const appearance = database.readPanelAppearance(guild.id);
                    const message = await interfaceChannel.send((0, interfacePanel_1.createInterfacePanel)(locale, appearance?.panel_color, appearance?.panel_title, appearance?.panel_description, appearance?.panel_image_url, appearance?.panel_thumbnail_url));
                    database.raw
                        .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
                        .run(message.id, existingSetup.channel_id);
                }
                await interaction.editReply({
                    content: (0, i18n_1.t)(locale, 'setupSuccess', {
                        category: category.name,
                        creator: creatorChannel.name,
                        interface: interfaceChannel.name
                    })
                });
                return;
            }
        }
        catch (error) {
            log.error('Could not reuse the existing temporary voice setup.', {
                guildId: guild.id,
                error
            });
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'setupFailed') });
            return;
        }
    }
    const createdChannels = [];
    let creatorChannelId;
    try {
        const category = await guild.channels.create({
            name: (0, i18n_1.t)(locale, 'channelNameCategory'),
            type: discord_js_1.ChannelType.GuildCategory
        });
        createdChannels.push(category);
        const creatorChannel = await guild.channels.create({
            name: (0, i18n_1.t)(locale, 'channelNameCreator'),
            type: discord_js_1.ChannelType.GuildVoice,
            parent: category.id
        });
        createdChannels.push(creatorChannel);
        await creatorChannel.lockPermissions();
        const botUserId = interaction.client.user?.id;
        if (!botUserId) {
            throw new Error('Discord client user is unavailable during setup.');
        }
        await creatorChannel.permissionOverwrites.edit(botUserId, {
            ViewChannel: true,
            Connect: true,
            ManageChannels: true,
            MoveMembers: true
        });
        const interfaceChannel = await guild.channels.create({
            name: (0, i18n_1.t)(locale, 'channelNameInterface'),
            type: discord_js_1.ChannelType.GuildText,
            parent: category.id,
            permissionOverwrites: [
                {
                    id: guild.roles.everyone,
                    allow: [discord_js_1.PermissionFlagsBits.ViewChannel, discord_js_1.PermissionFlagsBits.ReadMessageHistory],
                    deny: [discord_js_1.PermissionFlagsBits.SendMessages]
                },
                {
                    id: interaction.client.user.id,
                    allow: [
                        discord_js_1.PermissionFlagsBits.ViewChannel,
                        discord_js_1.PermissionFlagsBits.SendMessages,
                        discord_js_1.PermissionFlagsBits.EmbedLinks,
                        discord_js_1.PermissionFlagsBits.ReadMessageHistory
                    ]
                }
            ]
        });
        createdChannels.push(interfaceChannel);
        creatorChannelId = creatorChannel.id;
        const persistSetup = database.raw.transaction(() => {
            database.raw
                .prepare(`INSERT INTO guild_settings
            (guild_id, default_locale, panel_color, updated_at_utc)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             default_locale = excluded.default_locale,
             panel_color = COALESCE(excluded.panel_color, guild_settings.panel_color),
             updated_at_utc = excluded.updated_at_utc`)
                .run(guild.id, locale, color, new Date().toISOString());
            database.raw
                .prepare(`INSERT INTO creator_channels
            (channel_id, guild_id, category_id, default_name, default_limit,
             default_bitrate, interface_channel_id, created_at_utc)
           VALUES (?, ?, ?, ?, 0, NULL, ?, ?)`)
                .run(creatorChannel.id, guild.id, category.id, (0, i18n_1.t)(locale, 'defaultTempName'), interfaceChannel.id, new Date().toISOString());
        });
        persistSetup();
        const appearance = database.readPanelAppearance(guild.id);
        const interfaceMessage = await interfaceChannel.send((0, interfacePanel_1.createInterfacePanel)(locale, appearance?.panel_color, appearance?.panel_title, appearance?.panel_description, appearance?.panel_image_url, appearance?.panel_thumbnail_url));
        database.raw
            .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
            .run(interfaceMessage.id, creatorChannel.id);
    }
    catch (error) {
        if (creatorChannelId) {
            database.raw
                .prepare('DELETE FROM creator_channels WHERE channel_id = ?')
                .run(creatorChannelId);
        }
        for (const channel of createdChannels.reverse()) {
            try {
                await channel.delete('Roll back incomplete temporary voice setup');
            }
            catch (cleanupError) {
                log.error('Failed to clean up an incomplete setup channel.', {
                    channelId: channel.id,
                    guildId: guild.id,
                    error: cleanupError
                });
            }
        }
        log.error('Temporary voice setup failed.', { guildId: guild.id, error });
        try {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'setupFailed') });
        }
        catch (replyError) {
            log.error('Failed to send the setup failure response.', {
                guildId: guild.id,
                error: replyError
            });
        }
        return;
    }
    try {
        const category = createdChannels.find((channel) => channel.type === discord_js_1.ChannelType.GuildCategory);
        const creatorChannel = createdChannels.find((channel) => channel.id === creatorChannelId);
        const interfaceChannel = createdChannels.find((channel) => channel.type === discord_js_1.ChannelType.GuildText &&
            channel.id !== creatorChannelId);
        if (!category || !creatorChannel || !interfaceChannel) {
            throw new Error('Setup completed without all expected channels.');
        }
        await interaction.editReply({
            content: (0, i18n_1.t)(locale, 'setupSuccess', {
                category: category.name,
                creator: creatorChannel.name,
                interface: interfaceChannel.name
            })
        });
    }
    catch (error) {
        log.error('Temporary voice setup completed, but its response could not be delivered.', {
            guildId: guild.id,
            error
        });
    }
}
