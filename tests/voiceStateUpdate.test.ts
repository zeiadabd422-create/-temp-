import { EventEmitter } from 'node:events';
import { Events, type Client, type Guild } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { registerVoiceStateUpdate } from '../src/discord/events/voiceStateUpdate';
import { VoiceEngine } from '../src/services/voiceEngine';

describe('voice state lifecycle registration', () => {
  it('reconciles on shard resume and clears its listeners and sweeper on cleanup', () => {
    const guild = { id: 'guild-1' } as Guild;
    const client = Object.assign(new EventEmitter(), {
      guilds: { cache: { values: () => [guild] } }
    }) as unknown as Client;
    const reconcileOnReady = vi.fn().mockResolvedValue(undefined);
    const engine = {
      reconcileOnReady,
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
    stop();
    expect(client.listenerCount(Events.VoiceStateUpdate)).toBe(0);
    expect(client.listenerCount(Events.ClientReady)).toBe(0);
    expect(client.listenerCount(Events.ShardResume)).toBe(0);
  });
});
