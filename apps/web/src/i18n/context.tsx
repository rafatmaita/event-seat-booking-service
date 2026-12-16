'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  directionOf,
  format,
  LOCALE_COOKIE,
  messagesFor,
  pluralFor,
  type Locale,
  type Messages,
  type PluralKey,
} from './index';

interface I18n {
  locale: Locale;
  t: Messages;
  /** A message with its `{placeholders}` filled in. */
  tf: (key: keyof Messages, values: Record<string, string | number>) => string;
  /** A phrase for a number in the form the language needs; `{count}` is filled in. */
  plural: (key: PluralKey, count: number, values?: Record<string, string | number>) => string;
  /** Changes the language of the page in place, so nothing the visitor has done is lost. */
  setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18n | null>(null);
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

export function I18nProvider({ locale: initial, children }: { locale: Locale; children: ReactNode }) {
  const [locale, setLocaleState] = useState(initial);
  const setLocale = useCallback((next: Locale) => {
    // The cookie lets the server write the right `lang` and `dir` into the next page it sends.
    document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
    setLocaleState(next);
  }, []);

  // The server wrote these for the first page; a switch afterwards changes them here.
  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = directionOf(locale);
    document.title = messagesFor(locale).pageTitle;
  }, [locale]);

  const value = useMemo<I18n>(() => {
    const t = messagesFor(locale);
    return {
      locale,
      t,
      tf: (key, values) => format(t[key], values),
      plural: (key, count, values) => pluralFor(locale, key, count, values),
      setLocale,
    };
  }, [locale, setLocale]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n needs an I18nProvider');
  return value;
}
