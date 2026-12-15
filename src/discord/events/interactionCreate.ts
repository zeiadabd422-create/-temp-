import {
  ActionRowBuilder,
  ButtonInteraction,
  ChannelType,
  Events,
  ModalBuilder,
  StringSelectMenuInteraction,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Interaction,
  type RepliableInteraction,
  type VoiceChannel
} from 'discord.js';
import { t, type Locale, type TranslationKey } from '../../core/i18n';
import { normalizeArabicIndicDigits, normalizeVoiceName } from '../../core/voice';
import { isVoiceRegion } from '../../core/voiceRegions';
import { Logger, logger as defaultLogger } from '../../core/logger';
import { BotDatabase } from '../../database/db';
import { createPrivacySelect, createRegionSelect, createUserSelect } from '../components/interfacePanel';
import { executePanelCommand } from '../commands/panel';
import { executeCreatorCommand } from '../commands/creator';
import { executeSettingsCommand } from '../commands/settings';
import { executeSetupCommand } from '../commands/setup';
import { executeVoiceCommand } from '../commands/voice';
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
  type ActiveTempChannelRecord,
  type GuildSettingsRecord,
  type UserCreatorPresetRecord,
  VoiceEngine
} from '../../services/voiceEngine';
import { logGuildActivity } from '../../services/activityLogger';

type GuildComponentInteraction =
  | ButtonInteraction
  | StringSelectMenuInteraction
  | UserSelectMenuInteraction
  | import('discord.js').ModalSubmitInteraction;

interface ControlContext {
  guild: Guild;
  member: GuildMember;
  channel: VoiceChannel;
  active: ActiveTempChannelRecord;
  settings: GuildSettingsRecord;
  locale: Locale;
}

function getLocale(locale: string): Locale {
  return locale === 'ar' ? 'ar' : 'en';
}

function getInteractionLocale(
  interaction: Interaction,
  database: BotDatabase
): Locale {
  const guildId = interaction.guildId;
  if (!guildId) {
    return 'en';
  }

  return getLocale(loadGuildSettings(database.raw, guildId)?.default_locale ?? 'en');
}

async function resolveContext(
  interaction: GuildComponentInteraction,
  database: BotDatabase,
  requestedChannelId?: string,
  claim = false
): Promise<{ context?: ControlContext; error?: TranslationKey }> {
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
  if (!channelId || (requestedChannelId && requestedChannelId !== channelId)) {
    return { error: 'noVoiceChannel' };
  }
  const member = cachedMember ?? (await guild.members.fetch(interaction.user.id));

  const channel = guild.channels.cache.get(channelId);
  if (!channel || channel.type !== ChannelType.GuildVoice) {
    return { error: 'noVoiceChannel' };
  }

  const active = loadActiveTempChannel(database.raw, channel.id, guild.id);
  if (!active) {
    return { error: 'notConfigured' };
  }

  const settings = loadGuildSettings(database.raw, guild.id);
  if (!settings) {
    return { error: 'notConfigured' };
  }
  const locale = getLocale(settings.default_locale);

  if (claim) {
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
      locale
    }
  };
}

async function sendError(
  interaction: RepliableInteraction,
  content: string
): Promise<void> {
  if (interaction.deferred) {
    await interaction.editReply({ content, components: [] });
  } else if (interaction.replied) {
    await interaction.followUp({ content, ephemeral: true });
  } else {
    await interaction.reply({ content, ephemeral: true });
  }
}

async function sendSuccess(
  interaction: RepliableInteraction,
  content: string
): Promise<void> {
  if (interaction.deferred) {
    await interaction.editReply({ content });
  } else {
    await interaction.reply({ content, ephemeral: true });
  }
}

function localized(locale: Locale, key: TranslationKey): string {
  return t(locale, key);
}

function parseChannelId(customId: string): string | undefined {
  return customId.split(':')[2];
}

