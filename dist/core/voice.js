"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeArabicIndicDigits = normalizeArabicIndicDigits;
exports.sanitizeVoiceName = sanitizeVoiceName;
exports.normalizeVoiceName = normalizeVoiceName;
exports.isValidVoiceLimit = isValidVoiceLimit;
function normalizeArabicIndicDigits(value) {
    return value.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
        const codePoint = digit.charCodeAt(0);
        const zeroCodePoint = codePoint <= 0x0669 ? 0x0660 : 0x06f0;
        return String.fromCharCode(codePoint - zeroCodePoint + 0x30);
    });
}
function sanitizeVoiceName(value) {
    return value.replace(/[\p{Cf}\u3164\u2800]/gu, '').trim();
}
function normalizeVoiceName(value) {
    const name = sanitizeVoiceName(value);
    return Array.from(name).length > 0 && Array.from(name).length <= 100
        ? name
        : undefined;
}
function isValidVoiceLimit(value) {
    return Number.isInteger(value) && value >= 0 && value <= 99;
}
