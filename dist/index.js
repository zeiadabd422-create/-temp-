"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createShutdownHandler = createShutdownHandler;
exports.registerUnhandledRejectionHandler = registerUnhandledRejectionHandler;
exports.start = start;
const env_1 = require("./config/env");
const client_1 = require("./discord/client");
const db_1 = require("./database/db");
const logger_1 = require("./core/logger");
const interactionCreate_1 = require("./discord/events/interactionCreate");
const channelLifecycle_1 = require("./discord/events/channelLifecycle");
const voiceStateUpdate_1 = require("./discord/events/voiceStateUpdate");
const voiceEngine_1 = require("./services/voiceEngine");
function createShutdownHandler(client, database, stopHandlers, log) {
    let shutdownTask;
    return () => {
        if (shutdownTask) {
            return shutdownTask;
        }
        shutdownTask = (async () => {
            const stopTasks = [];
            for (const stopHandler of stopHandlers) {
                try {
                    stopTasks.push(Promise.resolve(stopHandler()).catch((error) => {
                        log.error('Failed to stop an application handler during shutdown.', { error });
                    }));
                }
                catch (error) {
                    log.error('Failed to stop an application handler during shutdown.', { error });
                }
            }
            await Promise.all(stopTasks);
            try {
                client.destroy();
            }
            catch (error) {
                log.error('Failed to destroy the Discord client during shutdown.', { error });
            }
            try {
                database.close();
            }
            catch (error) {
                log.error('Failed to close SQLite during shutdown.', { error });
            }
        })();
        return shutdownTask;
    };
}
function registerUnhandledRejectionHandler(log, processTarget = process) {
    const onUnhandledRejection = (reason, promise) => {
        log.error('Unhandled promise rejection.', {
            reason,
            promiseType: promise.constructor.name
        });
    };
    processTarget.on('unhandledRejection', onUnhandledRejection);
    return () => processTarget.off('unhandledRejection', onUnhandledRejection);
}
async function start() {
    const env = (0, env_1.loadEnv)();
    const logger = new logger_1.Logger(env.logLevel);
    const database = new db_1.BotDatabase(env.databasePath);
    const client = (0, client_1.createDiscordClient)();
    const voiceEngine = new voiceEngine_1.VoiceEngine(database, logger);
    const stopVoiceStateUpdates = (0, voiceStateUpdate_1.registerVoiceStateUpdate)(client, voiceEngine, logger);
    const stopChannelLifecycle = (0, channelLifecycle_1.registerChannelLifecycle)(client, database, voiceEngine, logger);
    const stopInteractions = (0, interactionCreate_1.registerInteractionCreate)(client, database, voiceEngine, logger);
    client.once('ready', (readyClient) => {
        logger.info('Discord client is ready.', {
            botUserId: readyClient.user.id
        });
    });
    client.on('error', (error) => {
        logger.error('Discord client encountered an error.', { error });
    });
    const stopUnhandledRejectionHandler = registerUnhandledRejectionHandler(logger);
    const shutdown = createShutdownHandler(client, database, [stopVoiceStateUpdates, stopChannelLifecycle, stopInteractions], logger);
    const handleSignal = () => {
        void shutdown().finally(stopUnhandledRejectionHandler);
    };
    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);
    try {
        await client.login(env.discordToken);
    }
    catch (error) {
        process.off('SIGINT', handleSignal);
        process.off('SIGTERM', handleSignal);
        await shutdown();
        stopUnhandledRejectionHandler();
        throw error;
    }
}
if (require.main === module) {
    void start().catch(() => {
        console.error(JSON.stringify({
            timestamp: new Date().toISOString(),
            level: 'error',
            message: 'Application startup failed.'
        }));
        process.exitCode = 1;
    });
}
