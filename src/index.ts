import { loadEnv } from './config/env';
import { createDiscordClient } from './discord/client';
import { BotDatabase } from './database/db';
import { Logger } from './core/logger';
import { registerInteractionCreate } from './discord/events/interactionCreate';
import { registerChannelLifecycle } from './discord/events/channelLifecycle';
import { registerVoiceStateUpdate } from './discord/events/voiceStateUpdate';
import { VoiceEngine } from './services/voiceEngine';

export function createShutdownHandler(
  client: ReturnType<typeof createDiscordClient>,
  database: BotDatabase,
  stopHandlers: Array<() => void | Promise<void>>,
  log: Logger
): () => Promise<void> {
  let shutdownTask: Promise<void> | undefined;
  return () => {
    if (shutdownTask) {
      return shutdownTask;
    }

    shutdownTask = (async () => {
      const stopTasks: Promise<void>[] = [];
      for (const stopHandler of stopHandlers) {
        try {
          stopTasks.push(
            Promise.resolve(stopHandler()).catch((error: unknown) => {
              log.error('Failed to stop an application handler during shutdown.', { error });
            })
          );
        } catch (error) {
          log.error('Failed to stop an application handler during shutdown.', { error });
        }
      }
      await Promise.all(stopTasks);
      try {
        client.destroy();
      } catch (error) {
        log.error('Failed to destroy the Discord client during shutdown.', { error });
      }
      try {
        database.close();
      } catch (error) {
        log.error('Failed to close SQLite during shutdown.', { error });
      }
    })();
    return shutdownTask;
  };
}

export function registerUnhandledRejectionHandler(
  log: Logger,
  processTarget: NodeJS.Process = process
): () => void {
  const onUnhandledRejection = (reason: unknown, promise: Promise<unknown>): void => {
    log.error('Unhandled promise rejection.', {
      reason,
      promiseType: promise.constructor.name
    });
  };
  processTarget.on('unhandledRejection', onUnhandledRejection);
  return () => processTarget.off('unhandledRejection', onUnhandledRejection);
}

export async function start(): Promise<void> {
  const env = loadEnv();
  const logger = new Logger(env.logLevel);
  const database = new BotDatabase(env.databasePath);
  const client = createDiscordClient();
  const voiceEngine = new VoiceEngine(database, logger);

  const stopVoiceStateUpdates = registerVoiceStateUpdate(client, voiceEngine, logger);
  const stopChannelLifecycle = registerChannelLifecycle(
    client,
    database,
    voiceEngine,
    logger
  );
  const stopInteractions = registerInteractionCreate(client, database, voiceEngine, logger);
  client.once('ready', (readyClient) => {
    logger.info('Discord client is ready.', {
      botUserId: readyClient.user.id
    });
  });
  client.on('error', (error) => {
    logger.error('Discord client encountered an error.', { error });
  });

  const stopUnhandledRejectionHandler = registerUnhandledRejectionHandler(logger);
  const shutdown = createShutdownHandler(
    client,
    database,
    [stopVoiceStateUpdates, stopChannelLifecycle, stopInteractions],
    logger
  );
  const handleSignal = (): void => {
    void shutdown().finally(stopUnhandledRejectionHandler);
  };
  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  try {
    await client.login(env.discordToken);
  } catch (error) {
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    await shutdown();
    stopUnhandledRejectionHandler();
    throw error;
  }
}

if (require.main === module) {
  void start().catch(() => {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        message: 'Application startup failed.'
      })
    );
    process.exitCode = 1;
  });
}
