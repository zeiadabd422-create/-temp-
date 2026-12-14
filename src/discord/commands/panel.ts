import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction
} from 'discord.js';
import { t, type Locale } from '../../core/i18n';
import { isValidPanelColor, isValidPanelMediaUrl } from '../../core/panelAppearance';
import { BotDatabase } from '../../database/db';
import { refreshInterfacePanel } from '../components/interfacePanel';

export const panelCommand = new SlashCommandBuilder()
  .setName('panel')
  .setDescription(t('en', 'panelCommandDescription'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('color')
      .setDescription(t('en', 'panelColorDescription'))
      .addStringOption((option) =>
        option
          .setName('value')
          .setDescription(t('en', 'panelColorOptionDescription'))
          .setRequired(true)
          .setMinLength(5)
          .setMaxLength(7)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('text')
      .setDescription(t('en', 'panelTextDescription'))
      .addStringOption((option) =>
        option
          .setName('title')
          .setDescription(t('en', 'panelTitleOptionDescription'))
          .setMaxLength(256)
      )
      .addStringOption((option) =>
        option
          .setName('description')
          .setDescription(t('en', 'panelDescriptionOptionDescription'))
          .setMaxLength(4096)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('image')
      .setDescription(t('en', 'panelImageDescription'))
      .addStringOption((option) =>
        option
          .setName('url')
          .setDescription(t('en', 'panelMediaUrlDescription'))
          .setRequired(true)
          .setMaxLength(2048)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('thumbnail')
      .setDescription(t('en', 'panelThumbnailDescription'))
      .addStringOption((option) =>
        option
          .setName('url')
          .setDescription(t('en', 'panelMediaUrlDescription'))
          .setRequired(true)
          .setMaxLength(2048)
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('reset')
      .setDescription(t('en', 'panelResetDescription'))
  );

function getLocale(database: BotDatabase, guildId: string): Locale {
  const settings = database.raw
    .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
    .get(guildId) as { default_locale: string } | undefined;
  return settings?.default_locale === 'ar' ? 'ar' : 'en';
}

export async function executePanelCommand(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ content: t('en', 'panelAdminOnly'), ephemeral: true });
    return;
  }

  const locale = getLocale(database, guild.id);
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: t(locale, 'panelAdminOnly'), ephemeral: true });
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  if (subcommand === 'color') {
    const color = interaction.options.getString('value', true);
    if (color.toLowerCase() !== 'reset' && !isValidPanelColor(color)) {
      await interaction.reply({ content: t(locale, 'panelInvalidColor'), ephemeral: true });
      return;
    }
    database.updatePanelAppearance(guild.id, {
      panel_color: color.toLowerCase() === 'reset' ? null : color
    });
  } else if (subcommand === 'text') {
    const title = interaction.options.getString('title');
    const description = interaction.options.getString('description');
    if (title === null && description === null) {
      await interaction.reply({ content: t(locale, 'panelTextRequired'), ephemeral: true });
      return;
    }

    const normalizedTitle = title?.trim();
    const normalizedDescription = description?.trim();
    if (
      (normalizedTitle !== undefined && normalizedTitle.length === 0) ||
      (normalizedDescription !== undefined && normalizedDescription.length === 0)
    ) {
      await interaction.reply({ content: t(locale, 'panelInvalidText'), ephemeral: true });
      return;
    }

    const changes: { panel_title?: string | null; panel_description?: string | null } = {};
    if (normalizedTitle !== undefined) {
      changes.panel_title =
        normalizedTitle.toLowerCase() === 'reset' ? null : normalizedTitle;
    }
    if (normalizedDescription !== undefined) {
      changes.panel_description =
        normalizedDescription.toLowerCase() === 'reset' ? null : normalizedDescription;
    }
    database.updatePanelAppearance(guild.id, changes);
  } else if (subcommand === 'image' || subcommand === 'thumbnail') {
    const url = interaction.options.getString('url', true).trim();
    const field = subcommand === 'image' ? 'panel_image_url' : 'panel_thumbnail_url';
    if (url.toLowerCase() !== 'clear' && !isValidPanelMediaUrl(url)) {
      await interaction.reply({ content: t(locale, 'panelInvalidMediaUrl'), ephemeral: true });
      return;
    }
    database.updatePanelAppearance(guild.id, {
      [field]: url.toLowerCase() === 'clear' ? null : url
    });
  } else {
    database.resetPanelAppearance(guild.id);
  }

  await interaction.deferReply({ ephemeral: true });
  const refreshed = await refreshInterfacePanel(guild, database);
  await interaction.editReply({
    content: t(locale, refreshed ? 'panelUpdated' : 'panelSavedNoMessage')
  });
}
