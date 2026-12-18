"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applicationCommands = void 0;
exports.deployCommands = deployCommands;
const discord_js_1 = require("discord.js");
const env_1 = require("../config/env");
const logger_1 = require("../core/logger");
const panel_1 = require("./commands/panel");
const settings_1 = require("./commands/settings");
const setup_1 = require("./commands/setup");
const creator_1 = require("./commands/creator");
exports.applicationCommands = [
    setup_1.setupCommand,
    panel_1.panelCommand,
    settings_1.settingsCommand,
    creator_1.creatorCommand
];
async function deployCommands() {
    const env = (0, env_1.loadEnv)();
    const rest = new discord_js_1.REST({ version: '10' }).setToken(env.discordToken);
    await rest.put(discord_js_1.Routes.applicationCommands(env.discordClientId), {
        body: exports.applicationCommands.map((command) => command.toJSON())
    });
    logger_1.logger.info('Application commands deployed.');
}
if (require.main === module) {
    void deployCommands().catch(() => {
        logger_1.logger.error('Failed to deploy application commands.');
        process.exitCode = 1;
    });
}
