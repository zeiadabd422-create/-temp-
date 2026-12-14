import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildChannel
} from 'discord.js';
import { t, type Locale } from '../../core/i18n';
import { Logger, logger as defaultLogger } from '../../core/logger';
import { isValidVoiceLimit, normalizeVoiceName } from '../../core/voice';
import { BotDatabase } from '../../database/db';

export const creatorCommand = new SlashCommandBuilder()
  .setName('creator')
  .setDescription(t('en', 'creatorCommandDescription'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('add')
      .setDescription(t('en', 'creatorAddDescription'))
      .addStringOption((option) =>
        option
          .setName('name')
          .setDescription(t('en', 'creatorNameOption'))
          .setMaxLength(100)
      )
      .addIntegerOption((option) =>
        option
          .setName('default_limit')
          .setDescription(t('en', 'creatorLimitOption'))
          .setMinValue(0)
          .setMaxValue(99)
      )
      .addChannelOption((option) =>
        option
          .setName('category')
          .setDescription(t('en', 'creatorCategoryOption'))
          .addChannelTypes(ChannelType.GuildCategory)
      )
  );

function getLocale(database: BotDatabase, guildId: string): Locale {
  const settings = database.raw
    .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
    .get(guildId) as { default_locale: string } | undefined;
  return settings?.default_locale === 'ar' ? 'ar' : 'en';
}

export async function executeCreatorCommand(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase,
  log: Logger = defaultLogger
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await interaction.reply({ content: t('en', 'creatorAdminOnly'), ephemeral: true });
    return;
  }

  const locale = getLocale(database, guild.id);
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({ content: t(locale, 'creatorAdminOnly'), ephemeral: true });
    return;
  }

  const name = normalizeVoiceName(
    interaction.options.getString('name') ?? t(locale, 'channelNameCreator')
  );
  const defaultLimit = interaction.options.getInteger('default_limit') ?? 0;
  if (!name || !isValidVoiceLimit(defaultLimit)) {
    await interaction.reply({ content: t(locale, 'creatorAddFailed'), ephemeral: true });
    return;
  }

  await interaction.deferReply({ ephemeral: true });

  const createdChannels: GuildChannel[] = [];
  let creatorChannelId: string | undefined;
  try {
    const requestedCategory = interaction.options.getChannel('category');
    let category =
      requestedCategory?.type === ChannelType.GuildCategory
        ? requestedCategory
        : undefined;

    if (!category && !requestedCategory) {
      const configuredCategories = database.raw
        .prepare(
          `SELECT DISTINCT category_id FROM creator_channels
           WHERE guild_id = ? AND category_id IS NOT NULL`
        )
        .all(guild.id) as Array<{ category_id: string }>;
      for (const { category_id: categoryId } of configuredCategories) {
        const cached = guild.channels.cache.get(categoryId);
        if (cached?.type === ChannelType.GuildCategory) {
          category = cached;
          break;
        }
        try {
          const fetched = await guild.channels.fetch(categoryId);
          if (fetched?.type === ChannelType.GuildCategory) {
            category = fetched;
            break;
          }
        } catch (error) {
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
        name: t(locale, 'channelNameCategory'),
        type: ChannelType.GuildCategory
      });
      createdChannels.push(category);
    }

    const creatorChannel = await guild.channels.create({
      name,
      type: ChannelType.GuildVoice,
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
      default_name: t(locale, 'defaultTempName'),
      default_limit: defaultLimit
    });
  } catch (error) {
    if (creatorChannelId) {
      database.raw
        .prepare('DELETE FROM creator_channels WHERE channel_id = ?')
        .run(creatorChannelId);
    }
    for (const channel of createdChannels.reverse()) {
      try {
        await channel.delete('Roll back incomplete creator channel setup');
      } catch (cleanupError) {
        log.error('Failed to clean up an incomplete creator channel.', {
          channelId: channel.id,
          guildId: guild.id,
          error: cleanupError
        });
      }
    }
    log.error('Failed to add a join-to-create channel.', { guildId: guild.id, error });
    try {
      await interaction.editReply({ content: t(locale, 'creatorAddFailed') });
    } catch (replyError) {
      log.error('Failed to send the creator-channel failure response.', {
        guildId: guild.id,
        error: replyError
      });
    }
    return;
  }

  const creatorChannel = createdChannels.find(
    (channel) => channel.id === creatorChannelId
  );
  const category = creatorChannel?.parent;
  try {
    if (!creatorChannel) {
      throw new Error('Creator channel setup completed without its voice channel.');
    }
    await interaction.editReply({
      content: t(locale, 'creatorAdded', {
        creator: creatorChannel.name,
        category: category?.name ?? t(locale, 'channelNameCategory')
      })
    });
  } catch (error) {
    log.error('Creator channel setup completed, but its response could not be delivered.', {
      guildId: guild.id,
      error
    });
  }
}
