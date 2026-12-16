import { ar, arPlurals } from './ar';
import { en, enPlurals } from './en';
import { format, pluralText } from './format';
import type { PluralKey, Plurals } from './messages-type';

export type Locale = 'en' | 'ar';
export const LOCALE_COOKIE = 'locale';
export type { Messages, PluralKey } from './messages-type';
import type { Messages } from './messages-type';

const dictionaries: Record<Locale, Messages> = { en, ar };
const pluralForms: Record<Locale, Plurals> = { en: enPlurals, ar: arPlurals };

export const isLocale = (value: unknown): value is Locale => value === 'en' || value === 'ar';
export const messagesFor = (locale: Locale): Messages => dictionaries[locale];
export const directionOf = (locale: Locale): 'ltr' | 'rtl' => (locale === 'ar' ? 'rtl' : 'ltr');

/** A phrase for a number, in the form its language needs: "1 seat", "2 seats"; Arabic has six forms. */
export const pluralFor = (
  locale: Locale,
  key: PluralKey,
  count: number,
  values: Record<string, string | number> = {},
): string => pluralText(pluralForms[locale][key], locale, count, values);

export { format };
export { errorMessageKey } from './error-key';
