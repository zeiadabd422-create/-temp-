import { loadEnv } from './config/env';
import { createDiscordClient } from './discord/client';
import { BotDatabase } from './database/db';
import { Logger } from './core/logger';
import { registerInteractionCreate } from './discord/events/interactionCreate';
import { registerChannelLifecycle } from './discord/events/channelLifecycle';
import { registerVoiceStateUpdate } from './discord/events/voiceStateUpdate';
import { VoiceEngine } from './services/voiceEngine';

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
  registerInteractionCreate(client, database, voiceEngine, logger);
  client.once('ready', (readyClient) => {
    logger.info('Discord client is ready.', {
      botUserId: readyClient.user.id
    });
  });
  client.on('error', (error) => {
    logger.error('Discord client encountered an error.', { error });
  });

  let isShutdown = false;
  const shutdown = (): void => {
    if (isShutdown) {
      return;
    }
    isShutdown = true;
    stopVoiceStateUpdates();
    stopChannelLifecycle();
    client.destroy();
    database.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await client.login(env.discordToken);
  } catch (error) {
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
    shutdown();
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
