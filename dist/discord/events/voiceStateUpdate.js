"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerVoiceStateUpdate = registerVoiceStateUpdate;
const discord_js_1 = require("discord.js");
const logger_1 = require("../../core/logger");
const reconciliationIntervalMs = 2 * 60 * 1000;
function registerVoiceStateUpdate(client, engine, log = logger_1.logger) {
    let reconciliationInProgress = false;
    let stopping = false;
    const pendingTasks = new Set();
    const track = (task) => {
        pendingTasks.add(task);
        void task.then(() => pendingTasks.delete(task), () => pendingTasks.delete(task));
    };
    const reconcile = (guilds, reason) => {
        if (stopping || reconciliationInProgress) {
            return;
        }
        reconciliationInProgress = true;
        const guildList = [...guilds];
        const task = engine
            .reconcileOnReady(guildList)
            .then(async () => {
            if (reason === 'startup' || reason === 'resume') {
                await engine.serveExistingCreatorOccupants(guildList);
            }
        })
            .catch((error) => {
            log.error(`Temporary voice channel ${reason} reconciliation failed.`, { error });
        })
            .finally(() => {
            reconciliationInProgress = false;
        });
        track(task);
    };
    const onVoiceStateUpdate = (oldState, newState) => {
        if (stopping) {
            return;
        }
        const task = engine.handleVoiceStateUpdate(oldState, newState).catch((error) => {
            log.error('Voice state update processing failed.', {
                guildId: newState.guild.id,
                userId: newState.id,
                error
            });
        });
        track(task);
    };
    const onClientReady = (readyClient) => {
        reconcile(readyClient.guilds.cache.values(), 'startup');
    };
    const onShardResume = () => {
        reconcile(client.guilds.cache.values(), 'resume');
    };
    client.on(discord_js_1.Events.VoiceStateUpdate, onVoiceStateUpdate);
    client.once(discord_js_1.Events.ClientReady, onClientReady);
    client.on(discord_js_1.Events.ShardResume, onShardResume);
    const sweeper = setInterval(() => reconcile(client.guilds.cache.values(), 'periodic'), reconciliationIntervalMs);
    sweeper.unref();
    return async () => {
        stopping = true;
        clearInterval(sweeper);
        client.off(discord_js_1.Events.VoiceStateUpdate, onVoiceStateUpdate);
        client.off(discord_js_1.Events.ClientReady, onClientReady);
        client.off(discord_js_1.Events.ShardResume, onShardResume);
        await Promise.all([...pendingTasks]);
        await engine.waitForIdle();
    };
}
