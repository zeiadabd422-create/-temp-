"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.voiceCommand = void 0;
exports.executeVoiceCommand = executeVoiceCommand;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const voice_1 = require("../../core/voice");
const voiceRegions_1 = require("../../core/voiceRegions");
const activityLogger_1 = require("../../services/activityLogger");
const voiceEngine_1 = require("../../services/voiceEngine");
const voiceActions = [
    'name',
    'limit',
    'privacy',
    'trust',
    'untrust',
    'block',
    'unblock',
    'kick',
    'claim',
    'transfer',
    'region',
    'delete',
    'preset'
];
function optionDescriptionKey(action) {
    switch (action) {
        case 'name':
            return 'voiceNameOption';
        case 'limit':
            return 'voiceLimitOption';
        case 'privacy':
            return 'voicePrivacyOption';
        case 'region':
            return 'voiceRegionOption';
        case 'preset':
            return 'voicePresetOption';
        default:
            return 'voiceMemberOption';
    }
}
function configureVoiceSubcommand(command, action) {
    const descriptions = {
        name: 'voiceNameDescription',
        limit: 'voiceLimitDescription',
        privacy: 'voicePrivacyDescription',
        trust: 'voiceTrustDescription',
        untrust: 'voiceUntrustDescription',
        block: 'voiceBlockDescription',
        unblock: 'voiceUnblockDescription',
        kick: 'voiceKickDescription',
        claim: 'voiceClaimDescription',
        transfer: 'voiceTransferDescription',
        region: 'voiceRegionDescription',
        delete: 'voiceDeleteDescription',
        preset: 'voicePresetDescription'
    };
    command
        .setName(action)
        .setDescription((0, i18n_1.t)('en', descriptions[action]));
    if (action === 'name') {
        command.addStringOption((option) => option
            .setName('value')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true)
            .setMaxLength(100));
    }
    else if (action === 'limit') {
        command.addIntegerOption((option) => option
            .setName('value')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(99));
    }
    else if (action === 'privacy') {
        command.addStringOption((option) => option
            .setName('value')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true)
            .addChoices({ name: (0, i18n_1.t)('en', 'privacyPublic'), value: 'public' }, { name: (0, i18n_1.t)('en', 'privacyLocked'), value: 'locked' }, { name: (0, i18n_1.t)('en', 'privacyHidden'), value: 'hidden' }));
    }
    else if (action === 'region') {
        command.addStringOption((option) => option
            .setName('value')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true)
            .addChoices(...voiceRegions_1.voiceRegionOptions.map(({ value, label }) => ({
            name: (0, i18n_1.t)('en', label),
            value
        }))));
    }
    else if (action === 'preset') {
        command.addStringOption((option) => option
            .setName('value')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true)
            .addChoices({ name: (0, i18n_1.t)('en', 'presetDuo'), value: 'duo' }, { name: (0, i18n_1.t)('en', 'presetSquad'), value: 'squad' }, { name: (0, i18n_1.t)('en', 'presetUnlimited'), value: 'unlimited' }));
    }
    else if (action === 'trust' || action === 'untrust' || action === 'block' ||
        action === 'unblock' || action === 'kick' || action === 'transfer') {
        command.addUserOption((option) => option
            .setName('member')
            .setDescription((0, i18n_1.t)('en', optionDescriptionKey(action)))
            .setRequired(true));
    }
    return command;
}
exports.voiceCommand = voiceActions.reduce((builder, action) => {
    builder.addSubcommand((command) => configureVoiceSubcommand(command, action));
    return builder;
}, new discord_js_1.SlashCommandBuilder()
    .setName('voice')
    .setDescription((0, i18n_1.t)('en', 'voiceCommandDescription')));
