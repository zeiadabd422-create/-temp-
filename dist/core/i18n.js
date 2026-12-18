"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.t = t;
const ar_json_1 = __importDefault(require("../locales/ar.json"));
const en_json_1 = __importDefault(require("../locales/en.json"));
const translations = {
    en: en_json_1.default,
    ar: ar_json_1.default
};
function t(locale, key, params = {}) {
    const selectedLocale = locale === 'ar' ? 'ar' : 'en';
    const template = translations[selectedLocale][key] ?? translations.en[key];
    return template.replace(/\{\{(\w+)\}\}/g, (placeholder, name) => {
        return Object.hasOwn(params, name) ? String(params[name]) : placeholder;
    });
}
