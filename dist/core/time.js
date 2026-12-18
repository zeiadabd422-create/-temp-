"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.utcNow = utcNow;
exports.toUnixTimestamp = toUnixTimestamp;
exports.discordTimestamp = discordTimestamp;
exports.relativeTimestamp = relativeTimestamp;
exports.fullTimestamp = fullTimestamp;
exports.timeTimestamp = timeTimestamp;
exports.isValidTimeZone = isValidTimeZone;
exports.assertValidTimeZone = assertValidTimeZone;
function utcNow() {
    return new Date().toISOString();
}
function toUnixTimestamp(date = new Date()) {
    return Math.floor(date.getTime() / 1000);
}
function discordTimestamp(date, style) {
    const unixSeconds = typeof date === 'number' ? Math.floor(date) : toUnixTimestamp(date);
    return `<t:${unixSeconds}:${style}>`;
}
function relativeTimestamp(date) {
    return discordTimestamp(date, 'R');
}
function fullTimestamp(date) {
    return discordTimestamp(date, 'F');
}
function timeTimestamp(date) {
    return discordTimestamp(date, 't');
}
function isValidTimeZone(timeZone) {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
        return true;
    }
    catch {
        return false;
    }
}
function assertValidTimeZone(timeZone) {
    if (!isValidTimeZone(timeZone)) {
        throw new RangeError(`Invalid IANA time zone: ${timeZone}`);
    }
}
