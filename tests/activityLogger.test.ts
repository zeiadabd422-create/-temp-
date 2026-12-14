import { ChannelType, type Guild } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
import { createDiscordClient } from '../src/discord/client';
import { formatActivityLog, logGuildActivity } from '../src/services/activityLogger';

describe('activity log formatting', () => {
  it('formats localized moderation entries with a Discord relative timestamp', () => {
    const occurredAt = new Date('2026-01-02T03:04:05.000Z');

    expect(
      formatActivityLog(
        'en',
        'memberBlocked',
        { channelId: 'voice-1', actorId: 'owner-1', memberId: 'member-1' },
        occurredAt
      )
    ).toBe(
      '<@owner-1> blocked <@member-1> in <#voice-1> · <t:1767323045:R>'
    );
    expect(
      formatActivityLog(
        'ar',
        'channelDeletedEmpty',
        { channelId: 'voice-2' },
        occurredAt
      )
    ).toBe('تم حذف القناة الصوتية المؤقتة الفارغة <#voice-2> · <t:1767323045:R>');
  });
});

describe('activity logger invalid-channel cleanup', () => {
  it('disables mention parsing for activity log messages', async () => {
    const database = new BotDatabase(':memory:');
    try {
      database.updateGuildConfiguration('guild-1', { log_channel_id: 'log-1' });
      const send = vi.fn().mockResolvedValue(undefined);
      const channel = { id: 'log-1', type: ChannelType.GuildText, send };
      const guild = {
        id: 'guild-1',
        channels: { cache: new Map([['log-1', channel]]) }
      } as unknown as Guild;

      await logGuildActivity(
        database,
        guild,
        'memberBlocked',
        { channelId: 'voice-1', actorId: 'actor-1', memberId: 'member-1' }
      );

      expect(send).toHaveBeenCalledWith(expect.objectContaining({
        content: expect.stringMatching(/^<@actor-1> blocked <@member-1> in <#voice-1> · <t:/),
        allowedMentions: { parse: [] }
      }));
      expect(createDiscordClient().options.allowedMentions).toEqual({ parse: [] });
    } finally {
      database.close();
    }
  });

  it.each([10003, 50001, 50013])(
    'clears a configured log channel when Discord returns %i',
    async (code) => {
      const database = new BotDatabase(':memory:');
      try {
        database.updateGuildConfiguration('guild-1', { log_channel_id: 'log-1' });
        const send = vi.fn().mockRejectedValue(
          Object.assign(new Error('Discord API error'), { code })
        );
        const channel = {
          id: 'log-1',
          type: ChannelType.GuildText,
          send
        };
        const guild = {
          id: 'guild-1',
          channels: { cache: new Map([['log-1', channel]]) }
        } as unknown as Guild;

        await logGuildActivity(
          database,
          guild,
          'channelCreated',
          { channelId: 'temp-1', ownerId: 'owner-1' },
          new Logger('error', () => undefined)
        );
        await logGuildActivity(
          database,
          guild,
          'channelCreated',
          { channelId: 'temp-1', ownerId: 'owner-1' },
          new Logger('error', () => undefined)
        );

        expect(send).toHaveBeenCalledOnce();
        expect(
          database.raw
            .prepare('SELECT log_channel_id FROM guild_settings WHERE guild_id = ?')
            .get('guild-1')
        ).toEqual({ log_channel_id: null });
      } finally {
        database.close();
      }
    }
  );
});
