"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loadEnv = loadEnv;
require("dotenv/config");
const zod_1 = require("zod");
const envSchema = zod_1.z.object({
    DISCORD_TOKEN: zod_1.z.string().min(1, 'DISCORD_TOKEN is required'),
    DISCORD_CLIENT_ID: zod_1.z.string().min(1, 'DISCORD_CLIENT_ID is required'),
    NODE_ENV: zod_1.z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: zod_1.z.enum(['debug', 'info', 'warn', 'error']).default('info'),
    DATABASE_PATH: zod_1.z.string().min(1).default('./data/bot.sqlite')
});
function loadEnv(source = process.env) {
    const parsed = envSchema.parse(source);
    return {
        discordToken: parsed.DISCORD_TOKEN,
        discordClientId: parsed.DISCORD_CLIENT_ID,
        nodeEnv: parsed.NODE_ENV,
        logLevel: parsed.LOG_LEVEL,
        databasePath: parsed.DATABASE_PATH
    };
}
