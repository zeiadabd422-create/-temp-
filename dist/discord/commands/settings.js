"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.settingsCommand = void 0;
exports.validateAccessRole = validateAccessRole;
exports.validateCreatorDefaults = validateCreatorDefaults;
exports.executeSettingsCommand = executeSettingsCommand;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const voice_1 = require("../../core/voice");
const interfacePanel_1 = require("../components/interfacePanel");
function validateAccessRole(role, guildId) {
    if (!role) {
        return undefined;
    }
    if (role.id === guildId) {
        return 'settingsAccessRoleEveryone';
    }
    if (role.managed) {
        return 'settingsAccessRoleManaged';
    }
    return undefined;
}
function validateCreatorDefaults(name, limit) {
    if (name === null && limit === null) {
        return { valid: false, error: 'settingsCreatorRequired' };
    }
    const changes = {};
    if (name !== null) {
        const normalizedName = (0, voice_1.normalizeVoiceName)(name);
        if (!normalizedName) {
            return { valid: false, error: 'invalidName' };
        }
        changes.default_name = normalizedName;
    }
    if (limit !== null) {
        if (!(0, voice_1.isValidVoiceLimit)(limit)) {
            return { valid: false, error: 'invalidLimit' };
        }
        changes.default_limit = limit;
    }
    return { valid: true, changes };
}
exports.settingsCommand = new discord_js_1.SlashCommandBuilder()
    .setName('settings')
    .setDescription((0, i18n_1.t)('en', 'settingsCommandDescription'))
    .setDefaultMemberPermissions(discord_js_1.PermissionFlagsBits.ManageGuild)
    .addSubcommand((subcommand) => subcommand
    .setName('guild')
    .setDescription((0, i18n_1.t)('en', 'settingsGuildDescription'))
    .addStringOption((option) => option
    .setName('default_locale')
    .setDescription((0, i18n_1.t)('en', 'settingsLocaleOption'))
    .addChoices({ name: 'English', value: 'en' }, { name: 'Arabic', value: 'ar' }))
    .addBooleanOption((option) => option
    .setName('allow_rename')
    .setDescription((0, i18n_1.t)('en', 'settingsRenameOption')))
    .addBooleanOption((option) => option
    .setName('recover_owner_settings')
    .setDescription((0, i18n_1.t)('en', 'settingsRecoverOption')))
    .addBooleanOption((option) => option
    .setName('sync_category_perms')
    .setDescription((0, i18n_1.t)('en', 'settingsSyncOption')))
    .addRoleOption((option) => option
    .setName('access_role')
    .setDescription((0, i18n_1.t)('en', 'settingsAccessRoleOption')))
    .addChannelOption((option) => option
    .setName('log_channel')
    .setDescription((0, i18n_1.t)('en', 'settingsLogChannelOption'))
    .addChannelTypes(discord_js_1.ChannelType.GuildText, discord_js_1.ChannelType.GuildAnnouncement))
    .addBooleanOption((option) => option
    .setName('clear_access_role')
    .setDescription((0, i18n_1.t)('en', 'settingsClearRoleOption')))
    .addBooleanOption((option) => option
    .setName('clear_log_channel')
    .setDescription((0, i18n_1.t)('en', 'settingsClearLogChannelOption'))))
    .addSubcommand((subcommand) => subcommand
    .setName('creator')
    .setDescription((0, i18n_1.t)('en', 'settingsCreatorDescription'))
    .addIntegerOption((option) => option
    .setName('default_limit')
    .setDescription((0, i18n_1.t)('en', 'settingsCreatorLimitOption'))
    .setMinValue(0)
    .setMaxValue(99))
    .addStringOption((option) => option
    .setName('default_name')
    .setDescription((0, i18n_1.t)('en', 'settingsCreatorNameOption'))
    .setMaxLength(100)));
