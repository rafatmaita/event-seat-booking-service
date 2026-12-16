// Only a type import, so that the unit tests can load this file without the rest of this folder.
import type { PluralForms } from './messages-type.js';

/** Fills `{name}` placeholders. Values are plain text and React escapes them when rendered. */
export function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => String(values[key] ?? match));
}

/**
 * The form of a phrase for a number, by the language's own plural rules: English has two forms, Arabic six.
 * `{count}` is the number in Latin digits (a `count` in `values` replaces it, to keep the placeholder); other
 * `{placeholders}` stay for the caller to fill.
 */
export function pluralText(
  forms: PluralForms,
  locale: string,
  count: number,
  values: Record<string, string | number> = {},
): string {
  const category = new Intl.PluralRules(locale).select(count);
  return format(forms[category] ?? forms.other, { count, ...values });
}
