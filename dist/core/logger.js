"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logger = exports.Logger = void 0;
const logLevelPriority = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40
};
const sensitiveKeyPattern = /token|secret|password|authorization/i;
const maxMetadataDepth = 8;
function sanitize(value, depth, seen) {
    if (value === null || typeof value !== 'object') {
        if (typeof value === 'bigint') {
            return value.toString();
        }
        return value;
    }
    if (depth >= maxMetadataDepth) {
        return '[MaxDepth]';
    }
    if (seen.has(value)) {
        return '[Circular]';
    }
    seen.add(value);
    if (value instanceof Error) {
        return {
            name: value.name,
            message: value.message
        };
    }
    if (Array.isArray(value)) {
        return value.map((item) => sanitize(item, depth + 1, seen));
    }
    const safeObject = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        safeObject[key] = sensitiveKeyPattern.test(key)
            ? '[REDACTED]'
            : sanitize(nestedValue, depth + 1, seen);
    }
    return safeObject;
}
class Logger {
    minimumLevel;
    write;
    constructor(minimumLevel = 'info', write = (line, level) => {
        if (level === 'error') {
            console.error(line);
        }
        else if (level === 'warn') {
            console.warn(line);
        }
        else {
            console.log(line);
        }
    }) {
        this.minimumLevel = minimumLevel;
        this.write = write;
    }
    debug(message, metadata) {
        this.log('debug', message, metadata);
    }
    info(message, metadata) {
        this.log('info', message, metadata);
    }
    warn(message, metadata) {
        this.log('warn', message, metadata);
    }
    error(message, metadata) {
        this.log('error', message, metadata);
    }
    log(level, message, metadata) {
        if (logLevelPriority[level] < logLevelPriority[this.minimumLevel]) {
            return;
        }
        const entry = {
            timestamp: new Date().toISOString(),
            level,
            message
        };
        if (metadata !== undefined) {
            entry.metadata = sanitize(metadata, 0, new WeakSet());
        }
        this.write(JSON.stringify(entry), level);
    }
}
exports.Logger = Logger;
exports.logger = new Logger();
