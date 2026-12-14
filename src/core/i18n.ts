import arabic from '../locales/ar.json';
import english from '../locales/en.json';

export type Locale = 'en' | 'ar';
export type TranslationKey = keyof typeof english;
export type TranslationParams = Record<string, string | number>;

const translations: Record<Locale, Record<TranslationKey, string>> = {
  en: english,
  ar: arabic
};

export function t(
  locale: string,
  key: TranslationKey,
  params: TranslationParams = {}
): string {
  const selectedLocale: Locale = locale === 'ar' ? 'ar' : 'en';
  const template = translations[selectedLocale][key] ?? translations.en[key];

  return template.replace(/\{\{(\w+)\}\}/g, (placeholder, name: string) => {
    return Object.hasOwn(params, name) ? String(params[name]) : placeholder;
  });
}
