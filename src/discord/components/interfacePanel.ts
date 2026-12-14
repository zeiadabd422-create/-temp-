import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  StringSelectMenuBuilder,
  UserSelectMenuBuilder,
  type MessageCreateOptions
} from 'discord.js';
import { t, type Locale, type TranslationKey } from '../../core/i18n';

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
  ['name', 'limit', 'privacy', 'trust', 'untrust'],
  ['block', 'unblock', 'kick', 'claim', 'transfer'],
  ['region', 'chat', 'delete']
];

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

const dangerActions = new Set<PanelAction>(['block', 'kick', 'delete']);

export function createInterfacePanel(
  locale: Locale | string,
  panelColor: string
): MessageCreateOptions {
  const color = /^#[\da-f]{6}$/i.test(panelColor)
    ? Number.parseInt(panelColor.slice(1), 16)
    : 0x5865f2;

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(t(locale, 'panelTitle'))
    .setDescription(t(locale, 'panelDescription'));

  const components = buttonRows.map((actions) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      ...actions.map((action) =>
        new ButtonBuilder()
          .setCustomId(`tv:${action}`)
          .setLabel(t(locale, buttonLabels[action]))
          .setStyle(dangerActions.has(action) ? ButtonStyle.Danger : ButtonStyle.Secondary)
      )
    )
  );

  return { embeds: [embed], components };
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
        { label: t(locale, 'regionAutomatic'), value: 'automatic' },
        { label: t(locale, 'regionBrazil'), value: 'brazil' },
        { label: t(locale, 'regionHongKong'), value: 'hongkong' },
        { label: t(locale, 'regionIndia'), value: 'india' },
        { label: t(locale, 'regionJapan'), value: 'japan' },
        { label: t(locale, 'regionRotterdam'), value: 'rotterdam' },
        { label: t(locale, 'regionSingapore'), value: 'singapore' },
        { label: t(locale, 'regionSouthAfrica'), value: 'southafrica' },
        { label: t(locale, 'regionSydney'), value: 'sydney' },
        { label: t(locale, 'regionUSCentral'), value: 'us-central' },
        { label: t(locale, 'regionUSEast'), value: 'us-east' },
        { label: t(locale, 'regionUSSouth'), value: 'us-south' },
        { label: t(locale, 'regionUSWest'), value: 'us-west' }
      )
  );
}
