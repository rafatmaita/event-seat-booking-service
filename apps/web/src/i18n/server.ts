import { cookies } from 'next/headers';
import { isLocale, LOCALE_COOKIE, type Locale } from './index';

/** The saved language, read on the server so the first HTML already has the right `lang` and `dir`. */
export async function getLocale(): Promise<Locale> {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(saved) ? saved : 'en';
}
