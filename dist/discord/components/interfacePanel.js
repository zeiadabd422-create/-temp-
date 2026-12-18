"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createInterfacePanel = createInterfacePanel;
exports.refreshInterfacePanel = refreshInterfacePanel;
exports.createUserSelect = createUserSelect;
exports.createPrivacySelect = createPrivacySelect;
exports.createRegionSelect = createRegionSelect;
const discord_js_1 = require("discord.js");
const i18n_1 = require("../../core/i18n");
const panelAppearance_1 = require("../../core/panelAppearance");
const voiceRegions_1 = require("../../core/voiceRegions");
const buttonRows = [
    ['name', 'limit', 'privacy', 'chat'],
    ['trust', 'untrust', 'block', 'unblock', 'kick'],
    ['claim', 'transfer', 'delete']
];
const buttonEmojis = {
    name: '✏️',
    limit: '👥',
    privacy: '🔒',
    trust: '✅',
    untrust: '➖',
    block: '🚫',
    unblock: '🔓',
    kick: '🚪',
    claim: '👑',
    transfer: '🔁',
    region: '🌐',
    chat: '💬',
    delete: '🗑️'
};
const buttonLabels = {
    name: 'btnName',
    limit: 'btnLimit',
    privacy: 'btnPrivacy',
    trust: 'btnTrust',
    untrust: 'btnUntrust',
    block: 'btnBlock',
    unblock: 'btnUnblock',
    kick: 'btnKick',
    claim: 'btnClaim',
    transfer: 'btnTransfer',
    region: 'btnRegion',
    chat: 'btnChat',
    delete: 'btnDelete'
};
const buttonStyles = {
    name: discord_js_1.ButtonStyle.Secondary,
    limit: discord_js_1.ButtonStyle.Secondary,
    privacy: discord_js_1.ButtonStyle.Secondary,
    trust: discord_js_1.ButtonStyle.Secondary,
    untrust: discord_js_1.ButtonStyle.Secondary,
    block: discord_js_1.ButtonStyle.Danger,
    unblock: discord_js_1.ButtonStyle.Secondary,
    kick: discord_js_1.ButtonStyle.Secondary,
    claim: discord_js_1.ButtonStyle.Primary,
    transfer: discord_js_1.ButtonStyle.Secondary,
    region: discord_js_1.ButtonStyle.Secondary,
    chat: discord_js_1.ButtonStyle.Secondary,
    delete: discord_js_1.ButtonStyle.Danger
};
function createInterfacePanel(locale, panelColor, panelTitle, panelDescription, panelImageUrl, panelThumbnailUrl) {
    const embed = new discord_js_1.EmbedBuilder()
        .setColor((0, panelAppearance_1.parsePanelColor)(panelColor))
        .setTitle(panelTitle ?? (0, i18n_1.t)(locale, 'panelTitle'))
        .setDescription(panelDescription ?? (0, i18n_1.t)(locale, 'panelDescription'));
    const imageUrl = panelImageUrl ? (0, panelAppearance_1.normalizePanelMediaUrl)(panelImageUrl) : undefined;
    const thumbnailUrl = panelThumbnailUrl
        ? (0, panelAppearance_1.normalizePanelMediaUrl)(panelThumbnailUrl)
        : undefined;
    if (imageUrl) {
        embed.setImage(imageUrl);
    }
    if (thumbnailUrl) {
        embed.setThumbnail(thumbnailUrl);
    }
    const components = buttonRows.map((actions) => new discord_js_1.ActionRowBuilder().addComponents(...actions.map((action) => new discord_js_1.ButtonBuilder()
        .setCustomId(`tv:${action}`)
        .setLabel((0, i18n_1.t)(locale, buttonLabels[action]))
        .setEmoji(buttonEmojis[action])
        .setStyle(buttonStyles[action]))));
    return { embeds: [embed], components };
}
async function refreshInterfacePanel(guild, database) {
    const configured = database.raw
        .prepare(`SELECT channel_id, interface_channel_id, interface_message_id
       FROM creator_channels
       WHERE guild_id = ? AND interface_channel_id IS NOT NULL
       ORDER BY created_at_utc DESC
       LIMIT 1`)
        .get(guild.id);
    if (!configured) {
        return false;
    }
    const channel = await guild.channels.fetch(configured.interface_channel_id).catch((error) => {
        if (error instanceof discord_js_1.DiscordAPIError && error.code === 10003) {
            return null;
        }
        throw error;
    });
    if (!channel || channel.type !== discord_js_1.ChannelType.GuildText) {
        return false;
    }
    let message = null;
    if (configured.interface_message_id) {
        try {
            message = await channel.messages.fetch(configured.interface_message_id);
        }
        catch (error) {
            if (!(error instanceof discord_js_1.DiscordAPIError && error.code === 10008)) {
                throw error;
            }
        }
    }
    if (!message) {
        const botUserId = guild.client.user?.id;
        if (!botUserId) {
            throw new Error('Discord client user is unavailable while refreshing the panel.');
        }
        const recentMessages = await channel.messages.fetch({ limit: 100 });
        message = recentMessages.find((candidate) => candidate.author.id === botUserId &&
            candidate.components.some((row) => 'components' in row &&
                row.components.some((component) => 'customId' in component && component.customId === 'tv:name'))) ?? null;
    }
    if (!message) {
        return false;
    }
    const settings = database.raw
        .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
        .get(guild.id);
    const appearance = database.readPanelAppearance(guild.id);
    const panel = createInterfacePanel(settings?.default_locale ?? 'en', appearance?.panel_color, appearance?.panel_title, appearance?.panel_description, appearance?.panel_image_url, appearance?.panel_thumbnail_url);
    await message.edit({ embeds: panel.embeds, components: panel.components });
    database.raw
        .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
        .run(message.id, configured.channel_id);
    return true;
}
function createUserSelect(action, channelId, locale) {
    return new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.UserSelectMenuBuilder()
        .setCustomId(`tv:${action}:${channelId}`)
        .setPlaceholder((0, i18n_1.t)(locale, 'selectUser'))
        .setMinValues(1)
        .setMaxValues(1));
}
function createPrivacySelect(channelId, locale) {
    return new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.StringSelectMenuBuilder()
        .setCustomId(`tv:privacy:${channelId}`)
        .setPlaceholder((0, i18n_1.t)(locale, 'selectPrivacy'))
        .addOptions({ label: (0, i18n_1.t)(locale, 'privacyPublic'), value: 'public' }, { label: (0, i18n_1.t)(locale, 'privacyLocked'), value: 'locked' }, { label: (0, i18n_1.t)(locale, 'privacyHidden'), value: 'hidden' }));
}
function createRegionSelect(channelId, locale) {
    return new discord_js_1.ActionRowBuilder().addComponents(new discord_js_1.StringSelectMenuBuilder()
        .setCustomId(`tv:region:${channelId}`)
        .setPlaceholder((0, i18n_1.t)(locale, 'regionLabel'))
        .addOptions(...voiceRegions_1.voiceRegionOptions.map(({ value, label }) => ({
        label: (0, i18n_1.t)(locale, label),
        value
    }))));
}
