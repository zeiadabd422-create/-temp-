import { EventEmitter } from 'node:events';
import type { Client } from 'discord.js';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../src/core/logger';
import { BotDatabase } from '../src/database/db';
import {
  createShutdownHandler,
  registerUnhandledRejectionHandler
} from '../src/index';

describe('process lifecycle', () => {
  it('waits for handlers to drain before destroying Discord and closing SQLite', async () => {
    const database = new BotDatabase(':memory:');
    const order: string[] = [];
    const originalClose = database.close.bind(database);
    const close = vi.spyOn(database, 'close').mockImplementation(() => {
      order.push('database');
      originalClose();
    });
    const client = {
      destroy: vi.fn(() => order.push('client'))
    } as unknown as Client;
    const stopHandler = vi.fn(async () => {
      await Promise.resolve();
      order.push('sweeper');
    });
    const shutdown = createShutdownHandler(
      client as ReturnType<typeof import('../src/discord/client').createDiscordClient>,
      database,
      [stopHandler],
      new Logger('error', () => undefined)
    );

    const firstShutdown = shutdown();
    const secondShutdown = shutdown();
    expect(secondShutdown).toBe(firstShutdown);
    expect(order).toEqual([]);
    await firstShutdown;

    expect(order).toEqual(['sweeper', 'client', 'database']);
    expect(stopHandler).toHaveBeenCalledOnce();
    expect(client.destroy).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(() => database.raw.prepare('SELECT 1').get()).toThrow();
  });

  it('logs unhandled rejection context without terminating the process', () => {
    const processTarget = new EventEmitter() as unknown as NodeJS.Process;
    const write = vi.fn();
    const logger = new Logger('error', write);
    const unregister = registerUnhandledRejectionHandler(logger, processTarget);

    processTarget.emit('unhandledRejection', new Error('recoverable failure'), Promise.resolve());

    expect(write).toHaveBeenCalledOnce();
    expect(JSON.parse(write.mock.calls[0][0])).toMatchObject({
      level: 'error',
      message: 'Unhandled promise rejection.',
      metadata: {
        reason: { name: 'Error', message: 'recoverable failure' },
        promiseType: 'Promise'
      }
    });
    unregister();
    processTarget.emit('unhandledRejection', new Error('ignored'), Promise.resolve());
    expect(write).toHaveBeenCalledOnce();
  });
});
