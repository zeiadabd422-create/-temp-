"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_PANEL_COLOR_NUMBER = void 0;
exports.isValidPanelColor = isValidPanelColor;
exports.normalizePanelMediaUrl = normalizePanelMediaUrl;
exports.isValidPanelMediaUrl = isValidPanelMediaUrl;
exports.parsePanelColor = parsePanelColor;
exports.DEFAULT_PANEL_COLOR_NUMBER = 0x2b2d31;
function isValidPanelColor(color) {
    return /^#[\da-f]{6}$/i.test(color);
}
function normalizePanelMediaUrl(value) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' &&
            url.hostname.length > 0 &&
            url.username.length === 0 &&
            url.password.length === 0) {
            return url.href;
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
function isValidPanelMediaUrl(value) {
    return normalizePanelMediaUrl(value) !== undefined;
}
function parsePanelColor(color) {
    return color && isValidPanelColor(color)
        ? Number.parseInt(color.slice(1), 16)
        : exports.DEFAULT_PANEL_COLOR_NUMBER;
}
