import { REST, Routes } from 'discord.js';
import { loadEnv } from '../config/env';
import { logger } from '../core/logger';
import { setupCommand } from './commands/setup';

export async function deployCommands(): Promise<void> {
  const env = loadEnv();
  const rest = new REST({ version: '10' }).setToken(env.discordToken);

  await rest.put(Routes.applicationCommands(env.discordClientId), {
    body: [setupCommand.toJSON()]
  });
  logger.info('Application commands deployed.');
}

if (require.main === module) {
  void deployCommands().catch(() => {
    logger.error('Failed to deploy application commands.');
    process.exitCode = 1;
  });
}
