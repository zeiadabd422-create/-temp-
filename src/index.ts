import { loadEnv } from './config/env';
import { createDiscordClient } from './discord/client';
import { BotDatabase } from './database/db';
import { Logger } from './core/logger';
import { registerInteractionCreate } from './discord/events/interactionCreate';
import { registerVoiceStateUpdate } from './discord/events/voiceStateUpdate';
import { VoiceEngine } from './services/voiceEngine';

export async function start(): Promise<void> {
  const env = loadEnv();
  const logger = new Logger(env.logLevel);
  const database = new BotDatabase(env.databasePath);
  const client = createDiscordClient();
  const voiceEngine = new VoiceEngine(database, logger);

  registerVoiceStateUpdate(client, voiceEngine, logger);
  registerInteractionCreate(client, database, voiceEngine, logger);
  client.once('ready', (readyClient) => {
    logger.info('Discord client is ready.', {
      botUserId: readyClient.user.id
    });
  });
  client.on('error', (error) => {
    logger.error('Discord client encountered an error.', { error });
  });

  try {
    await client.login(env.discordToken);
  } catch (error) {
    database.close();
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