function getLocale(database, guildId) {
    const settings = database.raw
        .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
        .get(guildId);
    return settings?.default_locale === 'ar' ? 'ar' : 'en';
}
async function reply(interaction, locale, key) {
    if (interaction.deferred) {
        await interaction.editReply({ content: (0, i18n_1.t)(locale, key) });
    }
    else {
        await interaction.reply({ content: (0, i18n_1.t)(locale, key), ephemeral: true });
    }
}
async function executeSettingsCommand(interaction, database) {
    const guild = interaction.guild;
    if (!guild) {
        await reply(interaction, 'en', 'settingsAdminOnly');
        return;
    }
    const locale = getLocale(database, guild.id);
    if (!interaction.memberPermissions?.has(discord_js_1.PermissionFlagsBits.ManageGuild)) {
        await reply(interaction, locale, 'settingsAdminOnly');
        return;
    }
    if (interaction.options.getSubcommand() === 'guild') {
        const accessRole = interaction.options.getRole('access_role');
        const logChannel = interaction.options.getChannel('log_channel');
        const clearAccessRole = interaction.options.getBoolean('clear_access_role') === true;
        const clearLogChannel = interaction.options.getBoolean('clear_log_channel') === true;
        if ((accessRole && clearAccessRole) || (logChannel && clearLogChannel)) {
            if (logChannel && clearLogChannel) {
                await reply(interaction, locale, 'settingsLogChannelConflict');
                return;
            }
            await reply(interaction, locale, 'settingsRoleConflict');
            return;
        }
        const accessRoleError = validateAccessRole(accessRole, guild.id);
        if (accessRoleError) {
            await reply(interaction, locale, accessRoleError);
            return;
        }
        if (logChannel &&
            logChannel.type !== discord_js_1.ChannelType.GuildText &&
            logChannel.type !== discord_js_1.ChannelType.GuildAnnouncement) {
            await reply(interaction, locale, 'settingsLogChannelInvalid');
            return;
        }
        const defaultLocale = interaction.options.getString('default_locale');
        if (defaultLocale !== null && defaultLocale !== 'en' && defaultLocale !== 'ar') {
            await reply(interaction, locale, 'settingsInvalidLocale');
            return;
        }
        const allowRename = interaction.options.getBoolean('allow_rename');
        const recoverOwnerSettings = interaction.options.getBoolean('recover_owner_settings');
        const syncCategoryPermissions = interaction.options.getBoolean('sync_category_perms');
        const changes = {};
        if (defaultLocale === 'en' || defaultLocale === 'ar') {
            changes.default_locale = defaultLocale;
        }
        if (allowRename !== null) {
            changes.allow_rename = allowRename;
        }
        if (recoverOwnerSettings !== null) {
            changes.recover_owner_settings = recoverOwnerSettings;
        }
        if (syncCategoryPermissions !== null) {
            changes.sync_category_perms = syncCategoryPermissions;
        }
        if (accessRole) {
            changes.access_role_id = accessRole.id;
        }
        else if (clearAccessRole) {
            changes.access_role_id = null;
        }
        if (logChannel) {
            changes.log_channel_id = logChannel.id;
        }
        else if (clearLogChannel) {
            changes.log_channel_id = null;
        }
        if (Object.keys(changes).length === 0) {
            await reply(interaction, locale, 'settingsGuildRequired');
            return;
        }
        if (changes.default_locale !== undefined) {
            await interaction.deferReply({ ephemeral: true });
        }
        database.updateGuildConfiguration(guild.id, changes);
        if (changes.default_locale !== undefined) {
            await (0, interfacePanel_1.refreshInterfacePanel)(guild, database);
            await interaction.editReply({
                content: (0, i18n_1.t)(changes.default_locale ?? locale, 'settingsUpdated')
            });
            return;
        }
        await reply(interaction, changes.default_locale ?? locale, 'settingsUpdated');
        return;
    }
    const validation = validateCreatorDefaults(interaction.options.getString('default_name'), interaction.options.getInteger('default_limit'));
    if (!validation.valid) {
        await reply(interaction, locale, validation.error);
        return;
    }
    const updated = database.updateCreatorDefaults(guild.id, validation.changes);
    await reply(interaction, locale, updated > 0 ? 'settingsUpdated' : 'settingsNoCreatorChannels');
}
