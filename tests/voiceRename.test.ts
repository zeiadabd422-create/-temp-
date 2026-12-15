import { type VoiceChannel } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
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
});
