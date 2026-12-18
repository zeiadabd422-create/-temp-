"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VoiceEngine = exports.ChannelDeletionLocks = exports.BOT_PERMISSION_REPAIR_BACKOFF_MS = exports.OWNER_CLAIM_GRACE_MS = exports.MAX_CONSECUTIVE_CHANNEL_DELETE_FAILURES = exports.TEMP_CHANNEL_CREATION_GRACE_MS = exports.MAX_ACTIVE_TEMP_CHANNELS_PER_GUILD = void 0;
exports.withChannelMutation = withChannelMutation;
exports.formatChannelName = formatChannelName;
exports.shouldDeleteEmptyChannel = shouldDeleteEmptyChannel;
exports.countHumanVoiceOccupants = countHumanVoiceOccupants;
exports.isHumanVoiceOccupant = isHumanVoiceOccupant;
exports.isWithinCreationGraceWindow = isWithinCreationGraceWindow;
exports.ensureBotChannelPermissions = ensureBotChannelPermissions;
exports.loadUserCreatorPreset = loadUserCreatorPreset;
exports.loadGuildSettings = loadGuildSettings;
exports.removeMemberTrust = removeMemberTrust;
exports.removeMemberBlock = removeMemberBlock;
exports.loadActiveTempChannel = loadActiveTempChannel;
exports.saveUserCreatorPreset = saveUserCreatorPreset;
exports.applyChannelPrivacy = applyChannelPrivacy;
exports.grantOwnerPermissions = grantOwnerPermissions;
exports.revokeOwnerPermissions = revokeOwnerPermissions;
exports.syncOwnerOverwrites = syncOwnerOverwrites;
exports.transferTempChannelOwnership = transferTempChannelOwnership;
const discord_js_1 = require("discord.js");
const logger_1 = require("../core/logger");
const voice_1 = require("../core/voice");
const interfacePanel_1 = require("../discord/components/interfacePanel");
const activityLogger_1 = require("./activityLogger");
exports.MAX_ACTIVE_TEMP_CHANNELS_PER_GUILD = 50;
const userCreationCooldownMs = 4_000;
const renameWindowMs = 10 * 60 * 1_000;
const maxRenamesPerWindow = 2;
const maxChannelsPerCategory = 50;
exports.TEMP_CHANNEL_CREATION_GRACE_MS = 30_000;
exports.MAX_CONSECUTIVE_CHANNEL_DELETE_FAILURES = 3;
exports.OWNER_CLAIM_GRACE_MS = 5_000;
exports.BOT_PERMISSION_REPAIR_BACKOFF_MS = 60_000;
class ChannelMutationQueue {
    tails = new Map();
    run(channelId, action) {
        const previous = this.tails.get(channelId) ?? Promise.resolve();
        let release;
        const current = new Promise((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => current);
        this.tails.set(channelId, tail);
        return previous.then(action).finally(() => {
            release();
            if (this.tails.get(channelId) === tail) {
                this.tails.delete(channelId);
            }
        });
    }
}
const channelMutationQueue = new ChannelMutationQueue();
const guildCreationQueue = new ChannelMutationQueue();
const botPermissionRepairRetryAfter = new Map();
const repairedBotPermissionChannels = new WeakSet();
function withChannelMutation(channelId, action) {
    return channelMutationQueue.run(channelId, action);
}
function categoryOverwriteLayers(category, shouldSync) {
    const layers = new Map();
    if (!shouldSync || !category) {
        return layers;
    }
    for (const overwrite of category.permissionOverwrites.cache.values()) {
        layers.set(overwrite.id, {
            id: overwrite.id,
            type: overwrite.type,
            allow: overwrite.allow.bitfield,
            deny: overwrite.deny.bitfield
        });
    }
    return layers;
}
function applyPermissionLayer(layers, id, type, permissions) {
    const layer = layers.get(id) ?? { id, type, allow: 0n, deny: 0n };
    for (const [name, value] of Object.entries(permissions)) {
        if (value === null) {
            const flag = discord_js_1.PermissionFlagsBits[name];
            layer.allow &= ~flag;
            layer.deny &= ~flag;
            continue;
        }
        const flag = discord_js_1.PermissionFlagsBits[name];
        layer.allow &= ~flag;
        layer.deny &= ~flag;
        if (value) {
            layer.allow |= flag;
        }
        else {
            layer.deny |= flag;
        }
    }
    layers.set(id, layer);
}
function buildInitialPermissionOverwrites(guild, ownerId, botId, parent, settings, privacy) {
    const everyoneId = guild.roles.everyone.id;
    const layers = categoryOverwriteLayers(parent, settings.sync_category_perms === 1);
    if (!layers.has(everyoneId)) {
        layers.set(everyoneId, {
            id: everyoneId,
            type: discord_js_1.OverwriteType.Role,
            allow: 0n,
            deny: 0n
        });
    }
    const hasAccessRole = settings.access_role_id !== null;
    if (privacy === 'locked') {
        applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
            ...(hasAccessRole ? { ViewChannel: false } : {}),
            Connect: false
        });
    }
    else if (privacy === 'hidden' || hasAccessRole) {
        applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
            ViewChannel: false,
            Connect: false
        });
    }
    if (settings.access_role_id) {
        applyPermissionLayer(layers, settings.access_role_id, discord_js_1.OverwriteType.Role, {
            ViewChannel: privacy === 'hidden' ? false : true,
            Connect: privacy === 'public' ? true : false
        });
    }
    applyPermissionLayer(layers, ownerId, discord_js_1.OverwriteType.Member, {
        ViewChannel: true,
        Connect: true,
        SendMessages: true,
        ReadMessageHistory: true
    });
    applyPermissionLayer(layers, botId, discord_js_1.OverwriteType.Member, {
        ViewChannel: true,
        Connect: true,
        ManageChannels: true,
        MoveMembers: true,
        SendMessages: true,
        ReadMessageHistory: true,
        EmbedLinks: true
    });
    return [...layers.values()].map(({ id, type, allow, deny }) => ({
        id,
        type,
        allow,
        deny
    }));
}
function formatChannelName(template, values) {
    return template.replace(/\{(user|username|tag|count)\}/g, (_placeholder, key) => String(values[key]));
}
function shouldDeleteEmptyChannel(isTracked, memberCount) {
    return isTracked && memberCount === 0;
}
function countHumanVoiceOccupants(guild, channelId) {
    let count = 0;
    for (const state of guild.voiceStates.cache.values()) {
        const member = state.member ?? guild.members.cache.get(state.id);
        if (state.channelId === channelId && member?.user.bot !== true) {
            count += 1;
        }
    }
    return count;
}
function isHumanVoiceOccupant(guild, channelId, userId) {
    const state = guild.voiceStates?.cache.get(userId);
    const member = state?.member ?? guild.members.cache.get(userId);
    return state?.channelId === channelId && member?.user.bot !== true;
}
function isWithinCreationGraceWindow(createdAtUtc, now = Date.now()) {
    const createdAt = Date.parse(createdAtUtc);
    return Number.isFinite(createdAt) && now - createdAt < exports.TEMP_CHANNEL_CREATION_GRACE_MS;
}
async function ensureBotChannelPermissions(channel) {
    const botId = channel.client.user?.id;
    if (!botId) {
        throw new Error('Discord client user is unavailable while updating a temporary channel.');
    }
    const required = [
        discord_js_1.PermissionFlagsBits.ViewChannel,
        discord_js_1.PermissionFlagsBits.Connect,
        discord_js_1.PermissionFlagsBits.ManageChannels,
        discord_js_1.PermissionFlagsBits.MoveMembers
    ];
    const current = channel.permissionOverwrites.cache.get(botId);
    if (current && required.every((permission) => current.allow.has(permission))) {
        botPermissionRepairRetryAfter.delete(channel.id);
        return;
    }
    if (!current && repairedBotPermissionChannels.has(channel)) {
        return;
    }
    const retryAfter = botPermissionRepairRetryAfter.get(channel.id) ?? 0;
    if (retryAfter > Date.now()) {
        throw new Error('Bot channel permission repair is temporarily backed off.');
    }
    const botMember = channel.guild?.members?.me;
    if (botMember &&
        typeof channel.permissionsFor === 'function' &&
        !channel.permissionsFor(botMember)?.has(discord_js_1.PermissionFlagsBits.ManageChannels)) {
        botPermissionRepairRetryAfter.set(channel.id, Date.now() + exports.BOT_PERMISSION_REPAIR_BACKOFF_MS);
        logger_1.logger.warn('Skipped bot permission repair because ManageChannels is unavailable.', {
            channelId: channel.id,
            guildId: channel.guild?.id
        });
        throw new Error('The bot cannot repair this channel without ManageChannels permission.');
    }
    try {
        await channel.permissionOverwrites.edit(botId, {
            ViewChannel: true,
            Connect: true,
            ManageChannels: true,
            MoveMembers: true
        });
        repairedBotPermissionChannels.add(channel);
        botPermissionRepairRetryAfter.delete(channel.id);
    }
    catch (error) {
        botPermissionRepairRetryAfter.set(channel.id, Date.now() + exports.BOT_PERMISSION_REPAIR_BACKOFF_MS);
        logger_1.logger.warn('Bot channel permission repair failed; retrying after backoff.', {
            channelId: channel.id,
            guildId: channel.guild?.id,
            error
        });
        throw error;
    }
}
class ChannelDeletionLocks {
    lockedChannels = new Set();
    async run(channelId, action) {
        if (this.lockedChannels.has(channelId)) {
            return false;
        }
        this.lockedChannels.add(channelId);
        try {
            return await action();
        }
        finally {
            this.lockedChannels.delete(channelId);
        }
    }
}
exports.ChannelDeletionLocks = ChannelDeletionLocks;
function loadUserCreatorPreset(database, userId, guildId, creatorChannelId) {
    return database
        .prepare(`SELECT user_id, guild_id, creator_channel_id, channel_name, user_limit,
              is_locked, is_hidden, updated_at_utc
       FROM user_creator_presets
       WHERE user_id = ? AND guild_id = ? AND creator_channel_id = ?`)
        .get(userId, guildId, creatorChannelId);
}
function loadGuildSettings(database, guildId) {
    return database
        .prepare('SELECT * FROM guild_settings WHERE guild_id = ?')
        .get(guildId);
}
async function removeMemberTrust(channel, member) {
    await ensureBotChannelPermissions(channel);
    const overwrite = channel.permissionOverwrites.cache.get(member.id);
    if (!overwrite) {
        return;
    }
    await channel.permissionOverwrites.edit(member, {
        ViewChannel: overwrite.deny.has(discord_js_1.PermissionFlagsBits.ViewChannel) ? false : null,
        Connect: overwrite.deny.has(discord_js_1.PermissionFlagsBits.Connect) ? false : null
    });
}
async function removeMemberBlock(channel, member) {
    await ensureBotChannelPermissions(channel);
    const overwrite = channel.permissionOverwrites.cache.get(member.id);
    if (!overwrite) {
        return;
    }
    await channel.permissionOverwrites.edit(member, {
        ViewChannel: overwrite.allow.has(discord_js_1.PermissionFlagsBits.ViewChannel) ? true : null,
        Connect: overwrite.allow.has(discord_js_1.PermissionFlagsBits.Connect) ? true : null
    });
}
function loadActiveTempChannel(database, channelId, guildId) {
    if (guildId) {
        return database
            .prepare('SELECT * FROM active_temp_channels WHERE channel_id = ? AND guild_id = ?')
            .get(channelId, guildId);
    }
    return database
        .prepare('SELECT * FROM active_temp_channels WHERE channel_id = ?')
        .get(channelId);
}
function saveUserCreatorPreset(database, userId, guildId, creatorChannelId, changes) {
    const normalizedChanges = { ...changes };
    if (normalizedChanges.channel_name !== undefined && normalizedChanges.channel_name !== null) {
        const channelName = (0, voice_1.normalizeVoiceName)(normalizedChanges.channel_name);
        if (!channelName) {
            throw new Error('Preset channel name must contain 1 to 100 characters.');
        }
        normalizedChanges.channel_name = channelName;
    }
    const existing = loadUserCreatorPreset(database, userId, guildId, creatorChannelId);
    const updatedAt = new Date().toISOString();
    const next = {
        channel_name: normalizedChanges.channel_name ?? existing?.channel_name ?? null,
        user_limit: normalizedChanges.user_limit ?? existing?.user_limit ?? null,
        is_locked: normalizedChanges.is_locked ?? existing?.is_locked ?? 0,
        is_hidden: normalizedChanges.is_hidden ?? existing?.is_hidden ?? 0
    };
    database
        .prepare(`INSERT INTO user_creator_presets
        (user_id, guild_id, creator_channel_id, channel_name, user_limit, is_locked, is_hidden, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, guild_id, creator_channel_id) DO UPDATE SET
         channel_name = excluded.channel_name,
         user_limit = excluded.user_limit,
         is_locked = excluded.is_locked,
         is_hidden = excluded.is_hidden,
         updated_at_utc = excluded.updated_at_utc`)
        .run(userId, guildId, creatorChannelId, next.channel_name, next.user_limit, next.is_locked, next.is_hidden, updatedAt);
}
async function applyChannelPrivacy(channel, settings, privacy, onApplied, ownerId, mutationGuard) {
    await withChannelMutation(channel.id, async () => {
        if (mutationGuard) {
            const active = loadActiveTempChannel(mutationGuard.database.raw, channel.id, channel.guild.id);
            if (!active || active.owner_id !== mutationGuard.expectedOwnerId) {
                throw new Error('Temporary channel ownership changed concurrently.');
            }
        }
        const everyoneId = channel.guild.roles.everyone.id;
        let accessRoleId = settings.access_role_id;
        const clearConfiguredAccessRole = (roleId) => {
            if (!mutationGuard) {
                throw new Error('Database access is required to clear an invalid voice access role.');
            }
            mutationGuard.database.updateGuildConfiguration(channel.guild.id, {
                access_role_id: null
            });
            logger_1.logger.warn('Cleared an invalid temporary voice access role.', {
                guildId: channel.guild.id,
                roleId
            });
        };
        if (accessRoleId) {
            let accessRole = channel.guild.roles.cache.get(accessRoleId) ?? null;
            try {
                accessRole ??= await channel.guild.roles.fetch(accessRoleId);
            }
            catch (error) {
                if (!hasDiscordErrorCode(error, 10011)) {
                    throw error;
                }
                accessRole = null;
            }
            if (!accessRole || accessRole.id === channel.guild.id || accessRole.managed) {
                const invalidRoleId = accessRoleId;
                clearConfiguredAccessRole(invalidRoleId);
                accessRoleId = null;
            }
        }
        const botId = channel.client.user?.id;
        if (!botId) {
            throw new Error('Discord client user is unavailable while updating a temporary channel.');
        }
        await ensureBotChannelPermissions(channel);
        const buildOverwrites = (roleId) => {
            const layers = categoryOverwriteLayers(channel.parent?.type === discord_js_1.ChannelType.GuildCategory ? channel.parent : null, settings.sync_category_perms === 1);
            const hasCategoryEveryoneOverwrite = layers.has(everyoneId);
            for (const current of channel.permissionOverwrites.cache.values()) {
                if (!layers.has(current.id)) {
                    layers.set(current.id, {
                        id: current.id,
                        type: current.type,
                        allow: current.allow.bitfield,
                        deny: current.deny.bitfield
                    });
                }
            }
            if (!layers.has(everyoneId)) {
                layers.set(everyoneId, {
                    id: everyoneId,
                    type: discord_js_1.OverwriteType.Role,
                    allow: 0n,
                    deny: 0n
                });
            }
            if (roleId && !layers.has(roleId)) {
                layers.set(roleId, {
                    id: roleId,
                    type: discord_js_1.OverwriteType.Role,
                    allow: 0n,
                    deny: 0n
                });
            }
            if (privacy === 'public') {
                if (roleId) {
                    applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
                        ViewChannel: false,
                        Connect: false
                    });
                }
                else if (settings.sync_category_perms !== 1 ||
                    !hasCategoryEveryoneOverwrite) {
                    applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
                        ViewChannel: null,
                        Connect: null
                    });
                }
            }
            else if (privacy === 'locked') {
                applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
                    ...(roleId ? { ViewChannel: false } : {}),
                    Connect: false
                });
            }
            else if (privacy === 'hidden') {
                applyPermissionLayer(layers, everyoneId, discord_js_1.OverwriteType.Role, {
                    ViewChannel: false,
                    Connect: false
                });
            }
            if (roleId) {
                applyPermissionLayer(layers, roleId, discord_js_1.OverwriteType.Role, {
                    ViewChannel: privacy === 'hidden' ? false : true,
                    Connect: privacy === 'public'
                });
            }
            if (ownerId) {
                applyPermissionLayer(layers, ownerId, discord_js_1.OverwriteType.Member, {
                    ViewChannel: true,
                    Connect: true,
                    SendMessages: true,
                    ReadMessageHistory: true
                });
            }
            applyPermissionLayer(layers, botId, discord_js_1.OverwriteType.Member, {
                ViewChannel: true,
                Connect: true,
                ManageChannels: true,
                MoveMembers: true,
                SendMessages: true,
                ReadMessageHistory: true,
                EmbedLinks: true
            });
            return [...layers.values()];
        };
        try {
            await channel.permissionOverwrites.set(buildOverwrites(accessRoleId));
        }
        catch (error) {
            if (!accessRoleId || !hasDiscordErrorCode(error, 10011)) {
                throw error;
            }
            const invalidRoleId = accessRoleId;
            clearConfiguredAccessRole(invalidRoleId);
            accessRoleId = null;
            await channel.permissionOverwrites.set(buildOverwrites(accessRoleId));
        }
        onApplied?.();
    });
}
class VoiceEngine {
    database;
    log;
    creatingMembers = new Set();
    creationCooldowns = new Map();
    renameHistory = new Map();
    deletionFailures = new Map();
    ownerAbsentSince = new Map();
    activeJoins = new Map();
    pendingDeletions = new Map();
    deletionEpochs = new Map();
    backgroundTasks = new Set();
    constructor(database, log = logger_1.logger) {
        this.database = database;
        this.log = log;
    }
    withChannelMutation(channelId, action) {
        return withChannelMutation(channelId, action);
    }
    withOwnedChannelMutation(channel, expectedOwnerId, action) {
        return this.withChannelMutation(channel.id, async () => {
            const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
            if (!active || active.owner_id !== expectedOwnerId) {
                throw new Error('Temporary channel ownership changed concurrently.');
            }
            return action();
        });
    }
    async renameTemporaryChannel(channel, name, onRenamed, expectedOwnerId) {
        return this.withChannelMutation(channel.id, async () => {
            if (expectedOwnerId) {
                const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
                if (!active || active.owner_id !== expectedOwnerId) {
                    throw new Error('Temporary channel ownership changed concurrently.');
                }
            }
            const now = Date.now();
            const recentRenames = (this.renameHistory.get(channel.id) ?? [])
                .filter((timestamp) => now - timestamp < renameWindowMs);
            if (recentRenames.length >= maxRenamesPerWindow) {
                this.renameHistory.set(channel.id, recentRenames);
                return false;
            }
            await channel.setName(name);
            recentRenames.push(Date.now());
            this.renameHistory.set(channel.id, recentRenames);
            onRenamed?.();
            return true;
        });
    }
    forgetDeletedChannel(channelId) {
        this.renameHistory.delete(channelId);
        this.deletionFailures.delete(channelId);
        this.ownerAbsentSince.delete(channelId);
        this.activeJoins.delete(channelId);
        this.pendingDeletions.delete(channelId);
        this.deletionEpochs.delete(channelId);
        botPermissionRepairRetryAfter.delete(channelId);
    }
    async handleVoiceStateUpdate(oldState, newState) {
        const isHumanJoin = newState.channelId !== null &&
            newState.channelId !== oldState.channelId &&
            newState.channel?.type === discord_js_1.ChannelType.GuildVoice &&
            newState.member !== null &&
            !newState.member.user.bot;
        const isTrackedTemporaryJoin = isHumanJoin &&
            newState.channelId !== null &&
            Boolean(loadActiveTempChannel(this.database.raw, newState.channelId, newState.guild.id));
        if (isTrackedTemporaryJoin && newState.channelId) {
            this.activeJoins.set(newState.channelId, (this.activeJoins.get(newState.channelId) ?? 0) + 1);
            this.deletionEpochs.set(newState.channelId, (this.deletionEpochs.get(newState.channelId) ?? 0) + 1);
        }
        try {
            if (oldState.channelId &&
                oldState.channelId !== newState.channelId &&
                oldState.channel?.type === discord_js_1.ChannelType.GuildVoice) {
                await this.deleteIfEmpty(oldState.channel.id, oldState.guild, oldState.channel);
                const previousChannel = loadActiveTempChannel(this.database.raw, oldState.channel.id, oldState.guild.id);
                if (previousChannel?.owner_id === oldState.id) {
                    this.ownerAbsentSince.set(oldState.channel.id, Date.now());
                }
            }
            if (newState.channelId &&
                newState.channel?.type === discord_js_1.ChannelType.GuildVoice &&
                newState.member &&
                !newState.member.user.bot) {
                const active = loadActiveTempChannel(this.database.raw, newState.channelId, newState.guild.id);
                if (active?.owner_id === newState.id) {
                    this.ownerAbsentSince.delete(newState.channelId);
                }
                if (newState.channelId === oldState.channelId) {
                    return;
                }
                await this.createTemporaryChannel(newState.member, newState.channel);
            }
        }
        finally {
            if (isTrackedTemporaryJoin && newState.channelId) {
                const remaining = (this.activeJoins.get(newState.channelId) ?? 1) - 1;
                if (remaining > 0) {
                    this.activeJoins.set(newState.channelId, remaining);
                }
                else {
                    this.activeJoins.delete(newState.channelId);
                }
            }
        }
    }
    async claimTempChannelOwnership(channel, claimantId) {
        const previousOwnerId = await this.withChannelMutation(channel.id, async () => {
            const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
            if (!active) {
                return null;
            }
            if (isHumanVoiceOccupant(channel.guild, channel.id, active.owner_id)) {
                this.ownerAbsentSince.delete(channel.id);
                return null;
            }
            const now = Date.now();
            const absentSince = this.ownerAbsentSince.get(channel.id);
            if (absentSince === undefined) {
                this.ownerAbsentSince.set(channel.id, now);
                return null;
            }
            if (now - absentSince < exports.OWNER_CLAIM_GRACE_MS) {
                return null;
            }
            await transferTempChannelOwnershipUnlocked(this.database, channel, active.owner_id, claimantId, () => !isHumanVoiceOccupant(channel.guild, channel.id, active.owner_id) &&
                isHumanVoiceOccupant(channel.guild, channel.id, claimantId) &&
                Date.now() - (this.ownerAbsentSince.get(channel.id) ?? Date.now()) >=
                    exports.OWNER_CLAIM_GRACE_MS);
            this.ownerAbsentSince.delete(channel.id);
            return active.owner_id;
        });
        if (!previousOwnerId) {
            return false;
        }
        await (0, activityLogger_1.logGuildActivity)(this.database, channel.guild, 'ownershipClaimed', {
            channelId: channel.id,
            actorId: claimantId,
            ownerId: previousOwnerId
        }, this.log);
        return true;
    }
    async serveExistingCreatorOccupants(guilds) {
        const records = this.database.raw
            .prepare('SELECT guild_id, channel_id FROM creator_channels')
            .all();
        const creatorChannelsByGuild = new Map();
        for (const record of records) {
            const channelIds = creatorChannelsByGuild.get(record.guild_id) ?? new Set();
            channelIds.add(record.channel_id);
            creatorChannelsByGuild.set(record.guild_id, channelIds);
        }
        for (const guild of guilds) {
            if (!guild.available) {
                continue;
            }
            const creatorChannelIds = creatorChannelsByGuild.get(guild.id);
            if (!creatorChannelIds?.size) {
                continue;
            }
            for (const state of guild.voiceStates.cache.values()) {
                const channelId = state.channelId;
                if (!channelId || !creatorChannelIds.has(channelId)) {
                    continue;
                }
                let channel = guild.channels.cache.get(channelId);
                if (!channel) {
                    try {
                        channel = await guild.channels.fetch(channelId) ?? undefined;
                    }
                    catch (error) {
                        this.log.warn('Could not fetch a configured creator channel during reconciliation.', {
                            guildId: guild.id,
                            channelId,
                            error
                        });
                        continue;
                    }
                }
                if (!channel || channel.type !== discord_js_1.ChannelType.GuildVoice) {
                    continue;
                }
                let member = state.member ?? guild.members.cache.get(state.id);
                if (!member) {
                    try {
                        member = await guild.members.fetch(state.id);
                    }
                    catch (error) {
                        this.log.warn('Could not resolve a creator-channel occupant during reconciliation.', {
                            guildId: guild.id,
                            channelId,
                            userId: state.id,
                            error
                        });
                        continue;
                    }
                }
                if (!member.user.bot) {
                    await this.createTemporaryChannel(member, channel);
                }
            }
        }
    }
    async reconcileOnReady(guilds) {
        const guildList = [...guilds];
        this.purgeRecordsForDepartedGuilds(new Set(guildList.map(({ id }) => id)));
        const records = this.database.raw
            .prepare('SELECT * FROM active_temp_channels')
            .all();
        const guildById = new Map(guildList.map((guild) => [guild.id, guild]));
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
                    }
                    catch (error) {
                        if (hasDiscordErrorCode(error, 10003)) {
                            this.removeActiveRecord(record.channel_id);
                        }
                        else {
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
                if (channel.type !== discord_js_1.ChannelType.GuildVoice) {
                    this.log.warn('Tracked temporary channel is not a voice channel.', {
                        channelId: record.channel_id,
                        guildId: record.guild_id
                    });
                    continue;
                }
                if (!isWithinCreationGraceWindow(record.created_at_utc) &&
                    shouldDeleteEmptyChannel(true, countHumanVoiceOccupants(guild, channel.id))) {
                    await this.deleteTempChannel(channel, true);
                }
            }
            catch (error) {
                this.log.error('Failed to reconcile a temporary voice channel.', {
                    channelId: record.channel_id,
                    guildId: record.guild_id,
                    error
                });
            }
        }
    }
    purgeRecordsForDepartedGuilds(presentGuildIds) {
        const records = this.database.raw
            .prepare(`SELECT guild_id FROM active_temp_channels
         UNION SELECT guild_id FROM creator_channels
         UNION SELECT guild_id FROM user_creator_presets
         UNION SELECT guild_id FROM guild_settings`)
            .all();
        const departedGuildIds = records
            .map(({ guild_id }) => guild_id)
            .filter((guildId) => !presentGuildIds.has(guildId));
        if (departedGuildIds.length === 0) {
            return;
        }
        const activeRecords = this.database.raw
            .prepare(`SELECT channel_id FROM active_temp_channels
         WHERE guild_id IN (${departedGuildIds.map(() => '?').join(', ')})`)
            .all(...departedGuildIds);
        const purge = this.database.raw.transaction((guildIds) => {
            for (const guildId of guildIds) {
                this.database.raw.prepare('DELETE FROM active_temp_channels WHERE guild_id = ?').run(guildId);
                this.database.raw.prepare('DELETE FROM user_creator_presets WHERE guild_id = ?').run(guildId);
                this.database.raw.prepare('DELETE FROM creator_channels WHERE guild_id = ?').run(guildId);
                this.database.raw.prepare('DELETE FROM guild_settings WHERE guild_id = ?').run(guildId);
            }
        });
        purge(departedGuildIds);
        for (const { channel_id: channelId } of activeRecords) {
            this.forgetDeletedChannel(channelId);
        }
        this.log.info('Purged database records for departed guilds.', {
            guildCount: departedGuildIds.length
        });
    }
    async waitForIdle() {
        while (this.backgroundTasks.size > 0) {
            await Promise.all([...this.backgroundTasks]);
        }
    }
    async deleteTempChannel(channel, requireEmpty = false, actorId, expectedOwnerId) {
        return this.withChannelMutation(channel.id, async () => {
            const activeChannel = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
            if (!activeChannel ||
                (expectedOwnerId !== undefined && activeChannel.owner_id !== expectedOwnerId) ||
                (requireEmpty &&
                    !shouldDeleteEmptyChannel(true, countHumanVoiceOccupants(channel.guild, channel.id)))) {
                return false;
            }
            try {
                await ensureBotChannelPermissions(channel);
                await channel.delete('Temporary voice channel cleanup');
            }
            catch (error) {
                if (hasDiscordErrorCode(error, 10003)) {
                    this.removeActiveRecord(channel.id);
                    this.forgetDeletedChannel(channel.id);
                    return true;
                }
                this.log.error('Failed to delete a temporary voice channel.', {
                    channelId: channel.id,
                    guildId: channel.guild.id,
                    error
                });
                this.recordDeletionFailure(channel.id, channel.guild.id, error);
                return false;
            }
            this.deletionFailures.delete(channel.id);
            this.removeActiveRecord(channel.id);
            this.forgetDeletedChannel(channel.id);
            if (requireEmpty) {
                await (0, activityLogger_1.logGuildActivity)(this.database, channel.guild, 'channelDeletedEmpty', {
                    channelId: channel.id,
                    ownerId: activeChannel.owner_id
                }, this.log);
            }
            else if (actorId) {
                await (0, activityLogger_1.logGuildActivity)(this.database, channel.guild, 'channelDeletedManual', {
                    channelId: channel.id,
                    actorId
                }, this.log);
            }
            return true;
        });
    }
    async sendFreshControlPanel(channel, settings) {
        return this.withChannelMutation(channel.id, () => this.sendFreshControlPanelUnlocked(channel, settings));
    }
    async toggleControlPanel(channel, settings, expectedOwnerId) {
        return this.withChannelMutation(channel.id, async () => {
            const active = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
            if (!active || (expectedOwnerId !== undefined && active.owner_id !== expectedOwnerId)) {
                throw new Error('Temporary channel ownership changed concurrently.');
            }
            if (active.control_message_id) {
                await this.deleteCurrentControlPanelUnlocked(channel);
                return false;
            }
            await this.sendFreshControlPanelUnlocked(channel, settings);
            return true;
        });
    }
    async deleteCurrentControlPanel(channel) {
        await this.withChannelMutation(channel.id, () => this.deleteCurrentControlPanelUnlocked(channel));
    }
    async sendFreshControlPanelUnlocked(channel, settings) {
        const message = await channel.send((0, interfacePanel_1.createInterfacePanel)(settings.default_locale, settings.panel_color, settings.panel_title, settings.panel_description, settings.panel_image_url, settings.panel_thumbnail_url));
        this.database.raw
            .prepare('UPDATE active_temp_channels SET control_message_id = ? WHERE channel_id = ?')
            .run(message.id, channel.id);
        return message.id;
    }
    async deleteCurrentControlPanelUnlocked(channel) {
        const record = loadActiveTempChannel(this.database.raw, channel.id, channel.guild.id);
        if (!record?.control_message_id) {
            return;
        }
        try {
            const message = await channel.messages.fetch(record.control_message_id);
            await message.delete();
        }
        catch (error) {
            if (!(error instanceof discord_js_1.DiscordAPIError && error.code === 10008)) {
                throw error;
            }
        }
        this.database.raw
            .prepare('UPDATE active_temp_channels SET control_message_id = NULL WHERE channel_id = ?')
            .run(channel.id);
    }
    async deleteIfEmpty(channelId, guild, channel) {
        if (!loadActiveTempChannel(this.database.raw, channelId, guild.id)) {
            return;
        }
        const deletionEpoch = this.deletionEpochs.get(channelId) ?? 0;
        this.pendingDeletions.set(channelId, (this.pendingDeletions.get(channelId) ?? 0) + 1);
        try {
            await this.withChannelMutation(channelId, async () => {
                const tracked = loadActiveTempChannel(this.database.raw, channelId, guild.id);
                const stillEmptyAndPending = () => (this.pendingDeletions.get(channelId) ?? 0) > 0 &&
                    (this.deletionEpochs.get(channelId) ?? 0) === deletionEpoch &&
                    (this.activeJoins.get(channelId) ?? 0) === 0 &&
                    shouldDeleteEmptyChannel(true, countHumanVoiceOccupants(guild, channelId));
                if (!tracked || !stillEmptyAndPending()) {
                    return false;
                }
                try {
                    await ensureBotChannelPermissions(channel);
                    if (!stillEmptyAndPending()) {
                        return false;
                    }
                    await channel.delete('Temporary voice channel is empty');
                }
                catch (error) {
                    if (hasDiscordErrorCode(error, 10003)) {
                        this.removeActiveRecord(channelId);
                        this.forgetDeletedChannel(channelId);
                        return true;
                    }
                    this.log.error('Failed to immediately delete an empty temporary channel.', {
                        channelId,
                        guildId: guild.id,
                        error
                    });
                    this.recordDeletionFailure(channelId, guild.id, error);
                    return false;
                }
                this.deletionFailures.delete(channelId);
                this.removeActiveRecord(channelId);
                this.forgetDeletedChannel(channelId);
                await (0, activityLogger_1.logGuildActivity)(this.database, guild, 'channelDeletedEmpty', {
                    channelId,
                    ownerId: tracked.owner_id
                }, this.log);
                this.log.info('Deleted empty temporary voice channel.', { channelId, guildId: guild.id });
                return true;
            });
        }
        finally {
            const remaining = (this.pendingDeletions.get(channelId) ?? 1) - 1;
            if (remaining > 0) {
                this.pendingDeletions.set(channelId, remaining);
            }
            else {
                this.pendingDeletions.delete(channelId);
            }
        }
    }
    async createTemporaryChannel(member, creatorChannel) {
        const creator = this.database.raw
            .prepare('SELECT 1 FROM creator_channels WHERE channel_id = ? AND guild_id = ?')
            .get(creatorChannel.id, creatorChannel.guild.id);
        if (!creator || member.user.bot) {
            return;
        }
        const guildId = creatorChannel.guild.id;
        const creationKey = `${guildId}:${member.id}`;
        const now = Date.now();
        for (const [key, expiresAt] of this.creationCooldowns) {
            if (expiresAt <= now) {
                this.creationCooldowns.delete(key);
            }
        }
        if (this.creatingMembers.has(creationKey) ||
            (this.creationCooldowns.get(creationKey) ?? 0) > now) {
            return;
        }
        this.creatingMembers.add(creationKey);
        this.creationCooldowns.set(creationKey, now + userCreationCooldownMs);
        try {
            await guildCreationQueue.run(guildId, async () => {
                await this.createTemporaryChannelForMember(member, creatorChannel);
            });
        }
        finally {
            this.creatingMembers.delete(creationKey);
        }
    }
    async createTemporaryChannelForMember(member, creatorChannel) {
        const guild = creatorChannel.guild;
        let channel;
        let creationRollbackHandled = false;
        try {
            const creator = this.database.raw
                .prepare('SELECT * FROM creator_channels WHERE channel_id = ? AND guild_id = ?')
                .get(creatorChannel.id, guild.id);
            let settings = loadGuildSettings(this.database.raw, guild.id);
            if (!creator || !settings) {
                return;
            }
            if (settings.access_role_id) {
                const configuredRoleId = settings.access_role_id;
                let accessRole = guild.roles.cache.get(configuredRoleId) ?? null;
                try {
                    accessRole ??= await guild.roles.fetch(configuredRoleId);
                }
                catch (error) {
                    if (!hasDiscordErrorCode(error, 10011)) {
                        throw error;
                    }
                    accessRole = null;
                }
                if (!accessRole ||
                    accessRole.id === guild.id ||
                    accessRole.managed) {
                    this.database.updateGuildConfiguration(guild.id, { access_role_id: null });
                    settings = { ...settings, access_role_id: null };
                    this.log.warn('Cleared an invalid temporary voice access role.', {
                        guildId: guild.id,
                        roleId: accessRole?.id ?? configuredRoleId
                    });
                }
            }
            const preset = settings.recover_owner_settings === 1
                ? loadUserCreatorPreset(this.database.raw, member.id, guild.id, creatorChannel.id)
                : undefined;
            const nextCount = this.database.raw
                .prepare('SELECT COUNT(*) AS count FROM active_temp_channels WHERE creator_channel_id = ?')
                .get(creator.channel_id);
            const formattedName = formatChannelName(creator.default_name, {
                user: member.displayName,
                username: member.user.username,
                tag: member.user.tag,
                count: nextCount.count + 1
            });
            const requestedName = (0, voice_1.sanitizeVoiceName)(preset?.channel_name || formattedName);
            const displayName = (0, voice_1.sanitizeVoiceName)(member.displayName);
            const channelName = Array.from(requestedName).slice(0, 100).join('') ||
                Array.from(displayName).slice(0, 100).join('') ||
                `User ${member.id}`;
            const parentId = this.resolveParentCategoryId(creator, creatorChannel);
            const limit = preset?.user_limit ?? creator.default_limit;
            const bitrate = creator.default_bitrate === null || creator.default_bitrate <= 0
                ? undefined
                : Math.min(Math.max(creator.default_bitrate, 8_000), guild.maximumBitrate);
            const botId = creatorChannel.client.user?.id;
            if (!botId) {
                throw new Error('Discord client user is unavailable during temporary channel creation.');
            }
            const privacy = preset?.is_hidden === 1
                ? 'hidden'
                : preset?.is_locked === 1
                    ? 'locked'
                    : 'public';
            const parent = this.resolveParentCategory(creator, creatorChannel);
            const permissionOverwrites = buildInitialPermissionOverwrites(guild, member.id, botId, parent, settings, privacy);
            const createOptions = {
                name: channelName,
                type: discord_js_1.ChannelType.GuildVoice,
                ...(parentId ? { parent: parentId } : {}),
                userLimit: Math.min(Math.max(limit, 0), 99),
                ...(bitrate ? { bitrate } : {}),
                permissionOverwrites
            };
            const activeCount = this.database.raw
                .prepare('SELECT COUNT(*) AS count FROM active_temp_channels WHERE guild_id = ?')
                .get(guild.id);
            if (activeCount.count >= exports.MAX_ACTIVE_TEMP_CHANNELS_PER_GUILD) {
                this.log.warn('Temporary voice channel creation skipped because the guild cap was reached.', {
                    guildId: guild.id,
                    activeChannelCount: activeCount.count
                });
                return;
            }
            if (parent && parent.children.cache.size >= maxChannelsPerCategory) {
                this.log.warn('Temporary voice channel creation skipped because the category is full.', {
                    guildId: guild.id,
                    categoryId: parent.id,
                    channelCount: parent.children.cache.size
                });
                return;
            }
            let created;
            try {
                created = await guild.channels.create(createOptions);
            }
            catch (error) {
                if (!settings.access_role_id || !hasDiscordErrorCode(error, 10011)) {
                    throw error;
                }
                const invalidRoleId = settings.access_role_id;
                this.database.updateGuildConfiguration(guild.id, { access_role_id: null });
                settings = { ...settings, access_role_id: null };
                this.log.warn('Cleared an invalid temporary voice access role.', {
                    guildId: guild.id,
                    roleId: invalidRoleId
                });
                created = await guild.channels.create({
                    ...createOptions,
                    permissionOverwrites: buildInitialPermissionOverwrites(guild, member.id, botId, parent, settings, privacy)
                });
            }
            if (created.type !== discord_js_1.ChannelType.GuildVoice) {
                await created.delete('Unexpected channel type while creating temporary voice channel');
                throw new Error('Temporary channel creation returned a non-voice channel.');
            }
            const createdChannel = created;
            channel = createdChannel;
            await this.withChannelMutation(createdChannel.id, async () => {
                try {
                    this.database.raw
                        .prepare(`INSERT INTO active_temp_channels
                (channel_id, guild_id, creator_channel_id, owner_id, text_channel_id,
                 control_message_id, created_at_utc)
               VALUES (?, ?, ?, ?, ?, NULL, ?)`)
                        .run(createdChannel.id, guild.id, creator.channel_id, member.id, createdChannel.id, new Date().toISOString());
                    if (member.voice.channelId !== creatorChannel.id) {
                        const cleaned = await this.rollbackCreatedChannel(createdChannel, 'Temporary channel owner left before joining');
                        this.forgetDeletedChannel(createdChannel.id);
                        creationRollbackHandled = true;
                        if (!cleaned) {
                            throw new Error('Could not fully roll back a temporary channel after its owner left.');
                        }
                        return;
                    }
                    await member.voice.setChannel(createdChannel, 'Created temporary voice channel');
                }
                catch (error) {
                    await this.rollbackCreatedChannel(createdChannel, 'Clean up after temporary channel creation failure');
                    creationRollbackHandled = true;
                    throw error;
                }
            });
            if (settings.voice_chat_interface_enabled === 1) {
                this.runInBackground('Failed to post a control panel in a temporary voice channel.', () => this.sendFreshControlPanel(createdChannel, settings));
            }
            this.log.info('Created temporary voice channel.', {
                channelId: createdChannel.id,
                guildId: guild.id,
                ownerId: member.id
            });
            this.runInBackground('Failed to log temporary voice channel creation.', () => (0, activityLogger_1.logGuildActivity)(this.database, guild, 'channelCreated', {
                channelId: createdChannel.id,
                ownerId: member.id
            }, this.log));
        }
        catch (error) {
            const failedChannel = channel;
            if (failedChannel && !creationRollbackHandled) {
                await this.withChannelMutation(failedChannel.id, async () => {
                    await this.rollbackCreatedChannel(failedChannel, 'Clean up after temporary channel creation failure');
                });
            }
            throw error;
        }
    }
    resolveParentCategoryId(creator, creatorChannel) {
        const configured = creator.category_id
            ? creatorChannel.guild.channels.cache.get(creator.category_id)
            : undefined;
        if (configured?.type === discord_js_1.ChannelType.GuildCategory) {
            return configured.id;
        }
        const parent = creatorChannel.parent;
        return parent?.type === discord_js_1.ChannelType.GuildCategory ? parent.id : undefined;
    }
    resolveParentCategory(creator, creatorChannel) {
        const parentId = this.resolveParentCategoryId(creator, creatorChannel);
        const parent = parentId ? creatorChannel.guild.channels.cache.get(parentId) : undefined;
        return parent?.type === discord_js_1.ChannelType.GuildCategory ? parent : null;
    }
    recordDeletionFailure(channelId, guildId, error) {
        const failures = (this.deletionFailures.get(channelId) ?? 0) + 1;
        this.deletionFailures.set(channelId, failures);
        if (failures < exports.MAX_CONSECUTIVE_CHANNEL_DELETE_FAILURES) {
            return;
        }
        this.removeActiveRecord(channelId);
        this.deletionFailures.delete(channelId);
        this.log.error('Removed a temporary channel record after repeated deletion failures.', {
            channelId,
            guildId,
            consecutiveFailures: failures,
            error
        });
    }
    async rollbackCreatedChannel(channel, reason) {
        let succeeded = true;
        try {
            this.removeActiveRecord(channel.id);
        }
        catch (error) {
            succeeded = false;
            this.log.error('Failed to remove a temporary channel record during creation rollback.', {
                channelId: channel.id,
                guildId: channel.guild.id,
                error
            });
        }
        try {
            await ensureBotChannelPermissions(channel);
            await channel.delete(reason);
        }
        catch (error) {
            succeeded = false;
            this.log.error('Failed to delete a temporary channel during creation rollback.', {
                channelId: channel.id,
                guildId: channel.guild.id,
                error
            });
        }
        return succeeded;
    }
    runInBackground(message, action) {
        const task = Promise.resolve()
            .then(action)
            .then(() => undefined)
            .catch((error) => {
            this.log.error(message, { error });
        });
        this.backgroundTasks.add(task);
        void task.then(() => this.backgroundTasks.delete(task), () => this.backgroundTasks.delete(task));
    }
    removeActiveRecord(channelId) {
        this.database.raw
            .prepare('DELETE FROM active_temp_channels WHERE channel_id = ?')
            .run(channelId);
    }
}
exports.VoiceEngine = VoiceEngine;
function grantOwnerPermissions(channel, member) {
    return channel.permissionOverwrites.edit(member, {
        ViewChannel: true,
        Connect: true,
        SendMessages: true,
        ReadMessageHistory: true
    });
}
function hasDiscordErrorCode(error, code) {
    return (typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === code);
}
async function revokeOwnerPermissions(channel, memberId) {
    const overwrite = channel.permissionOverwrites.cache.get(memberId);
    if (overwrite) {
        await overwrite.delete();
    }
}
async function syncOwnerOverwrites(channel, newOwnerId, previousOwnerId) {
    await ensureBotChannelPermissions(channel);
    await grantOwnerPermissions(channel, newOwnerId);
    const previousOverwrite = channel.permissionOverwrites.cache.get(previousOwnerId);
    if (previousOverwrite) {
        try {
            await previousOverwrite.delete();
        }
        catch (error) {
            if (!hasDiscordErrorCode(error, 10007)) {
                throw error;
            }
        }
    }
}
async function transferTempChannelOwnershipUnlocked(database, channel, oldOwnerId, newOwnerId, validateBeforeCommit) {
    if (oldOwnerId === newOwnerId) {
        throw new Error('Temporary channel ownership cannot be transferred to the current owner.');
    }
    if (newOwnerId === channel.client.user?.id) {
        throw new Error('The bot cannot become the owner of a temporary channel.');
    }
    const active = loadActiveTempChannel(database.raw, channel.id, channel.guild.id);
    if (!active || active.owner_id !== oldOwnerId) {
        throw new Error('Temporary channel ownership changed concurrently.');
    }
    await ensureBotChannelPermissions(channel);
    const permissionSnapshot = [...channel.permissionOverwrites.cache.values()].map(({ id, type, allow, deny }) => ({
        id,
        type,
        allow: allow.bitfield,
        deny: deny.bitfield
    }));
    let databaseUpdated = false;
    try {
        await grantOwnerPermissions(channel, newOwnerId);
        if (validateBeforeCommit && !validateBeforeCommit()) {
            throw new Error('Temporary channel ownership is no longer eligible for transfer.');
        }
        const result = database.raw
            .prepare('UPDATE active_temp_channels SET owner_id = ? WHERE channel_id = ? AND owner_id = ?')
            .run(newOwnerId, channel.id, oldOwnerId);
        if (result.changes !== 1) {
            throw new Error('Temporary channel ownership changed concurrently.');
        }
        databaseUpdated = true;
        await revokeOwnerPermissions(channel, oldOwnerId).catch((error) => {
            if (!hasDiscordErrorCode(error, 10007)) {
                throw error;
            }
        });
    }
    catch (error) {
        const rollbackErrors = [];
        if (databaseUpdated) {
            try {
                const rollback = database.raw
                    .prepare('UPDATE active_temp_channels SET owner_id = ? WHERE channel_id = ? AND owner_id = ?')
                    .run(oldOwnerId, channel.id, newOwnerId);
                if (rollback.changes !== 1) {
                    throw new Error('Could not restore the previous temporary channel owner.');
                }
            }
            catch (rollbackError) {
                rollbackErrors.push(rollbackError);
            }
        }
        try {
            await channel.permissionOverwrites.set(permissionSnapshot);
        }
        catch (rollbackError) {
            rollbackErrors.push(rollbackError);
        }
        if (rollbackErrors.length > 0) {
            logger_1.logger.error('Temporary channel ownership rollback was incomplete.', {
                channelId: channel.id,
                guildId: channel.guild.id,
                error,
                rollbackErrors
            });
            throw new AggregateError([error, ...rollbackErrors], 'Temporary channel ownership update failed and could not be fully rolled back.');
        }
        throw error;
    }
}
async function transferTempChannelOwnership(database, channel, oldOwnerId, newOwnerId, event = 'ownershipTransferred', requireTargetInChannel = false) {
    await withChannelMutation(channel.id, async () => {
        if (requireTargetInChannel &&
            !isHumanVoiceOccupant(channel.guild, channel.id, newOwnerId)) {
            throw new Error('The new temporary channel owner is no longer in the channel.');
        }
        await transferTempChannelOwnershipUnlocked(database, channel, oldOwnerId, newOwnerId, () => {
            const current = loadActiveTempChannel(database.raw, channel.id, channel.guild.id);
            return (current?.owner_id === oldOwnerId &&
                (!requireTargetInChannel ||
                    isHumanVoiceOccupant(channel.guild, channel.id, newOwnerId)));
        });
    });
    await (0, activityLogger_1.logGuildActivity)(database, channel.guild, event, {
        channelId: channel.id,
        actorId: event === 'ownershipClaimed' ? newOwnerId : oldOwnerId,
        memberId: event === 'ownershipTransferred' ? newOwnerId : undefined,
        ownerId: event === 'ownershipClaimed' ? oldOwnerId : undefined
    });
}
