"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.panelCommand = void 0;
exports.executePanelCommand = executePanelCommand;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const panelAppearance_1 = require("../../core/panelAppearance");
const interfacePanel_1 = require("../components/interfacePanel");
exports.panelCommand = new discord_js_1.SlashCommandBuilder()
    .setName('panel')
    .setDescription((0, i18n_1.t)('en', 'panelCommandDescription'))
    .setDefaultMemberPermissions(discord_js_1.PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) => subcommand
    .setName('color')
    .setDescription((0, i18n_1.t)('en', 'panelColorDescription'))
    .addStringOption((option) => option
    .setName('value')
    .setDescription((0, i18n_1.t)('en', 'panelColorOptionDescription'))
    .setRequired(true)
    .setMinLength(5)
    .setMaxLength(7)))
    .addSubcommand((subcommand) => subcommand
    .setName('text')
    .setDescription((0, i18n_1.t)('en', 'panelTextDescription'))
    .addStringOption((option) => option
    .setName('title')
    .setDescription((0, i18n_1.t)('en', 'panelTitleOptionDescription'))
    .setMaxLength(256))
    .addStringOption((option) => option
    .setName('description')
    .setDescription((0, i18n_1.t)('en', 'panelDescriptionOptionDescription'))
    .setMaxLength(4096)))
    .addSubcommand((subcommand) => subcommand
    .setName('image')
    .setDescription((0, i18n_1.t)('en', 'panelImageDescription'))
    .addStringOption((option) => option
    .setName('url')
    .setDescription((0, i18n_1.t)('en', 'panelMediaUrlDescription'))
    .setRequired(true)
    .setMaxLength(2048)))
    .addSubcommand((subcommand) => subcommand
    .setName('thumbnail')
    .setDescription((0, i18n_1.t)('en', 'panelThumbnailDescription'))
    .addStringOption((option) => option
    .setName('url')
    .setDescription((0, i18n_1.t)('en', 'panelMediaUrlDescription'))
    .setRequired(true)
    .setMaxLength(2048)))
    .addSubcommand((subcommand) => subcommand
    .setName('reset')
    .setDescription((0, i18n_1.t)('en', 'panelResetDescription')));
function getLocale(database, guildId) {
    const settings = database.raw
        .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
        .get(guildId);
    return settings?.default_locale === 'ar' ? 'ar' : 'en';
}
async function executePanelCommand(interaction, database) {
    const guild = interaction.guild;
    if (!guild) {
        await interaction.reply({ content: (0, i18n_1.t)('en', 'panelAdminOnly'), ephemeral: true });
        return;
    }
    const locale = getLocale(database, guild.id);
    if (!interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.ManageGuild)) {
        await interaction.reply({ content: (0, i18n_1.t)(locale, 'panelAdminOnly'), ephemeral: true });
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'color') {
        const color = interaction.options.getString('value', true);
        if (color.toLowerCase() !== 'reset' && !(0, panelAppearance_1.isValidPanelColor)(color)) {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'panelInvalidColor') });
            return;
        }
        database.updatePanelAppearance(guild.id, {
            panel_color: color.toLowerCase() === 'reset' ? null : color
        });
    }
    else if (subcommand === 'text') {
        const title = interaction.options.getString('title');
        const description = interaction.options.getString('description');
        if (title === null && description === null) {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'panelTextRequired') });
            return;
        }
        const normalizedTitle = title?.trim();
        const normalizedDescription = description?.trim();
        if ((normalizedTitle !== undefined && normalizedTitle.length === 0) ||
            (normalizedDescription !== undefined && normalizedDescription.length === 0)) {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'panelInvalidText') });
            return;
        }
        const changes = {};
        if (normalizedTitle !== undefined) {
            changes.panel_title =
                normalizedTitle.toLowerCase() === 'reset' ? null : normalizedTitle;
        }
        if (normalizedDescription !== undefined) {
            changes.panel_description =
                normalizedDescription.toLowerCase() === 'reset' ? null : normalizedDescription;
        }
        database.updatePanelAppearance(guild.id, changes);
    }
    else if (subcommand === 'image' || subcommand === 'thumbnail') {
        const url = interaction.options.getString('url', true).trim();
        const field = subcommand === 'image' ? 'panel_image_url' : 'panel_thumbnail_url';
        if (url.toLowerCase() !== 'clear' && !(0, panelAppearance_1.isValidPanelMediaUrl)(url)) {
            await interaction.editReply({ content: (0, i18n_1.t)(locale, 'panelInvalidMediaUrl') });
            return;
        }
        database.updatePanelAppearance(guild.id, {
            [field]: url.toLowerCase() === 'clear' ? null : url
        });
    }
    else {
        database.resetPanelAppearance(guild.id);
    }
    const refreshed = await (0, interfacePanel_1.refreshInterfacePanel)(guild, database);
    await interaction.editReply({
        content: (0, i18n_1.t)(locale, refreshed ? 'panelUpdated' : 'panelSavedNoMessage')
    });
}
