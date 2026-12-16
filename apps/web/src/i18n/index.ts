import { ar } from './ar';
import { en } from './en';

export type Locale = 'en' | 'ar';
export const LOCALE_COOKIE = 'locale';
export type { Messages } from './messages-type';
import type { Messages } from './messages-type';

const dictionaries: Record<Locale, Messages> = { en, ar };

export const isLocale = (value: unknown): value is Locale => value === 'en' || value === 'ar';
export const messagesFor = (locale: Locale): Messages => dictionaries[locale];
export const directionOf = (locale: Locale): 'ltr' | 'rtl' => (locale === 'ar' ? 'rtl' : 'ltr');

/** Fills `{name}` placeholders. Values are plain text and React escapes them when rendered. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

export { errorMessageKey } from './error-key';
