import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildBasedChannel,
  type GuildChannel
} from 'discord.js';
import { t, type Locale } from '../../core/i18n';
import { Logger, logger as defaultLogger } from '../../core/logger';
import { BotDatabase } from '../../database/db';
import { createInterfacePanel, refreshInterfacePanel } from '../components/interfacePanel';

export const setupCommand = new SlashCommandBuilder()
  .setName('setup')
  .setDescription(t('en', 'setupDescription'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((option) =>
    option
      .setName('language')
      .setDescription(t('en', 'setupLanguageDescription'))
      .setRequired(false)
      .addChoices(
        { name: 'English', value: 'en' },
        { name: 'العربية', value: 'ar' }
      )
  )
  .addStringOption((option) =>
    option
      .setName('color')
      .setDescription(t('en', 'setupColorDescription'))
      .setRequired(false)
      .setMinLength(7)
      .setMaxLength(7)
  );

export async function executeSetupCommand(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase,
  log: Logger = defaultLogger
): Promise<void> {
  const requestedLocale = interaction.options.getString('language');
  const currentSettings = interaction.guild
    ? database.raw
        .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
        .get(interaction.guild.id) as { default_locale: string } | undefined
    : undefined;
  const locale: Locale =
    requestedLocale === 'ar' ||
    (requestedLocale === null && currentSettings?.default_locale === 'ar')
      ? 'ar'
      : 'en';
  const color = interaction.options.getString('color');

  if (color !== null && !/^#[\da-f]{6}$/i.test(color)) {
    await interaction.reply({ content: t(locale, 'setupInvalidColor'), ephemeral: true });
    return;
  }

  if (!interaction.guild || !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: t(locale, 'setupFailed'), ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const guild = interaction.guild;

  const existingSetup = database.raw
    .prepare(
      `SELECT channel_id, category_id, interface_channel_id
       FROM creator_channels
       WHERE guild_id = ? AND interface_channel_id IS NOT NULL
       ORDER BY created_at_utc DESC
       LIMIT 1`
    )
    .get(guild.id) as {
    channel_id: string;
    category_id: string | null;
    interface_channel_id: string;
  } | undefined;

  if (existingSetup?.category_id) {
    try {
      const getChannel = async (id: string): Promise<GuildBasedChannel | null> =>
        guild.channels.cache.get(id) ?? (await guild.channels.fetch(id));
      const [category, creatorChannel, interfaceChannel] = await Promise.all([
        getChannel(existingSetup.category_id),
        getChannel(existingSetup.channel_id),
        getChannel(existingSetup.interface_channel_id)
      ]);
      if (
        category?.type === ChannelType.GuildCategory &&
        creatorChannel?.type === ChannelType.GuildVoice &&
        interfaceChannel?.type === ChannelType.GuildText
      ) {
        database.raw
          .prepare(
            `INSERT INTO guild_settings (guild_id, default_locale, panel_color, updated_at_utc)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (guild_id) DO UPDATE SET
               default_locale = excluded.default_locale,
               panel_color = COALESCE(excluded.panel_color, guild_settings.panel_color),
               updated_at_utc = excluded.updated_at_utc`
          )
          .run(guild.id, locale, color, new Date().toISOString());

        const refreshed = await refreshInterfacePanel(guild, database);
        if (!refreshed) {
          const appearance = database.readPanelAppearance(guild.id);
          const message = await interfaceChannel.send(
            createInterfacePanel(
              locale,
              appearance?.panel_color,
              appearance?.panel_title,
              appearance?.panel_description,
              appearance?.panel_image_url,
              appearance?.panel_thumbnail_url
            )
          );
          database.raw
            .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
            .run(message.id, existingSetup.channel_id);
        }
        await interaction.editReply({
          content: t(locale, 'setupSuccess', {
            category: category.name,
            creator: creatorChannel.name,
            interface: interfaceChannel.name
          })
        });
        return;
      }
    } catch (error) {
      log.error('Could not reuse the existing temporary voice setup.', {
        guildId: guild.id,
        error
      });
      await interaction.editReply({ content: t(locale, 'setupFailed') });
      return;
    }
  }

  const createdChannels: GuildChannel[] = [];
  let creatorChannelId: string | undefined;

  try {
    const category = await guild.channels.create({
      name: t(locale, 'channelNameCategory'),
      type: ChannelType.GuildCategory
    });
    createdChannels.push(category);

    const creatorChannel = await guild.channels.create({
      name: t(locale, 'channelNameCreator'),
      type: ChannelType.GuildVoice,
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
      name: t(locale, 'channelNameInterface'),
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites: [
        {
          id: guild.roles.everyone,
          allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory],
          deny: [PermissionFlagsBits.SendMessages]
        },
        {
          id: interaction.client.user.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.EmbedLinks,
            PermissionFlagsBits.ReadMessageHistory
          ]
        }
      ]
    });
    createdChannels.push(interfaceChannel);
    creatorChannelId = creatorChannel.id;

    const persistSetup = database.raw.transaction(() => {
      database.raw
        .prepare(
          `INSERT INTO guild_settings
            (guild_id, default_locale, panel_color, updated_at_utc)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (guild_id) DO UPDATE SET
             default_locale = excluded.default_locale,
             panel_color = COALESCE(excluded.panel_color, guild_settings.panel_color),
             updated_at_utc = excluded.updated_at_utc`
        )
        .run(guild.id, locale, color, new Date().toISOString());

      database.raw
        .prepare(
          `INSERT INTO creator_channels
            (channel_id, guild_id, category_id, default_name, default_limit,
             default_bitrate, interface_channel_id, created_at_utc)
           VALUES (?, ?, ?, ?, 0, NULL, ?, ?)`
        )
        .run(
          creatorChannel.id,
          guild.id,
          category.id,
          t(locale, 'defaultTempName'),
          interfaceChannel.id,
          new Date().toISOString()
        );
    });
    persistSetup();

    const appearance = database.readPanelAppearance(guild.id);
    const interfaceMessage = await interfaceChannel.send(
      createInterfacePanel(
        locale,
        appearance?.panel_color,
        appearance?.panel_title,
        appearance?.panel_description,
        appearance?.panel_image_url,
        appearance?.panel_thumbnail_url
      )
    );
    database.raw
      .prepare('UPDATE creator_channels SET interface_message_id = ? WHERE channel_id = ?')
      .run(interfaceMessage.id, creatorChannel.id);
  } catch (error) {
    if (creatorChannelId) {
      database.raw
        .prepare('DELETE FROM creator_channels WHERE channel_id = ?')
        .run(creatorChannelId);
    }

    for (const channel of createdChannels.reverse()) {
      try {
        await channel.delete('Roll back incomplete temporary voice setup');
      } catch (cleanupError) {
        log.error('Failed to clean up an incomplete setup channel.', {
          channelId: channel.id,
          guildId: guild.id,
          error: cleanupError
        });
      }
    }

    log.error('Temporary voice setup failed.', { guildId: guild.id, error });
    try {
      await interaction.editReply({ content: t(locale, 'setupFailed') });
    } catch (replyError) {
      log.error('Failed to send the setup failure response.', {
        guildId: guild.id,
        error: replyError
      });
    }
    return;
  }

  try {
    const category = createdChannels.find(
      (channel) => channel.type === ChannelType.GuildCategory
    );
    const creatorChannel = createdChannels.find(
      (channel) => channel.id === creatorChannelId
    );
    const interfaceChannel = createdChannels.find(
      (channel) =>
        channel.type === ChannelType.GuildText &&
        channel.id !== creatorChannelId
    );
    if (!category || !creatorChannel || !interfaceChannel) {
      throw new Error('Setup completed without all expected channels.');
    }
    await interaction.editReply({
      content: t(locale, 'setupSuccess', {
        category: category.name,
        creator: creatorChannel.name,
        interface: interfaceChannel.name
      })
    });
  } catch (error) {
    log.error('Temporary voice setup completed, but its response could not be delivered.', {
      guildId: guild.id,
      error
    });
  }
}