async function resolveVoiceContext(interaction, database, action) {
    const guild = interaction.guild;
    if (!guild) {
        return { error: 'noVoiceChannel' };
    }
    const voiceState = guild.voiceStates?.cache.get(interaction.user.id);
    const cachedMember = voiceState?.member ?? guild.members.cache.get(interaction.user.id);
    const channelId = voiceState
        ? voiceState.channelId
        : cachedMember?.voice.channelId;
    if (!channelId) {
        return { error: 'noVoiceChannel' };
    }
    const member = cachedMember ?? (await guild.members.fetch(interaction.user.id));
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== discord_js_1.ChannelType.GuildVoice) {
        return { error: 'noVoiceChannel' };
    }
    const active = (0, voiceEngine_1.loadActiveTempChannel)(database.raw, channel.id, guild.id);
    const settings = (0, voiceEngine_1.loadGuildSettings)(database.raw, guild.id);
    if (!active || !settings) {
        return { error: 'notConfigured' };
    }
    if (action === 'claim') {
        if ((0, voiceEngine_1.isHumanVoiceOccupant)(guild, channel.id, active.owner_id)) {
            return { error: 'claimUnavailable' };
        }
    }
    else if (active.owner_id !== member.id) {
        return { error: 'ownerOnly' };
    }
    return {
        context: {
            guild,
            member,
            channel,
            active,
            settings,
            locale: settings.default_locale === 'ar' ? 'ar' : 'en'
        }
    };
}
async function replyError(interaction, locale, key) {
    if (interaction.deferred) {
        await interaction.editReply({ content: (0, i18n_1.t)(locale, key) });
    }
    else {
        await interaction.reply({ content: (0, i18n_1.t)(locale, key), ephemeral: true });
    }
}
async function executeVoiceCommand(interaction, database, engine) {
    const action = interaction.options.getSubcommand();
    const requestedLocale = interaction.guild
        ? (0, voiceEngine_1.loadGuildSettings)(database.raw, interaction.guild.id)?.default_locale === 'ar'
            ? 'ar'
            : 'en'
        : 'en';
    if (!voiceActions.includes(action)) {
        await replyError(interaction, requestedLocale, 'errorGeneric');
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const { context, error } = await resolveVoiceContext(interaction, database, action);
    if (!context) {
        await replyError(interaction, requestedLocale, error ?? 'errorGeneric');
        return;
    }
    const { guild, member, channel, active, settings, locale } = context;
    if (action === 'name' && settings.allow_rename !== 1) {
        await replyError(interaction, locale, 'renameDisabled');
        return;
    }
    let name;
    let limit;
    let target;
    let privacy;
    let region;
    if (action === 'name') {
        name = (0, voice_1.normalizeVoiceName)(interaction.options.getString('value', true));
        if (!name) {
            await replyError(interaction, locale, 'invalidName');
            return;
        }
    }
    else if (action === 'limit') {
        limit = interaction.options.getInteger('value', true);
        if (!(0, voice_1.isValidVoiceLimit)(limit)) {
            await replyError(interaction, locale, 'invalidLimit');
            return;
        }
    }
    else if (action === 'preset') {
        limit = (0, voice_1.getVoicePresetLimit)(interaction.options.getString('value', true));
        if (limit === undefined) {
            await replyError(interaction, locale, 'errorGeneric');
            return;
        }
    }
    else if (action === 'privacy') {
        const value = interaction.options.getString('value', true);
        if (value !== 'public' && value !== 'locked' && value !== 'hidden') {
            await replyError(interaction, locale, 'errorGeneric');
            return;
        }
        privacy = value;
    }
    else if (action === 'region') {
        region = interaction.options.getString('value', true);
        if (!(0, voiceRegions_1.isVoiceRegion)(region)) {
            await replyError(interaction, locale, 'errorGeneric');
            return;
        }
    }
    else if (action === 'trust' || action === 'untrust' || action === 'block' ||
        action === 'unblock' || action === 'kick' || action === 'transfer') {
        const targetUser = interaction.options.getUser('member', true);
        if (targetUser.id === member.id) {
            await replyError(interaction, locale, 'selfTarget');
            return;
        }
        if (targetUser.id === interaction.client.user?.id) {
            await replyError(interaction, locale, 'botTarget');
            return;
        }
        target =
            guild.members.cache.get(targetUser.id) ??
                (await guild.members.fetch(targetUser.id));
        if ((action === 'kick' || action === 'transfer') &&
            !(0, voiceEngine_1.isHumanVoiceOccupant)(guild, channel.id, target.id)) {
            await replyError(interaction, locale, 'targetNotInChannel');
            return;
        }
        if (action === 'transfer' && target.user.bot) {
            await replyError(interaction, locale, 'targetNotAllowed');
            return;
        }
    }
    if (action === 'name' && name) {
        const renamed = await engine.renameTemporaryChannel(channel, name, () => {
            (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, member.id, guild.id, active.creator_channel_id, {
                channel_name: name
            });
        }, active.owner_id);
        await interaction.editReply({
            content: (0, i18n_1.t)(locale, renamed ? 'nameSaved' : 'renameCooldown')
        });
        return;
    }
    if ((action === 'limit' || action === 'preset') && limit !== undefined) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
            await channel.setUserLimit(limit);
            (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, member.id, guild.id, active.creator_channel_id, {
                user_limit: limit
            });
        });
        await interaction.editReply({
            content: (0, i18n_1.t)(locale, action === 'preset' ? 'presetSaved' : 'limitSaved')
        });
        return;
    }
    if (action === 'privacy' && privacy) {
        await (0, voiceEngine_1.applyChannelPrivacy)(channel, settings, privacy, () => {
            (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, member.id, guild.id, active.creator_channel_id, {
                is_locked: Number(privacy === 'locked'),
                is_hidden: Number(privacy === 'hidden')
            });
        }, active.owner_id, { database, expectedOwnerId: active.owner_id });
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'privacySaved') });
        return;
    }
    if (action === 'region' && region) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, () => channel.edit({ rtcRegion: region === 'automatic' ? null : region }));
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'regionSaved') });
        return;
    }
    if (action === 'claim') {
        const claimed = await engine.claimTempChannelOwnership(channel, member.id);
        if (!claimed) {
            await replyError(interaction, locale, 'claimUnavailable');
            return;
        }
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'ownerClaimed') });
        return;
    }
    if (action === 'transfer' && target) {
        await (0, voiceEngine_1.transferTempChannelOwnership)(database, channel, active.owner_id, target.id, 'ownershipTransferred', true);
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'ownerTransferred') });
        return;
    }
    if (action === 'trust' && target) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
            await (0, voiceEngine_1.ensureBotChannelPermissions)(channel);
            await channel.permissionOverwrites.edit(target, { ViewChannel: true, Connect: true });
        });
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'trustSaved') });
        return;
    }
    if (action === 'untrust' && target) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, () => (0, voiceEngine_1.removeMemberTrust)(channel, target));
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'untrustSaved') });
        return;
    }
    if (action === 'block' && target) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
            await (0, voiceEngine_1.ensureBotChannelPermissions)(channel);
            await channel.permissionOverwrites.edit(target, { ViewChannel: false, Connect: false });
            if (target.voice.channelId === channel.id) {
                await target.voice.setChannel(null, 'Blocked from temporary voice channel');
            }
        });
        await (0, activityLogger_1.logGuildActivity)(database, guild, 'memberBlocked', {
            channelId: channel.id,
            actorId: member.id,
            memberId: target.id
        });
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'blockSaved') });
        return;
    }
    if (action === 'unblock' && target) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, () => (0, voiceEngine_1.removeMemberBlock)(channel, target));
        await (0, activityLogger_1.logGuildActivity)(database, guild, 'memberUnblocked', {
            channelId: channel.id,
            actorId: member.id,
            memberId: target.id
        });
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'unblockSaved') });
        return;
    }
    if (action === 'kick' && target) {
        await engine.withOwnedChannelMutation(channel, active.owner_id, () => target.voice.setChannel(null, 'Kicked from temporary voice channel'));
        await (0, activityLogger_1.logGuildActivity)(database, guild, 'memberKicked', {
            channelId: channel.id,
            actorId: member.id,
            memberId: target.id
        });
        await interaction.editReply({ content: (0, i18n_1.t)(locale, 'kicked') });
        return;
    }
    if (action === 'delete') {
        const deleted = await engine.deleteTempChannel(channel, false, member.id, active.owner_id);
        await interaction.editReply({
            content: (0, i18n_1.t)(locale, deleted ? 'deleted' : 'deleteFailed')
        });
        return;
    }
    await interaction.editReply({ content: (0, i18n_1.t)(locale, 'errorGeneric') });
}
