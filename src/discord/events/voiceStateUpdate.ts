import { Events, type Client, type Guild } from 'discord.js';
import { Logger, logger as defaultLogger } from '../../core/logger';
import { VoiceEngine } from '../../services/voiceEngine';

const reconciliationIntervalMs = 2 * 60 * 1000;

export function registerVoiceStateUpdate(
  client: Client,
  engine: VoiceEngine,
  log: Logger = defaultLogger
): () => void {
  let reconciliationInProgress = false;
  const reconcile = (guilds: Iterable<Guild>, reason: string): void => {
    if (reconciliationInProgress) {
      return;
    }

    reconciliationInProgress = true;
    void engine
      .reconcileOnReady(guilds)
      .catch((error: unknown) => {
        log.error(`Temporary voice channel ${reason} reconciliation failed.`, { error });
      })
      .finally(() => {
        reconciliationInProgress = false;
      });
  };
  const onVoiceStateUpdate = (
    oldState: Parameters<VoiceEngine['handleVoiceStateUpdate']>[0],
    newState: Parameters<VoiceEngine['handleVoiceStateUpdate']>[1]
  ): void => {
    void engine.handleVoiceStateUpdate(oldState, newState).catch((error: unknown) => {
      log.error('Voice state update processing failed.', {
        guildId: newState.guild.id,
        userId: newState.id,
        error
      });
    });
  };
  const onClientReady = (readyClient: Client<true>): void => {
    reconcile(readyClient.guilds.cache.values(), 'startup');
  };
  const onShardResume = (): void => {
    reconcile(client.guilds.cache.values(), 'resume');
  };

  client.on(Events.VoiceStateUpdate, onVoiceStateUpdate);
  client.once(Events.ClientReady, onClientReady);
  client.on(Events.ShardResume, onShardResume);

  const sweeper = setInterval(
    () => reconcile(client.guilds.cache.values(), 'periodic'),
    reconciliationIntervalMs
  );
  sweeper.unref();

  return () => {
    clearInterval(sweeper);
    client.off(Events.VoiceStateUpdate, onVoiceStateUpdate);
    client.off(Events.ClientReady, onClientReady);
    client.off(Events.ShardResume, onShardResume);
  };
}
