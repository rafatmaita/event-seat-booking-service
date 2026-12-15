'use client';

import { createContext, useContext, type ReactNode } from 'react';
import { format, messagesFor, type Locale, type Messages } from './index';

interface I18n {
  locale: Locale;
  t: Messages;
  /** A message with its `{placeholders}` filled in. */
  tf: (key: keyof Messages, values: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18n | null>(null);

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  const t = messagesFor(locale);
  const value: I18n = { locale, t, tf: (key, values) => format(t[key], values) };
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n needs an I18nProvider');
  return value;
}
