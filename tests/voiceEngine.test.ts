import { afterEach, describe, expect, it } from 'vitest';
import { BotDatabase } from '../src/database/db';
import {
  ChannelDeletionLocks,
  formatChannelName,
  loadUserCreatorPreset,
  shouldDeleteEmptyChannel
} from '../src/services/voiceEngine';

let database: BotDatabase | undefined;

afterEach(() => {
  database?.close();
  database = undefined;
});

describe('voice engine helpers', () => {
  it('formats all supported default channel name placeholders', () => {
    expect(
      formatChannelName("{user}-{username}-{tag}-{count}", {
        user: 'Display Name',
        username: 'name',
        tag: 'name#1234',
        count: 7
      })
    ).toBe('Display Name-name-name#1234-7');
  });

  it('loads a saved preset only for its matching creator channel', () => {
    database = new BotDatabase(':memory:');
    database.createCreatorChannel({
      channel_id: 'creator-1',
      guild_id: 'guild-1',
      category_id: 'category-1',
      default_name: 'Games {user}',
      default_limit: 4
    });
    database.createCreatorChannel({
      channel_id: 'creator-2',
      guild_id: 'guild-1',
      category_id: 'category-2',
      default_name: 'Music {user}',
      default_limit: 8
    });
    const insertPreset = database.raw.prepare(
      `INSERT INTO user_creator_presets
        (user_id, guild_id, creator_channel_id, channel_name, user_limit,
         is_locked, is_hidden, updated_at_utc)
       VALUES (?, ?, ?, ?, ?, 0, 0, ?)`
    );
    insertPreset.run('user-1', 'guild-1', 'creator-1', 'Games', 5, '2026-01-01T00:00:00.000Z');
    insertPreset.run('user-1', 'guild-1', 'creator-2', 'Music', 2, '2026-01-01T00:00:00.000Z');

    expect(loadUserCreatorPreset(database.raw, 'user-1', 'guild-1', 'creator-1')).toMatchObject({
      channel_name: 'Games',
      user_limit: 5
    });
    expect(loadUserCreatorPreset(database.raw, 'user-1', 'guild-1', 'creator-2')).toMatchObject({
      channel_name: 'Music',
      user_limit: 2
    });
    expect(
      database.raw
        .prepare(
          `SELECT category_id, default_name, default_limit
           FROM creator_channels WHERE channel_id = ?`
        )
        .get('creator-1')
    ).toEqual({
      category_id: 'category-1',
      default_name: 'Games {user}',
      default_limit: 4
    });
  });

  it('enables built-in voice chat panels by default', () => {
    database = new BotDatabase(':memory:');
    const column = database.raw
      .prepare('PRAGMA table_info(guild_settings)')
      .all()
      .find((entry) => (entry as { name?: string }).name === 'voice_chat_interface_enabled');

    expect(column).toBeDefined();
    database.raw
      .prepare(
        'INSERT INTO guild_settings (guild_id, updated_at_utc) VALUES (?, ?)'
      )
      .run('guild-1', '2026-01-01T00:00:00.000Z');
    const settings = database.raw
      .prepare('SELECT voice_chat_interface_enabled FROM guild_settings WHERE guild_id = ?')
      .get('guild-1') as { voice_chat_interface_enabled: number };

    expect(settings.voice_chat_interface_enabled).toBe(1);
  });

  it('deletes only tracked channels that are empty', () => {
    expect(shouldDeleteEmptyChannel(true, 0)).toBe(true);
    expect(shouldDeleteEmptyChannel(true, 1)).toBe(false);
    expect(shouldDeleteEmptyChannel(false, 0)).toBe(false);
  });

  it('suppresses a concurrent duplicate deletion and releases its lock afterward', async () => {
    const locks = new ChannelDeletionLocks();
    let releaseFirstAction = (): void => {};
    let firstActionStarted = (): void => {};
    const firstStarted = new Promise<void>((resolve) => {
      firstActionStarted = resolve;
    });
    const firstActionGate = new Promise<void>((resolve) => {
      releaseFirstAction = resolve;
    });

    const first = locks.run('channel-1', async () => {
      firstActionStarted();
      await firstActionGate;
      return true;
    });
    await firstStarted;

    expect(await locks.run('channel-1', async () => true)).toBe(false);
    releaseFirstAction();
    expect(await first).toBe(true);
    expect(await locks.run('channel-1', async () => true)).toBe(true);
  });
});
