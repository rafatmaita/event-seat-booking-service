'use client';

import { useI18n } from '../i18n/context';

/** Named in the language it switches to, with that language set on it, so a screen reader pronounces it right. */
export function LanguageSwitch() {
  const { t, locale, setLocale } = useI18n();
  const target = locale === 'en' ? 'ar' : 'en';
  return (
    <button type="button" className="quiet lang-switch" lang={target} onClick={() => setLocale(target)}>
      {t.switchTo}
    </button>
  );
}
