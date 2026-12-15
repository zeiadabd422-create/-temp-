import {
  ChannelType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction
} from 'discord.js';
import { t, type Locale, type TranslationKey } from '../../core/i18n';
import { isValidVoiceLimit, normalizeVoiceName } from '../../core/voice';
import {
  BotDatabase,
  type CreatorDefaultsChanges,
  type GuildConfigurationChanges
} from '../../database/db';
import { refreshInterfacePanel } from '../components/interfacePanel';

export type CreatorDefaultsValidation =
  | { valid: true; changes: CreatorDefaultsChanges }
  | { valid: false; error: TranslationKey };

export function validateAccessRole(
  role: { id: string; managed: boolean } | null,
  guildId: string
): TranslationKey | undefined {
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

export function validateCreatorDefaults(
  name: string | null,
  limit: number | null
): CreatorDefaultsValidation {
  if (name === null && limit === null) {
    return { valid: false, error: 'settingsCreatorRequired' };
  }
  const changes: CreatorDefaultsChanges = {};
  if (name !== null) {
    const normalizedName = normalizeVoiceName(name);
    if (!normalizedName) {
      return { valid: false, error: 'invalidName' };
    }
    changes.default_name = normalizedName;
  }
  if (limit !== null) {
    if (!isValidVoiceLimit(limit)) {
      return { valid: false, error: 'invalidLimit' };
    }
    changes.default_limit = limit;
  }
  return { valid: true, changes };
}

export const settingsCommand = new SlashCommandBuilder()
  .setName('settings')
  .setDescription(t('en', 'settingsCommandDescription'))
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((subcommand) =>
    subcommand
      .setName('guild')
      .setDescription(t('en', 'settingsGuildDescription'))
      .addStringOption((option) =>
        option
          .setName('default_locale')
          .setDescription(t('en', 'settingsLocaleOption'))
          .addChoices(
            { name: 'English', value: 'en' },
            { name: 'Arabic', value: 'ar' }
          )
      )
      .addBooleanOption((option) =>
        option
          .setName('allow_rename')
          .setDescription(t('en', 'settingsRenameOption'))
      )
      .addBooleanOption((option) =>
        option
          .setName('recover_owner_settings')
          .setDescription(t('en', 'settingsRecoverOption'))
      )
      .addBooleanOption((option) =>
        option
          .setName('sync_category_perms')
          .setDescription(t('en', 'settingsSyncOption'))
      )
      .addRoleOption((option) =>
        option
          .setName('access_role')
          .setDescription(t('en', 'settingsAccessRoleOption'))
      )
      .addChannelOption((option) =>
        option
          .setName('log_channel')
          .setDescription(t('en', 'settingsLogChannelOption'))
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
      )
      .addBooleanOption((option) =>
        option
          .setName('clear_access_role')
          .setDescription(t('en', 'settingsClearRoleOption'))
      )
      .addBooleanOption((option) =>
        option
          .setName('clear_log_channel')
          .setDescription(t('en', 'settingsClearLogChannelOption'))
      )
  )
  .addSubcommand((subcommand) =>
    subcommand
      .setName('creator')
      .setDescription(t('en', 'settingsCreatorDescription'))
      .addIntegerOption((option) =>
        option
          .setName('default_limit')
          .setDescription(t('en', 'settingsCreatorLimitOption'))
          .setMinValue(0)
          .setMaxValue(99)
      )
      .addStringOption((option) =>
        option
          .setName('default_name')
          .setDescription(t('en', 'settingsCreatorNameOption'))
          .setMaxLength(100)
      )
  );

function getLocale(database: BotDatabase, guildId: string): Locale {
  const settings = database.raw
    .prepare('SELECT default_locale FROM guild_settings WHERE guild_id = ?')
    .get(guildId) as { default_locale: string } | undefined;
  return settings?.default_locale === 'ar' ? 'ar' : 'en';
}

async function reply(
  interaction: ChatInputCommandInteraction,
  locale: Locale,
  key: TranslationKey
): Promise<void> {
  if (interaction.deferred) {
    await interaction.editReply({ content: t(locale, key) });
  } else {
    await interaction.reply({ content: t(locale, key), ephemeral: true });
  }
}

export async function executeSettingsCommand(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase
): Promise<void> {
  const guild = interaction.guild;
  if (!guild) {
    await reply(interaction, 'en', 'settingsAdminOnly');
    return;
  }

  const locale = getLocale(database, guild.id);
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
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
    if (
      logChannel &&
      logChannel.type !== ChannelType.GuildText &&
      logChannel.type !== ChannelType.GuildAnnouncement
    ) {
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
    const changes: GuildConfigurationChanges = {};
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
    } else if (clearAccessRole) {
      changes.access_role_id = null;
    }
    if (logChannel) {
      changes.log_channel_id = logChannel.id;
    } else if (clearLogChannel) {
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
      await refreshInterfacePanel(guild, database);
      await interaction.editReply({
        content: t(changes.default_locale ?? locale, 'settingsUpdated')
      });
      return;
    }
    await reply(interaction, changes.default_locale ?? locale, 'settingsUpdated');
    return;
  }

  const validation = validateCreatorDefaults(
    interaction.options.getString('default_name'),
    interaction.options.getInteger('default_limit')
  );
  if (!validation.valid) {
    await reply(interaction, locale, validation.error);
    return;
  }

  const updated = database.updateCreatorDefaults(guild.id, validation.changes);
  await reply(
    interaction,
    locale,
    updated > 0 ? 'settingsUpdated' : 'settingsNoCreatorChannels'
  );
}
