import { EventEmitter } from 'node:events';
import { Events, type Client, type Guild } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { registerVoiceStateUpdate } from '../src/discord/events/voiceStateUpdate';
import { VoiceEngine } from '../src/services/voiceEngine';

describe('voice state lifecycle registration', () => {
  it('reconciles and serves existing creator occupants on shard resume, then drains on cleanup', async () => {
    const guild = { id: 'guild-1' } as Guild;
    const client = Object.assign(new EventEmitter(), {
      guilds: { cache: { values: () => [guild] } }
    }) as unknown as Client;
    const reconcileOnReady = vi.fn().mockResolvedValue(undefined);
    const serveExistingCreatorOccupants = vi.fn().mockResolvedValue(undefined);
    const engine = {
      reconcileOnReady,
      serveExistingCreatorOccupants,
      waitForIdle: vi.fn().mockResolvedValue(undefined),
      handleVoiceStateUpdate: vi.fn().mockResolvedValue(undefined)
    } as unknown as VoiceEngine;
    const stop = registerVoiceStateUpdate(
      client,
      engine,
      new Logger('error', () => undefined)
    );

    client.emit(Events.ShardResume, 0, false);

    expect(reconcileOnReady).toHaveBeenCalledOnce();
    const reconciledGuilds = reconcileOnReady.mock.calls[0]?.[0];
    expect(reconciledGuilds ? [...reconciledGuilds] : []).toEqual([guild]);
    await vi.waitFor(() =>
      expect(serveExistingCreatorOccupants).toHaveBeenCalledWith([guild])
    );
    await stop();
    expect(client.listenerCount(Events.VoiceStateUpdate)).toBe(0);
    expect(client.listenerCount(Events.ClientReady)).toBe(0);
    expect(client.listenerCount(Events.ShardResume)).toBe(0);
  });
});
