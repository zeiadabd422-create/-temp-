import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  DiscordAPIError,
  EmbedBuilder,
  type Guild,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  type MessageCreateOptions
} from 'discord.js';
import { t, type Locale, type TranslationKey } from '../../core/i18n';
import {
  normalizePanelMediaUrl,
  parsePanelColor
} from '../../core/panelAppearance';
import { voiceRegionOptions } from '../../core/voiceRegions';
import { BotDatabase } from '../../database/db';

export type PanelAction =
  | 'name'
  | 'limit'
  | 'privacy'
  | 'trust'
  | 'untrust'
  | 'block'
  | 'unblock'
  | 'kick'
  | 'claim'
  | 'transfer'
  | 'region'
  | 'chat'
  | 'delete';

const buttonRows: ReadonlyArray<ReadonlyArray<PanelAction>> = [
  ['name', 'limit', 'privacy', 'chat'],
  ['trust', 'untrust', 'block', 'unblock', 'kick'],
  ['claim', 'transfer', 'delete']
];

const buttonEmojis: Record<PanelAction, string> = {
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

const buttonLabels: Record<PanelAction, TranslationKey> = {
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

const buttonStyles: Record<PanelAction, ButtonStyle> = {
  name: ButtonStyle.Secondary,
  limit: ButtonStyle.Secondary,
  privacy: ButtonStyle.Secondary,
  trust: ButtonStyle.Secondary,
  untrust: ButtonStyle.Secondary,
  block: ButtonStyle.Danger,
  unblock: ButtonStyle.Secondary,
  kick: ButtonStyle.Secondary,
  claim: ButtonStyle.Primary,
  transfer: ButtonStyle.Secondary,
  region: ButtonStyle.Secondary,
  chat: ButtonStyle.Secondary,
  delete: ButtonStyle.Danger
};

export function createInterfacePanel(
  locale: Locale | string,
  panelColor?: string | null,
  panelTitle?: string | null,
  panelDescription?: string | null,
  panelImageUrl?: string | null,
  panelThumbnailUrl?: string | null
): MessageCreateOptions {
  const embed = new EmbedBuilder()
    .setColor(parsePanelColor(panelColor))
    .setTitle(panelTitle ?? t(locale, 'panelTitle'))
    .setDescription(panelDescription ?? t(locale, 'panelDescription'));

  const imageUrl = panelImageUrl ? normalizePanelMediaUrl(panelImageUrl) : undefined;
  const thumbnailUrl = panelThumbnailUrl
    ? normalizePanelMediaUrl(panelThumbnailUrl)
    : undefined;
  if (imageUrl) {
    embed.setImage(imageUrl);
  }
  if (thumbnailUrl) {
    embed.setThumbnail(thumbnailUrl);
  }

  const components = buttonRows.map((actions) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...actions.map((action) =>
        new ButtonBuilder()
          .setCustomId(`tv:${action}`)
          .setLabel(t(locale, buttonLabels[action]))
          .setEmoji(buttonEmojis[action])
          .setStyle(buttonStyles[action])
      )
    )
  );

  return { embeds: [embed], components };
}

export async function refreshInterfacePanel(
  guild: Guild,
  database: BotDatabase
): Promise<boolean> {
  const configured = database.raw
    .prepare(
      `SELECT channel_id, interface_channel_id, interface_message_id
       FROM creator_channels
       WHERE guild_id = ? AND interface_channel_id IS NOT NULL
       ORDER BY created_at_utc DESC
       LIMIT 1`
    )
    .get(guild.id) as {
    channel_id: string;
    interface_channel_id: string;
    interface_message_id: string | null;
  } | undefined;

  if (!configured) {
    return false;
  }

  const channel = await guild.channels.fetch(configured.interface_channel_id).catch(
    (error: unknown) => {
      if (error instanceof DiscordAPIError && error.code === 10003) {
        return null;
      }
      throw error;
    }
  );
  if (!channel || channel.type !== ChannelType.GuildText) {
    return false;
  }

  let message = null;
  if (configured.interface_message_id) {
    try {
      message = await channel.messages.fetch(configured.interface_message_id);
    } catch (error) {
      if (!(error instanceof DiscordAPIError && error.code === 10008)) {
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
    message = recentMessages.find(
      (candidate) =>
        candidate.author.id === botUserId &&
        candidate.components.some((row) =>
          'components' in row &&
          row.components.some(
            (component) => 'customId' in component && component.customId === 'tv:name'
          )
        )
    ) ?? null;
  }

  if (!message) {
    return false;
  }

  const settings = database.raw
    .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
    .get(guild.id) as { default_locale: string } | undefined;
  const appearance = database.readPanelAppearance(guild.id);
  const panel = createInterfacePanel(
    settings?.default_locale ?? 'en',
    appearance?.panel_color,
    appearance?.panel_title,
    appearance?.panel_description,
    appearance?.panel_image_url,
    appearance?.panel_thumbnail_url
  );
  await message.edit({ embeds: panel.embeds, components: panel.components });
  database.raw
    .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
    .run(message.id, configured.channel_id);
  return true;
}

export function createUserSelect(
  action: Extract<PanelAction, 'trust' | 'untrust' | 'block' | 'unblock' | 'kick' | 'transfer'>,
  channelId: string,
  locale: Locale | string
): ActionRowBuilder<UserSelectMenuBuilder> {
  return new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(
    new UserSelectMenuBuilder()
      .setCustomId(`tv:${action}:${channelId}`)
      .setPlaceholder(t(locale, 'selectUser'))
      .setMinValues(1)
      .setMaxValues(1)
  );
}

export function createPrivacySelect(
  channelId: string,
  locale: Locale | string
): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`tv:privacy:${channelId}`)
      .setPlaceholder(t(locale, 'selectPrivacy'))
      .addOptions(
        { label: t(locale, 'privacyPublic'), value: 'public' },
        { label: t(locale, 'privacyLocked'), value: 'locked' },
        { label: t(locale, 'privacyHidden'), value: 'hidden' }
      )
  );
}

export function createRegionSelect(
  channelId: string,
  locale: Locale | string
): ActionRowBuilder<StringSelectMenuBuilder> {
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId(`tv:region:${channelId}`)
      .setPlaceholder(t(locale, 'regionLabel'))
      .addOptions(
        ...voiceRegionOptions.map(({ value, label }) => ({
          label: t(locale, label),
          value
        }))
      )
  );
}
