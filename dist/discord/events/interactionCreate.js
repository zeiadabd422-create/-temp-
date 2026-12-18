"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerInteractionCreate = registerInteractionCreate;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const voice_1 = require("../../core/voice");
const voiceRegions_1 = require("../../core/voiceRegions");
const logger_1 = require("../../core/logger");
const interfacePanel_1 = require("../components/interfacePanel");
const panel_1 = require("../commands/panel");
const creator_1 = require("../commands/creator");
const settings_1 = require("../commands/settings");
const setup_1 = require("../commands/setup");
const voiceEngine_1 = require("../../services/voiceEngine");
const activityLogger_1 = require("../../services/activityLogger");
function getLocale(locale) {
    return locale === 'ar' ? 'ar' : 'en';
}
function getInteractionLocale(interaction, database) {
    const guildId = interaction.guildId;
    if (!guildId) {
        return 'en';
    }
    return getLocale((0, voiceEngine_1.loadGuildSettings)(database.raw, guildId)?.default_locale ?? 'en');
}
async function resolveContext(interaction, database, requestedChannelId, claim = false) {
    const guild = interaction.guild;
    if (!guild) {
        return { error: 'noVoiceChannel' };
    }
    const voiceState = guild.voiceStates?.cache.get(interaction.user.id);
    const cachedMember = voiceState?.member ?? guild.members.cache.get(interaction.user.id);
    const channelId = voiceState
        ? voiceState.channelId
        : cachedMember?.voice.channelId;
    if (!channelId || (requestedChannelId && requestedChannelId !== channelId)) {
        return { error: 'noVoiceChannel' };
    }
    const member = cachedMember ?? (await guild.members.fetch(interaction.user.id));
    const channel = guild.channels.cache.get(channelId);
    if (!channel || channel.type !== discord_js_1.ChannelType.GuildVoice) {
        return { error: 'noVoiceChannel' };
    }
    const active = (0, voiceEngine_1.loadActiveTempChannel)(database.raw, channel.id, guild.id);
    if (!active) {
        return { error: 'notConfigured' };
    }
    const settings = (0, voiceEngine_1.loadGuildSettings)(database.raw, guild.id);
    if (!settings) {
        return { error: 'notConfigured' };
    }
    const locale = getLocale(settings.default_locale);
    if (claim) {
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
            locale
        }
    };
}
async function sendError(interaction, content) {
    if (interaction.deferred) {
        await interaction.editReply({ content, components: [] });
    }
    else if (interaction.replied) {
        await interaction.followUp({ content, ephemeral: true });
    }
    else {
        await interaction.reply({ content, ephemeral: true });
    }
}
async function sendSuccess(interaction, content) {
    if (interaction.deferred) {
        await interaction.editReply({ content });
    }
    else {
        await interaction.reply({ content, ephemeral: true });
    }
}
function localized(locale, key) {
    return (0, i18n_1.t)(locale, key);
}
function parseChannelId(customId) {
    return customId.split(':')[2];
}
function createTextModal(action, channelId, locale) {
    const isName = action === 'name';
    const input = new discord_js_1.TextInputBuilder()
        .setCustomId(isName ? 'channelName' : 'userLimit')
        .setLabel((0, i18n_1.t)(locale, isName ? 'modalNameLabel' : 'modalLimitLabel'))
        .setStyle(discord_js_1.TextInputStyle.Short)
        .setRequired(true)
        .setMaxLength(isName ? 100 : 2)
        .setPlaceholder((0, i18n_1.t)(locale, isName ? 'modalNamePlaceholder' : 'modalLimitPlaceholder'));
    if (!isName) {
        input.setMinLength(1);
    }
    return new discord_js_1.ModalBuilder()
        .setCustomId(`tv:${action}:${channelId}`)
        .setTitle((0, i18n_1.t)(locale, isName ? 'modalNameTitle' : 'modalLimitTitle'))
        .addComponents(new discord_js_1.ActionRowBuilder().addComponents(input));
}
async function handleButton(interaction, database, engine) {
    const [, action] = interaction.customId.split(':');
    if (!action) {
        return;
    }
    const allowedActions = new Set([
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
        'chat',
        'delete'
    ]);
    if (!allowedActions.has(action)) {
        await interaction.reply({
            content: (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'),
            ephemeral: true
        });
        return;
    }
    const isClaim = action === 'claim';
    const shouldDefer = action === 'claim' || action === 'chat' || action === 'delete';
    if (shouldDefer) {
        await interaction.deferReply({ ephemeral: true });
    }
    const { context, error } = await resolveContext(interaction, database, undefined, isClaim);
    if (!context) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
        return;
    }
    const { locale, channel, settings } = context;
    if (action === 'name' || action === 'limit') {
        if (action === 'name' && settings.allow_rename !== 1) {
            await interaction.reply({ content: localized(locale, 'renameDisabled'), ephemeral: true });
            return;
        }
        await interaction.showModal(createTextModal(action, channel.id, locale));
        return;
    }
    if (action === 'privacy') {
        await interaction.reply({
            content: localized(locale, 'selectPrivacy'),
            components: [(0, interfacePanel_1.createPrivacySelect)(channel.id, locale)],
            ephemeral: true
        });
        return;
    }
    if (action === 'trust' ||
        action === 'untrust' ||
        action === 'block' ||
        action === 'unblock' ||
        action === 'kick' ||
        action === 'transfer') {
        await interaction.reply({
            content: localized(locale, 'selectUser'),
            components: [(0, interfacePanel_1.createUserSelect)(action, channel.id, locale)],
            ephemeral: true
        });
        return;
    }
    if (action === 'region') {
        await interaction.reply({
            content: localized(locale, 'regionLabel'),
            components: [(0, interfacePanel_1.createRegionSelect)(channel.id, locale)],
            ephemeral: true
        });
        return;
    }
    if (action === 'claim') {
        const claimed = await engine.claimTempChannelOwnership(channel, context.member.id);
        if (!claimed) {
            await sendError(interaction, localized(locale, 'claimUnavailable'));
            return;
        }
        await sendSuccess(interaction, localized(locale, 'ownerClaimed'));
        return;
    }
    if (action === 'chat') {
        const enabled = await engine.toggleControlPanel(channel, settings, context.active.owner_id);
        await sendSuccess(interaction, localized(locale, enabled ? 'chatEnabled' : 'chatDisabled'));
        return;
    }
    if (action === 'delete') {
        const deleted = await engine.deleteTempChannel(channel, false, context.member.id, context.active.owner_id);
        if (!deleted) {
            throw new Error('The temporary channel could not be deleted.');
        }
        await sendSuccess(interaction, localized(locale, 'deleted'));
    }
}
async function handleModal(interaction, database, engine) {
    const [, action, channelId] = interaction.customId.split(':');
    if ((action !== 'name' && action !== 'limit') || !channelId) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const { context, error } = await resolveContext(interaction, database, channelId);
    if (!context) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
        return;
    }
    const { locale, channel, active, settings, member } = context;
    if (action === 'name') {
        const name = (0, voice_1.normalizeVoiceName)(interaction.fields.getTextInputValue('channelName'));
        if (!name) {
            await sendError(interaction, localized(locale, 'invalidName'));
            return;
        }
        if (settings.allow_rename !== 1) {
            await sendError(interaction, localized(locale, 'renameDisabled'));
            return;
        }
        const renamed = await engine.renameTemporaryChannel(channel, name, () => {
            (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, member.id, context.guild.id, active.creator_channel_id, {
                channel_name: name
            });
        }, active.owner_id);
        await sendSuccess(interaction, localized(locale, renamed ? 'nameSaved' : 'renameCooldown'));
        return;
    }
    const limitValue = (0, voice_1.normalizeArabicIndicDigits)(interaction.fields.getTextInputValue('userLimit').trim());
    if (!/^\d{1,2}$/.test(limitValue)) {
        await sendError(interaction, localized(locale, 'invalidLimit'));
        return;
    }
    const userLimit = Number(limitValue);
    if (userLimit < 0 || userLimit > 99) {
        await sendError(interaction, localized(locale, 'invalidLimit'));
        return;
    }
    await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
        await channel.setUserLimit(userLimit);
        (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, member.id, context.guild.id, active.creator_channel_id, {
            user_limit: userLimit
        });
    });
    await sendSuccess(interaction, localized(locale, 'limitSaved'));
}
async function handlePrivacySelection(interaction, database) {
    await interaction.deferReply({ ephemeral: true });
    const channelId = parseChannelId(interaction.customId);
    if (!channelId) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        return;
    }
    const { context, error } = await resolveContext(interaction, database, channelId);
    if (!context) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
        return;
    }
    const privacy = interaction.values[0];
    if (privacy !== 'public' && privacy !== 'locked' && privacy !== 'hidden') {
        await sendError(interaction, localized(context.locale, 'errorGeneric'));
        return;
    }
    await (0, voiceEngine_1.applyChannelPrivacy)(context.channel, context.settings, privacy, () => {
        const changes = {
            is_locked: Number(privacy === 'locked'),
            is_hidden: Number(privacy === 'hidden')
        };
        (0, voiceEngine_1.saveUserCreatorPreset)(database.raw, context.member.id, context.guild.id, context.active.creator_channel_id, changes);
    }, context.active.owner_id, { database, expectedOwnerId: context.active.owner_id });
    await sendSuccess(interaction, localized(context.locale, 'privacySaved'));
}
async function handleRegionSelection(interaction, database, engine) {
    await interaction.deferReply({ ephemeral: true });
    const channelId = parseChannelId(interaction.customId);
    if (!channelId) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        return;
    }
    const { context, error } = await resolveContext(interaction, database, channelId);
    if (!context) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
        return;
    }
    const region = interaction.values[0];
    if (!region || !(0, voiceRegions_1.isVoiceRegion)(region)) {
        await sendError(interaction, localized(context.locale, 'errorGeneric'));
        return;
    }
    await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () => context.channel.edit({ rtcRegion: region === 'automatic' ? null : region }));
    await sendSuccess(interaction, localized(context.locale, 'regionSaved'));
}
async function handleUserSelection(interaction, database, engine) {
    const [, action, channelId] = interaction.customId.split(':');
    if (!channelId) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        return;
    }
    const validActions = new Set(['trust', 'untrust', 'block', 'unblock', 'kick', 'transfer']);
    if (!action || !validActions.has(action)) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        return;
    }
    await interaction.deferReply({ ephemeral: true });
    const { context, error } = await resolveContext(interaction, database, channelId);
    if (!context) {
        await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
        return;
    }
    const targetId = interaction.values[0];
    if (!targetId) {
        await sendError(interaction, localized(context.locale, 'errorGeneric'));
        return;
    }
    if (targetId === context.member.id) {
        await sendError(interaction, localized(context.locale, 'selfTarget'));
        return;
    }
    if (targetId === interaction.client.user?.id) {
        await sendError(interaction, localized(context.locale, 'botTarget'));
        return;
    }
    const isInChannel = (0, voiceEngine_1.isHumanVoiceOccupant)(context.guild, context.channel.id, targetId);
    if ((action === 'kick' || action === 'transfer') && !isInChannel) {
        await sendError(interaction, localized(context.locale, 'targetNotInChannel'));
        return;
    }
    const target = await context.guild.members.fetch(targetId);
    if (action === 'transfer' && target.user.bot) {
        await sendError(interaction, localized(context.locale, 'targetNotAllowed'));
        return;
    }
    switch (action) {
        case 'trust':
            await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, async () => {
                await (0, voiceEngine_1.ensureBotChannelPermissions)(context.channel);
                await context.channel.permissionOverwrites.edit(target, {
                    ViewChannel: true,
                    Connect: true
                });
            });
            await sendSuccess(interaction, localized(context.locale, 'trustSaved'));
            return;
        case 'untrust':
            await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () => (0, voiceEngine_1.removeMemberTrust)(context.channel, target));
            await sendSuccess(interaction, localized(context.locale, 'untrustSaved'));
            return;
        case 'block':
            await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, async () => {
                await (0, voiceEngine_1.ensureBotChannelPermissions)(context.channel);
                await context.channel.permissionOverwrites.edit(target, {
                    ViewChannel: false,
                    Connect: false
                });
                if (target.voice.channelId === context.channel.id) {
                    await target.voice.setChannel(null, 'Blocked from temporary voice channel');
                }
            });
            await (0, activityLogger_1.logGuildActivity)(database, context.guild, 'memberBlocked', {
                channelId: context.channel.id,
                actorId: context.member.id,
                memberId: target.id
            });
            await sendSuccess(interaction, localized(context.locale, 'blockSaved'));
            return;
        case 'unblock':
            await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () => (0, voiceEngine_1.removeMemberBlock)(context.channel, target));
            await (0, activityLogger_1.logGuildActivity)(database, context.guild, 'memberUnblocked', {
                channelId: context.channel.id,
                actorId: context.member.id,
                memberId: target.id
            });
            await sendSuccess(interaction, localized(context.locale, 'unblockSaved'));
            return;
        case 'kick':
            await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () => target.voice.setChannel(null, 'Kicked from temporary voice channel'));
            await (0, activityLogger_1.logGuildActivity)(database, context.guild, 'memberKicked', {
                channelId: context.channel.id,
                actorId: context.member.id,
                memberId: target.id
            });
            await sendSuccess(interaction, localized(context.locale, 'kicked'));
            return;
        case 'transfer':
            await (0, voiceEngine_1.transferTempChannelOwnership)(database, context.channel, context.active.owner_id, target.id, 'ownershipTransferred', true);
            await sendSuccess(interaction, localized(context.locale, 'ownerTransferred'));
            return;
        default:
            return;
    }
}
async function dispatchInteraction(interaction, database, engine, log) {
    if (interaction.isChatInputCommand()) {
        if (interaction.commandName === 'setup') {
            await (0, setup_1.executeSetupCommand)(interaction, database, log);
        }
        else if (interaction.commandName === 'panel') {
            await (0, panel_1.executePanelCommand)(interaction, database);
        }
        else if (interaction.commandName === 'settings') {
            await (0, settings_1.executeSettingsCommand)(interaction, database);
        }
        else if (interaction.commandName === 'creator') {
            await (0, creator_1.executeCreatorCommand)(interaction, database, log);
        }
        else {
            await interaction.reply({
                content: (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'),
                ephemeral: true
            });
        }
        return;
    }
    if (interaction.isButton()) {
        if (interaction.customId.startsWith('tv:')) {
            await handleButton(interaction, database, engine);
        }
    }
    else if (interaction.isModalSubmit()) {
        if (interaction.customId.startsWith('tv:')) {
            await handleModal(interaction, database, engine);
        }
    }
    else if (interaction.isStringSelectMenu()) {
        if (interaction.customId.startsWith('tv:privacy:')) {
            await handlePrivacySelection(interaction, database);
        }
        else if (interaction.customId.startsWith('tv:region:')) {
            await handleRegionSelection(interaction, database, engine);
        }
        else if (interaction.customId.startsWith('tv:')) {
            await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
        }
    }
    else if (interaction.isUserSelectMenu()) {
        if (interaction.customId.startsWith('tv:')) {
            await handleUserSelection(interaction, database, engine);
        }
    }
}
function registerInteractionCreate(client, database, engine, log = logger_1.logger) {
    let stopping = false;
    const pendingTasks = new Set();
    const onInteractionCreate = (interaction) => {
        if (stopping) {
            return;
        }
        const task = dispatchInteraction(interaction, database, engine, log).catch(async (error) => {
            log.error('Interaction handling failed.', {
                interactionId: interaction.id,
                guildId: interaction.guildId,
                error
            });
            if (interaction.isRepliable()) {
                try {
                    await sendError(interaction, (0, i18n_1.t)(getInteractionLocale(interaction, database), 'errorGeneric'));
                }
                catch (replyError) {
                    log.error('Failed to send an interaction error response.', {
                        interactionId: interaction.id,
                        error: replyError
                    });
                }
            }
        });
        pendingTasks.add(task);
        void task.then(() => pendingTasks.delete(task), () => pendingTasks.delete(task));
    };
    client.on(discord_js_1.Events.InteractionCreate, onInteractionCreate);
    return async () => {
        stopping = true;
        client.off(discord_js_1.Events.InteractionCreate, onInteractionCreate);
        await Promise.all([...pendingTasks]);
    };
}
