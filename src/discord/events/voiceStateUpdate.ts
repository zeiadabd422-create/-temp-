import { Events, type Client } from 'discord.js';
import { Logger, logger as defaultLogger } from '../../core/logger';
import { VoiceEngine } from '../../services/voiceEngine';

export function registerVoiceStateUpdate(
  client: Client,
  engine: VoiceEngine,
  log: Logger = defaultLogger
): void {
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    void engine.handleVoiceStateUpdate(oldState, newState).catch((error: unknown) => {
      log.error('Voice state update processing failed.', {
        guildId: newState.guild.id,
        userId: newState.id,
        error
      });
    });
  });

  client.once(Events.ClientReady, (readyClient) => {
    void engine.reconcileOnReady(readyClient.guilds.cache.values()).catch((error: unknown) => {
      log.error('Temporary voice channel startup reconciliation failed.', { error });
    });
  });
}
