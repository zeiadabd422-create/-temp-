"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.creatorCommand = void 0;
exports.executeCreatorCommand = executeCreatorCommand;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const logger_1 = require("../../core/logger");
const voice_1 = require("../../core/voice");
exports.creatorCommand = new discord_js_1.SlashCommandBuilder()
    .setName('creator')
    .setDescription((0, i18n_1.t)('en', 'creatorCommandDescription'))
    .setDefaultMemberPermissions(discord_js_1.PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) => subcommand
    .setName('add')
    .setDescription((0, i18n_1.t)('en', 'creatorAddDescription'))
    .addStringOption((option) => option
    .setName('name')
    .setDescription((0, i18n_1.t)('en', 'creatorNameOption'))
    .setMaxLength(100))
    .addIntegerOption((option) => option
    .setName('default_limit')
    .setDescription((0, i18n_1.t)('en', 'creatorLimitOption'))
    .setMinValue(0)
    .setMaxValue(99))
    .addChannelOption((option) => option
    .setName('category')
    .setDescription((0, i18n_1.t)('en', 'creatorCategoryOption'))
    .addChannelTypes(discord_js_1.ChannelType.GuildCategory)));
function getLocale(database, guildId) {
    const settings = database.raw
        .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
        .get(guildId);
    return settings?.default_locale === 'ar' ? 'ar' : 'en';
}
async function executeCreatorCommand(interaction, database, log = logger_1.logger) {
    const guild = interaction.guild;
    if (!guild) {
        await interaction.reply({ content: (0, i18n_1.t)('en', 'creatorAdminOnly'), ephemeral: true });
        return;
    }
    const locale = getLocale(database, guild.id);
    if (!interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: (0, i18n_1.t)(locale, 'creatorAdminOnly'), ephemeral: true });
        return;
    }
    const name = (0, voice_1.normalizeVoiceName)(interaction.options.getString('name') ?? (0, i18n_1.t)(locale, 'channelNameCreator'));
    const defaultLimit = interaction.options.getInteger('default_limit') ?? 0;
    if (!name || !(0, voice_1.isValidVoiceLimit)(defaultLimit)) {
        await interaction.reply({ content: (0, i18n_1.t)(locale, 'creatorAddFailed'), ephemeral: true });
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const createdChannels = [];
    let creatorChannelId;
    try {
        const requestedCategory = interaction.options.getChannel('category');
        let category = requestedCategory?.type === discord_js_1.ChannelType.GuildCategory
            ? requestedCategory
            : undefined;
        if (!category && !requestedCategory) {
            const configuredCategories = database.raw
                .prepare(`SELECT DISTINCT category_id FROM creator_channels
           WHERE guild_id = ? AND category_id IS NOT NULL`)
                .all(guild.id);
            for (const { category_id: categoryId } of configuredCategories) {
                const cached = guild.channels.cache.get(categoryId);
                if (cached?.type === discord_js_1.ChannelType.GuildCategory) {
                    category = cached;
                    break;
                }
                try {
                    const fetched = await guild.channels.fetch(categoryId);
                    if (fetched?.type === discord_js_1.ChannelType.GuildCategory) {
                        category = fetched;
                        break;
                    }
                }
                catch (error) {
                    log.warn('Could not reuse a configured creator category.', {
                        guildId: guild.id,
                        categoryId,
                        error
                    });
                }
            }
        }
        if (!category) {
            category = await guild.channels.create({
                name: (0, i18n_1.t)(locale, 'channelNameCategory'),
                type: discord_js_1.ChannelType.GuildCategory
            });
            createdChannels.push(category);
        }
        const creatorChannel = await guild.channels.create({
            name,
            type: discord_js_1.ChannelType.GuildVoice,
            parent: category.id
        });
        createdChannels.push(creatorChannel);
        await creatorChannel.lockPermissions();
        const botUserId = interaction.client.user?.id;
        if (!botUserId) {
            throw new Error('Discord client user is unavailable while adding a creator channel.');
        }
        await creatorChannel.permissionOverwrites.edit(botUserId, {
            ViewChannel: true,
            Connect: true,
            ManageChannels: true,
            MoveMembers: true
        });
        creatorChannelId = creatorChannel.id;
        database.createCreatorChannel({
            channel_id: creatorChannel.id,
            guild_id: guild.id,
            category_id: category.id,
            default_name: (0, i18n_1.t)(locale, 'defaultTempName'),
            default_limit: defaultLimit
        });
    }
    catch (error) {
        if (creatorChannelId) {
            database.raw
                .prepare('DELETE FROM creator_channels WHERE channel_id = ?')
                .run(creatorChannelId);
        }
        for (const channel of createdChannels.reverse()) {
            try {
                await channel.delete('Roll back incomplete creator channel setup');
            }
            catch (cleanupError) {
                log.error('Failed to clean up an incomplete creator channel.', {
                    channelId: channel.id,
                    guildId: guild.id,
                    error: cleanupError
                });
            }
        }
        log.error('Failed to add a join-to-create channel.', { guildId: guild.id, error });
        try {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'creatorAddFailed') });
        }
        catch (replyError) {
            log.error('Failed to send the creator-channel failure response.', {
                guildId: guild.id,
                error: replyError
            });
        }
        return;
    }
    const creatorChannel = createdChannels.find((channel) => channel.id === creatorChannelId);
    const category = creatorChannel?.parent;
    try {
        if (!creatorChannel) {
            throw new Error('Creator channel setup completed without its voice channel.');
        }
        await interaction.editReply({
            content: (0, i18n_1.t)(locale, 'creatorAdded', {
                creator: creatorChannel.name,
                category: category?.name ?? (0, i18n_1.t)(locale, 'channelNameCategory')
            })
        });
    }
    catch (error) {
        log.error('Creator channel setup completed, but its response could not be delivered.', {
            guildId: guild.id,
            error
        });
    }
}
