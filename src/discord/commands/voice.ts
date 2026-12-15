import {
  ChannelType,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type Guild,
  type GuildMember,
  type VoiceChannel,
  type SlashCommandSubcommandBuilder
} from 'discord.js';
import { t, type Locale, type TranslationKey } from '../../core/i18n';
import {
  getVoicePresetLimit,
  isValidVoiceLimit,
  normalizeVoiceName
} from '../../core/voice';
import { isVoiceRegion, voiceRegionOptions } from '../../core/voiceRegions';
import { BotDatabase } from '../../database/db';
import { logGuildActivity } from '../../services/activityLogger';
import {
  applyChannelPrivacy,
  ensureBotChannelPermissions,
  isHumanVoiceOccupant,
  loadActiveTempChannel,
  loadGuildSettings,
  removeMemberBlock,
  removeMemberTrust,
  saveUserCreatorPreset,
  transferTempChannelOwnership,
  VoiceEngine,
  type ActiveTempChannelRecord,
  type GuildSettingsRecord
} from '../../services/voiceEngine';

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
] as const;

type VoiceAction = typeof voiceActions[number];

interface VoiceCommandContext {
  guild: Guild;
  member: GuildMember;
  channel: VoiceChannel;
  active: ActiveTempChannelRecord;
  settings: GuildSettingsRecord;
  locale: Locale;
}

