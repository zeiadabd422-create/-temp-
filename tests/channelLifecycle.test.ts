import { EventEmitter } from 'node:events';
import {
  Events,
  type Client,
  type Guild,
  type NonThreadGuildBasedChannel
} from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
import { registerChannelLifecycle } from '../src/discord/events/channelLifecycle';
import { VoiceEngine } from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

function insertPreset(guildId: string, creatorChannelId: string): void {
  database?.raw
    .prepare(
      `INSERT INTO user_creator_presets
        (user_id, guild_id, creator_channel_id, channel_name, user_limit,
         is_locked, is_hidden, updated_at_utc)
       VALUES ('user-1', ?, ?, NULL, NULL, 0, 0, ?)`
    )
    .run(guildId, creatorChannelId, new Date().toISOString());
}

function deletedChannel(
  id: string,
  guildId: string
): NonThreadGuildBasedChannel {
  return {
    id,
    guildId,
    isDMBased: () => false
  } as unknown as NonThreadGuildBasedChannel;
}

describe('channel lifecycle cleanup', () => {
  it('cleans deleted voice and creator channel records and detaches deleted categories', async () => {
    database = new BotDatabase(':memory:');
    database.createCreatorChannel({
      channel_id: 'creator-1',
      guild_id: 'guild-1',
      category_id: null,
      default_name: 'Room',
      default_limit: 0
    });
    database.createCreatorChannel({
      channel_id: 'creator-2',
      guild_id: 'guild-1',
      category_id: 'category-1',
      default_name: 'Other room',
      default_limit: 0
    });
    database.updateGuildConfiguration('guild-1', { log_channel_id: 'category-1' });
    database.raw
      .prepare('UPDATE creator_channels SET interface_channel_id = ?, interface_message_id = ? WHERE channel_id = ?')
      .run('category-1', 'message-1', 'creator-2');
    database.raw
      .prepare(
        `INSERT INTO active_temp_channels
          (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
         VALUES ('temp-1', 'guild-1', 'creator-1', 'owner-1', ?)`
      )
      .run(new Date().toISOString());
    insertPreset('guild-1', 'creator-1');

    const client = new EventEmitter() as unknown as Client;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    const stop = registerChannelLifecycle(client, database, engine);

    client.emit(Events.ChannelDelete, deletedChannel('temp-1', 'guild-1'));
    await vi.waitFor(() =>
      expect(
        database?.raw
          .prepare('SELECT channel_id FROM active_temp_channels WHERE channel_id = ?')
          .get('temp-1')
      ).toBeUndefined()
    );
    expect(
      database.raw
        .prepare('SELECT channel_id FROM creator_channels WHERE channel_id = ?')
        .get('creator-1')
    ).toBeDefined();

    client.emit(Events.ChannelDelete, deletedChannel('creator-1', 'guild-1'));
    client.emit(Events.ChannelDelete, deletedChannel('category-1', 'guild-1'));
    await vi.waitFor(() =>
      expect(
        database?.raw
          .prepare('SELECT channel_id FROM creator_channels WHERE channel_id = ?')
          .get('creator-1')
      ).toBeUndefined()
    );
    expect(
      database.raw
        .prepare('SELECT creator_channel_id FROM user_creator_presets WHERE guild_id = ?')
        .all('guild-1')
    ).toEqual([]);
    expect(
      database.raw
        .prepare('SELECT category_id FROM creator_channels WHERE channel_id = ?')
        .get('creator-2')
    ).toEqual({ category_id: null });
    expect(
      database.raw
        .prepare('SELECT interface_channel_id, interface_message_id FROM creator_channels WHERE channel_id = ?')
        .get('creator-2')
    ).toEqual({ interface_channel_id: null, interface_message_id: null });
    expect(
      database.raw
        .prepare('SELECT log_channel_id FROM guild_settings WHERE guild_id = ?')
        .get('guild-1')
    ).toEqual({ log_channel_id: null });
    await stop();
  });

  it('removes all records for a deleted guild without affecting another guild', async () => {
    database = new BotDatabase(':memory:');
    for (const guildId of ['guild-1', 'guild-2']) {
      database.updateGuildConfiguration(guildId, { default_locale: 'en' });
      database.createCreatorChannel({
        channel_id: `creator-${guildId}`,
        guild_id: guildId,
        category_id: null,
        default_name: 'Room',
        default_limit: 0
      });
      database.raw
        .prepare(
          `INSERT INTO active_temp_channels
            (channel_id, guild_id, creator_channel_id, owner_id, created_at_utc)
           VALUES (?, ?, ?, 'owner-1', ?)`
        )
        .run(`temp-${guildId}`, guildId, `creator-${guildId}`, new Date().toISOString());
      insertPreset(guildId, `creator-${guildId}`);
    }

    const client = new EventEmitter() as unknown as Client;
    const engine = new VoiceEngine(database, new Logger('error', () => undefined));
    const stop = registerChannelLifecycle(client, database, engine);

    client.emit(Events.GuildDelete, { id: 'guild-1' } as Guild);

    await vi.waitFor(() =>
      expect(
        database?.raw
          .prepare('SELECT guild_id FROM guild_settings WHERE guild_id = ?')
          .get('guild-1')
      ).toBeUndefined()
    );
    expect(
      database.raw
        .prepare('SELECT guild_id FROM guild_settings ORDER BY guild_id')
        .all()
    ).toEqual([{ guild_id: 'guild-2' }]);
    expect(
      database.raw
        .prepare('SELECT guild_id FROM active_temp_channels ORDER BY guild_id')
        .all()
    ).toEqual([{ guild_id: 'guild-2' }]);
    expect(
      database.raw
        .prepare('SELECT guild_id FROM creator_channels ORDER BY guild_id')
        .all()
    ).toEqual([{ guild_id: 'guild-2' }]);
    expect(
      database.raw
        .prepare('SELECT guild_id FROM user_creator_presets ORDER BY guild_id')
        .all()
    ).toEqual([{ guild_id: 'guild-2' }]);
    await stop();
  });
});
