import { ChannelType, type ChatInputCommandInteraction, type Guild, type GuildMember, type VoiceChannel } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
import { executeVoiceCommand } from '../src/discord/commands/voice';
import { t } from '../src/core/i18n';
import { VoiceEngine } from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe('rename cooldown response', () => {
  it('does not count failed Discord renames against the quota', async () => {
    database = new BotDatabase(':memory:');
    const failRename = vi.fn()
      .mockRejectedValueOnce(new Error('Discord unavailable'))
      .mockResolvedValue(undefined);
    const channel = {
      id: 'temp-rename-retry',
      guild: { id: 'guild-1' },
      setName: failRename
    } as unknown as VoiceChannel;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));

    await expect(engine.renameTemporaryChannel(channel, 'Failed')).rejects.toThrow(
      'Discord unavailable'
    );
    await expect(engine.renameTemporaryChannel(channel, 'First')).resolves.toBe(true);
    await expect(engine.renameTemporaryChannel(channel, 'Second')).resolves.toBe(true);
    await expect(engine.renameTemporaryChannel(channel, 'Third')).resolves.toBe(false);
    expect(failRename).toHaveBeenCalledTimes(3);
  });

  it('replies with the configured guild locale instead of calling Discord again', async () => {
    database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', { default_locale: 'ar' });
    database.createCreatorChannel({
      channel_id: 'creator-1',
      guild_id: 'guild-1',
      category_id: null,
      default_name: 'Room',
      default_limit: 0
    });
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());

    const member = {
      id: 'owner-1',
      user: { bot: false },
      voice: { channelId: 'temp-1' }
    } as unknown as GuildMember;
    const setName = vi.fn().mockResolvedValue(undefined);
    const channel = {
      id: 'temp-1',
      type: ChannelType.GuildVoice,
      guild: { id: 'guild-1' },
      setName
    } as unknown as VoiceChannel;
    const guild = {
      id: 'guild-1',
      members: { cache: new Map([['owner-1', member]]) },
      channels: { cache: new Map([['temp-1', channel]]) }
    } as unknown as Guild;
    Object.assign(channel, { guild });

    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    await engine.renameTemporaryChannel(channel, 'First');
    await engine.renameTemporaryChannel(channel, 'Second');
    const editReply = vi.fn().mockResolvedValue({});
    const interaction = {
      guild,
      user: { id: 'owner-1' },
      options: {
        getSubcommand: () => 'name',
        getString: () => 'Third'
      },
      deferReply: vi.fn().mockResolvedValue(undefined),
      editReply
    } as unknown as ChatInputCommandInteraction;

    await executeVoiceCommand(interaction, database, engine);

    expect(setName).toHaveBeenCalledTimes(2);
    expect(editReply).toHaveBeenCalledWith({ content: t('ar', 'renameCooldown') });
  });
});