function optionDescriptionKey(action: VoiceAction): TranslationKey {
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

function configureVoiceSubcommand(
  command: SlashCommandSubcommandBuilder,
  action: VoiceAction
): SlashCommandSubcommandBuilder {
  const descriptions: Record<VoiceAction, TranslationKey> = {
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
    .setDescription(t('en', descriptions[action]));

  if (action === 'name') {
    command.addStringOption((option) =>
      option
        .setName('value')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
        .setMaxLength(100)
    );
  } else if (action === 'limit') {
    command.addIntegerOption((option) =>
      option
        .setName('value')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(99)
    );
  } else if (action === 'privacy') {
    command.addStringOption((option) =>
      option
        .setName('value')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
        .addChoices(
          { name: t('en', 'privacyPublic'), value: 'public' },
          { name: t('en', 'privacyLocked'), value: 'locked' },
          { name: t('en', 'privacyHidden'), value: 'hidden' }
        )
    );
  } else if (action === 'region') {
    command.addStringOption((option) =>
      option
        .setName('value')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
        .addChoices(
          ...voiceRegionOptions.map(({ value, label }) => ({
            name: t('en', label),
            value
          }))
        )
    );
  } else if (action === 'preset') {
    command.addStringOption((option) =>
      option
        .setName('value')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
        .addChoices(
          { name: t('en', 'presetDuo'), value: 'duo' },
          { name: t('en', 'presetSquad'), value: 'squad' },
          { name: t('en', 'presetUnlimited'), value: 'unlimited' }
        )
    );
  } else if (action === 'trust' || action === 'untrust' || action === 'block' ||
    action === 'unblock' || action === 'kick' || action === 'transfer') {
    command.addUserOption((option) =>
      option
        .setName('member')
        .setDescription(t('en', optionDescriptionKey(action)))
        .setRequired(true)
    );
  }
  return command;
}

export const voiceCommand = voiceActions.reduce(
  (builder, action) => {
    builder.addSubcommand((command) => configureVoiceSubcommand(command, action));
    return builder;
  },
  new SlashCommandBuilder()
    .setName('voice')
    .setDescription(t('en', 'voiceCommandDescription'))
);

async function resolveVoiceContext(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase,
  action: VoiceAction
): Promise<{ context?: VoiceCommandContext; error?: TranslationKey }> {
  const guild = interaction.guild;
  if (!guild) {
    return { error: 'noVoiceChannel' };
  }

  const voiceState = guild.voiceStates?.cache.get(interaction.user.id);
  const cachedMember =
    voiceState?.member ?? guild.members.cache.get(interaction.user.id);
  const channelId = voiceState
    ? voiceState.channelId
    : cachedMember?.voice.channelId;
  if (!channelId) {
    return { error: 'noVoiceChannel' };
  }
  const member = cachedMember ?? (await guild.members.fetch(interaction.user.id));
  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.type !== ChannelType.GuildVoice) {
    return { error: 'noVoiceChannel' };
  }

  const active = loadActiveTempChannel(database.raw, channel.id, guild.id);
  const settings = loadGuildSettings(database.raw, guild.id);
  if (!active || !settings) {
    return { error: 'notConfigured' };
  }
  if (action === 'claim') {
    if (isHumanVoiceOccupant(guild, channel.id, active.owner_id)) {
      return { error: 'claimUnavailable' };
    }
  } else if (active.owner_id !== member.id) {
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

async function replyError(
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

export async function executeVoiceCommand(
  interaction: ChatInputCommandInteraction,
  database: BotDatabase,
  engine: VoiceEngine
): Promise<void> {
  const action = interaction.options.getSubcommand() as VoiceAction;
  const requestedLocale: Locale = interaction.guild
    ? loadGuildSettings(database.raw, interaction.guild.id)?.default_locale === 'ar'
      ? 'ar'
      : 'en'
    : 'en';
  if (!(voiceActions as readonly string[]).includes(action)) {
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

  let name: string | undefined;
  let limit: number | undefined;
  let target: GuildMember | undefined;
  let privacy: 'public' | 'locked' | 'hidden' | undefined;
  let region: string | undefined;
  if (action === 'name') {
    name = normalizeVoiceName(interaction.options.getString('value', true));
    if (!name) {
      await replyError(interaction, locale, 'invalidName');
      return;
    }
  } else if (action === 'limit') {
    limit = interaction.options.getInteger('value', true);
    if (!isValidVoiceLimit(limit)) {
      await replyError(interaction, locale, 'invalidLimit');
      return;
    }
  } else if (action === 'preset') {
    limit = getVoicePresetLimit(interaction.options.getString('value', true));
    if (limit === undefined) {
      await replyError(interaction, locale, 'errorGeneric');
      return;
    }
  } else if (action === 'privacy') {
    const value = interaction.options.getString('value', true);
    if (value !== 'public' && value !== 'locked' && value !== 'hidden') {
      await replyError(interaction, locale, 'errorGeneric');
      return;
    }
    privacy = value;
  } else if (action === 'region') {
    region = interaction.options.getString('value', true);
    if (!isVoiceRegion(region)) {
      await replyError(interaction, locale, 'errorGeneric');
      return;
    }
  } else if (action === 'trust' || action === 'untrust' || action === 'block' ||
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
    if (
      (action === 'kick' || action === 'transfer') &&
      !isHumanVoiceOccupant(guild, channel.id, target.id)
    ) {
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
      saveUserCreatorPreset(database.raw, member.id, guild.id, active.creator_channel_id, {
        channel_name: name
      });
    }, active.owner_id);
    await interaction.editReply({
      content: t(locale, renamed ? 'nameSaved' : 'renameCooldown')
    });
    return;
  }
  if ((action === 'limit' || action === 'preset') && limit !== undefined) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
      await channel.setUserLimit(limit);
      saveUserCreatorPreset(database.raw, member.id, guild.id, active.creator_channel_id, {
        user_limit: limit
      });
    });
    await interaction.editReply({
      content: t(locale, action === 'preset' ? 'presetSaved' : 'limitSaved')
    });
    return;
  }
  if (action === 'privacy' && privacy) {
    await applyChannelPrivacy(channel, settings, privacy, () => {
      saveUserCreatorPreset(database.raw, member.id, guild.id, active.creator_channel_id, {
        is_locked: Number(privacy === 'locked'),
        is_hidden: Number(privacy === 'hidden')
      });
    }, active.owner_id, { database, expectedOwnerId: active.owner_id });
    await interaction.editReply({ content: t(locale, 'privacySaved') });
    return;
  }
  if (action === 'region' && region) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, () =>
      channel.edit({ rtcRegion: region === 'automatic' ? null : region })
    );
    await interaction.editReply({ content: t(locale, 'regionSaved') });
    return;
  }
  if (action === 'claim') {
    const claimed = await engine.claimTempChannelOwnership(channel, member.id);
    if (!claimed) {
      await replyError(interaction, locale, 'claimUnavailable');
      return;
    }
    await interaction.editReply({ content: t(locale, 'ownerClaimed') });
    return;
  }
  if (action === 'transfer' && target) {
    await transferTempChannelOwnership(
      database,
      channel,
      active.owner_id,
      target.id,
      'ownershipTransferred',
      true
    );
    await interaction.editReply({ content: t(locale, 'ownerTransferred') });
    return;
  }
  if (action === 'trust' && target) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
      await ensureBotChannelPermissions(channel);
      await channel.permissionOverwrites.edit(target, { ViewChannel: true, Connect: true });
    });
    await interaction.editReply({ content: t(locale, 'trustSaved') });
    return;
  }
  if (action === 'untrust' && target) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, () =>
      removeMemberTrust(channel, target)
    );
    await interaction.editReply({ content: t(locale, 'untrustSaved') });
    return;
  }
  if (action === 'block' && target) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, async () => {
      await ensureBotChannelPermissions(channel);
      await channel.permissionOverwrites.edit(target, { ViewChannel: false, Connect: false });
      if (target.voice.channelId === channel.id) {
        await target.voice.setChannel(null, 'Blocked from temporary voice channel');
      }
    });
    await logGuildActivity(database, guild, 'memberBlocked', {
      channelId: channel.id,
      actorId: member.id,
      memberId: target.id
    });
    await interaction.editReply({ content: t(locale, 'blockSaved') });
    return;
  }
  if (action === 'unblock' && target) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, () =>
      removeMemberBlock(channel, target)
    );
    await logGuildActivity(database, guild, 'memberUnblocked', {
      channelId: channel.id,
      actorId: member.id,
      memberId: target.id
    });
    await interaction.editReply({ content: t(locale, 'unblockSaved') });
    return;
  }
  if (action === 'kick' && target) {
    await engine.withOwnedChannelMutation(channel, active.owner_id, () =>
      target.voice.setChannel(null, 'Kicked from temporary voice channel')
    );
    await logGuildActivity(database, guild, 'memberKicked', {
      channelId: channel.id,
      actorId: member.id,
      memberId: target.id
    });
    await interaction.editReply({ content: t(locale, 'kicked') });
    return;
  }
  if (action === 'delete') {
    const deleted = await engine.deleteTempChannel(
      channel,
      false,
      member.id,
      active.owner_id
    );
    await interaction.editReply({
      content: t(locale, deleted ? 'deleted' : 'deleteFailed')
    });
    return;
  }

  await interaction.editReply({ content: t(locale, 'errorGeneric') });
}