function createTextModal(
  action: 'name' | 'limit',
  channelId: string,
  locale: Locale
): ModalBuilder {
  const isName = action === 'name';
  const input = new TextInputBuilder()
    .setCustomId(isName ? 'channelName' : 'userLimit')
    .setLabel(
      t(locale, isName ? 'modalNameLabel' : 'modalLimitLabel')
    )
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(isName ? 100 : 2)
    .setPlaceholder(t(locale, isName ? 'modalNamePlaceholder' : 'modalLimitPlaceholder'));

  if (!isName) {
    input.setMinLength(1);
  }

  return new ModalBuilder()
    .setCustomId(`tv:${action}:${channelId}`)
    .setTitle(t(locale, isName ? 'modalNameTitle' : 'modalLimitTitle'))
    .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
}

async function handleButton(
  interaction: ButtonInteraction,
  database: BotDatabase,
  engine: VoiceEngine
): Promise<void> {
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
      content: t(getInteractionLocale(interaction, database), 'errorGeneric'),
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
    await sendError(interaction, t(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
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
      components: [createPrivacySelect(channel.id, locale)],
      ephemeral: true
    });
    return;
  }

  if (
    action === 'trust' ||
    action === 'untrust' ||
    action === 'block' ||
    action === 'unblock' ||
    action === 'kick' ||
    action === 'transfer'
  ) {
    await interaction.reply({
      content: localized(locale, 'selectUser'),
      components: [createUserSelect(action, channel.id, locale)],
      ephemeral: true
    });
    return;
  }

  if (action === 'region') {
    await interaction.reply({
      content: localized(locale, 'regionLabel'),
      components: [createRegionSelect(channel.id, locale)],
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
    const enabled = await engine.toggleControlPanel(
      channel,
      settings,
      context.active.owner_id
    );
    await sendSuccess(
      interaction,
      localized(locale, enabled ? 'chatEnabled' : 'chatDisabled')
    );
    return;
  }

  if (action === 'delete') {
    const deleted = await engine.deleteTempChannel(
      channel,
      false,
      context.member.id,
      context.active.owner_id
    );
    if (!deleted) {
      throw new Error('The temporary channel could not be deleted.');
    }
    await sendSuccess(interaction, localized(locale, 'deleted'));
  }
}

async function handleModal(
  interaction: import('discord.js').ModalSubmitInteraction,
  database: BotDatabase,
  engine: VoiceEngine
): Promise<void> {
  const [, action, channelId] = interaction.customId.split(':');
  if ((action !== 'name' && action !== 'limit') || !channelId) {
    await sendError(
      interaction,
      t(getInteractionLocale(interaction, database), 'errorGeneric')
    );
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const { context, error } = await resolveContext(interaction, database, channelId);
  if (!context) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
    return;
  }

  const { locale, channel, active, settings, member } = context;

  if (action === 'name') {
    const name = normalizeVoiceName(interaction.fields.getTextInputValue('channelName'));
    if (!name) {
      await sendError(interaction, localized(locale, 'invalidName'));
      return;
    }
    if (settings.allow_rename !== 1) {
      await sendError(interaction, localized(locale, 'renameDisabled'));
      return;
    }

    const renamed = await engine.renameTemporaryChannel(channel, name, () => {
      saveUserCreatorPreset(database.raw, member.id, context.guild.id, active.creator_channel_id, {
        channel_name: name
      });
    }, active.owner_id);
    await sendSuccess(
      interaction,
      localized(locale, renamed ? 'nameSaved' : 'renameCooldown')
    );
    return;
  }

  const limitValue = normalizeArabicIndicDigits(
    interaction.fields.getTextInputValue('userLimit').trim()
  );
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
    saveUserCreatorPreset(database.raw, member.id, context.guild.id, active.creator_channel_id, {
      user_limit: userLimit
    });
  });
  await sendSuccess(interaction, localized(locale, 'limitSaved'));
}

async function handlePrivacySelection(
  interaction: StringSelectMenuInteraction,
  database: BotDatabase
): Promise<void> {
  await interaction.deferReply({ ephemeral: true });
  const channelId = parseChannelId(interaction.customId);
  if (!channelId) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), 'errorGeneric'));
    return;
  }

  const { context, error } = await resolveContext(interaction, database, channelId);
  if (!context) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
    return;
  }

  const privacy = interaction.values[0];
  if (privacy !== 'public' && privacy !== 'locked' && privacy !== 'hidden') {
    await sendError(interaction, localized(context.locale, 'errorGeneric'));
    return;
  }

  await applyChannelPrivacy(context.channel, context.settings, privacy, () => {
    const changes: Partial<
      Pick<UserCreatorPresetRecord, 'is_locked' | 'is_hidden'>
    > = {
      is_locked: Number(privacy === 'locked'),
      is_hidden: Number(privacy === 'hidden')
    };
    saveUserCreatorPreset(
      database.raw,
      context.member.id,
      context.guild.id,
      context.active.creator_channel_id,
      changes
    );
  }, context.active.owner_id, { database, expectedOwnerId: context.active.owner_id });
  await sendSuccess(interaction, localized(context.locale, 'privacySaved'));
}

async function handleRegionSelection(
  interaction: StringSelectMenuInteraction,
  database: BotDatabase,
  engine: VoiceEngine
): Promise<void> {
  await interaction.deferReply({ ephemeral: true });
  const channelId = parseChannelId(interaction.customId);
  if (!channelId) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), 'errorGeneric'));
    return;
  }

  const { context, error } = await resolveContext(interaction, database, channelId);
  if (!context) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
    return;
  }

  const region = interaction.values[0];
  if (!region || !isVoiceRegion(region)) {
    await sendError(interaction, localized(context.locale, 'errorGeneric'));
    return;
  }

  await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () =>
    context.channel.edit({ rtcRegion: region === 'automatic' ? null : region })
  );
  await sendSuccess(interaction, localized(context.locale, 'regionSaved'));
}

async function handleUserSelection(
  interaction: UserSelectMenuInteraction,
  database: BotDatabase,
  engine: VoiceEngine
): Promise<void> {
  const [, action, channelId] = interaction.customId.split(':');
  if (!channelId) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), 'errorGeneric'));
    return;
  }

  const validActions = new Set(['trust', 'untrust', 'block', 'unblock', 'kick', 'transfer']);
  if (!action || !validActions.has(action)) {
    await sendError(
      interaction,
      t(getInteractionLocale(interaction, database), 'errorGeneric')
    );
    return;
  }

  await interaction.deferReply({ ephemeral: true });
  const { context, error } = await resolveContext(interaction, database, channelId);
  if (!context) {
    await sendError(interaction, t(getInteractionLocale(interaction, database), error ?? 'errorGeneric'));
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

  const isInChannel = isHumanVoiceOccupant(context.guild, context.channel.id, targetId);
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
      await engine.withOwnedChannelMutation(
        context.channel,
        context.active.owner_id,
        async () => {
          await ensureBotChannelPermissions(context.channel);
          await context.channel.permissionOverwrites.edit(target, {
            ViewChannel: true,
            Connect: true
          });
        }
      );
      await sendSuccess(interaction, localized(context.locale, 'trustSaved'));
      return;
    case 'untrust':
      await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () =>
        removeMemberTrust(context.channel, target)
      );
      await sendSuccess(interaction, localized(context.locale, 'untrustSaved'));
      return;
    case 'block':
      await engine.withOwnedChannelMutation(
        context.channel,
        context.active.owner_id,
        async () => {
          await ensureBotChannelPermissions(context.channel);
          await context.channel.permissionOverwrites.edit(target, {
            ViewChannel: false,
            Connect: false
          });
          if (target.voice.channelId === context.channel.id) {
            await target.voice.setChannel(null, 'Blocked from temporary voice channel');
          }
        }
      );
      await logGuildActivity(database, context.guild, 'memberBlocked', {
        channelId: context.channel.id,
        actorId: context.member.id,
        memberId: target.id
      });
      await sendSuccess(interaction, localized(context.locale, 'blockSaved'));
      return;
    case 'unblock':
      await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () =>
        removeMemberBlock(context.channel, target)
      );
      await logGuildActivity(database, context.guild, 'memberUnblocked', {
        channelId: context.channel.id,
        actorId: context.member.id,
        memberId: target.id
      });
      await sendSuccess(interaction, localized(context.locale, 'unblockSaved'));
      return;
    case 'kick':
      await engine.withOwnedChannelMutation(context.channel, context.active.owner_id, () =>
        target.voice.setChannel(null, 'Kicked from temporary voice channel')
      );
      await logGuildActivity(database, context.guild, 'memberKicked', {
        channelId: context.channel.id,
        actorId: context.member.id,
        memberId: target.id
      });
      await sendSuccess(interaction, localized(context.locale, 'kicked'));
      return;
    case 'transfer':
      await transferTempChannelOwnership(
        database,
        context.channel,
        context.active.owner_id,
        target.id,
        'ownershipTransferred',
        true
      );
      await sendSuccess(interaction, localized(context.locale, 'ownerTransferred'));
      return;
    default:
      return;
  }
}

async function dispatchInteraction(
  interaction: Interaction,
  database: BotDatabase,
  engine: VoiceEngine,
  log: Logger
): Promise<void> {
  if (interaction.isChatInputCommand()) {
    if (interaction.commandName === 'setup') {
      await executeSetupCommand(interaction, database, log);
    } else if (interaction.commandName === 'panel') {
      await executePanelCommand(interaction, database);
    } else if (interaction.commandName === 'voice') {
      await executeVoiceCommand(interaction, database, engine);
    } else if (interaction.commandName === 'settings') {
      await executeSettingsCommand(interaction, database);
    } else if (interaction.commandName === 'creator') {
      await executeCreatorCommand(interaction, database, log);
    } else {
      await interaction.reply({
        content: t(getInteractionLocale(interaction, database), 'errorGeneric'),
        ephemeral: true
      });
    }
    return;
  }

  if (interaction.isButton()) {
    if (interaction.customId.startsWith('tv:')) {
      await handleButton(interaction, database, engine);
    }
  } else if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith('tv:')) {
      await handleModal(interaction, database, engine);
    }
  } else if (interaction.isStringSelectMenu()) {
    if (interaction.customId.startsWith('tv:privacy:')) {
      await handlePrivacySelection(interaction, database);
    } else if (interaction.customId.startsWith('tv:region:')) {
      await handleRegionSelection(interaction, database, engine);
    } else if (interaction.customId.startsWith('tv:')) {
      await sendError(
        interaction,
        t(getInteractionLocale(interaction, database), 'errorGeneric')
      );
    }
  } else if (interaction.isUserSelectMenu()) {
    if (interaction.customId.startsWith('tv:')) {
      await handleUserSelection(interaction, database, engine);
    }
  }
}

export function registerInteractionCreate(
  client: Client,
  database: BotDatabase,
  engine: VoiceEngine,
  log: Logger = defaultLogger
): () => Promise<void> {
  let stopping = false;
  const pendingTasks = new Set<Promise<void>>();
  const onInteractionCreate = (interaction: Interaction): void => {
    if (stopping) {
      return;
    }
    const task = dispatchInteraction(interaction, database, engine, log).catch(async (error: unknown) => {
      log.error('Interaction handling failed.', {
        interactionId: interaction.id,
        guildId: interaction.guildId,
        error
      });

      if (interaction.isRepliable()) {
        try {
          await sendError(
            interaction,
            t(getInteractionLocale(interaction, database), 'errorGeneric')
          );
        } catch (replyError) {
          log.error('Failed to send an interaction error response.', {
            interactionId: interaction.id,
            error: replyError
          });
        }
      }
    });
    pendingTasks.add(task);
    void task.then(
      () => pendingTasks.delete(task),
      () => pendingTasks.delete(task)
    );
  };
  client.on(Events.InteractionCreate, onInteractionCreate);
  return async () => {
    stopping = true;
    client.off(Events.InteractionCreate, onInteractionCreate);
    await Promise.all([...pendingTasks]);
  };
}
