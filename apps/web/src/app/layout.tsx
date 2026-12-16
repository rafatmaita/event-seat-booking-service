import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LanguageSwitch } from '../components/language-switch';
import { I18nProvider } from '../i18n/context';
import { directionOf, messagesFor } from '../i18n/index';
import { getLocale } from '../i18n/server';
import './globals.css';

export async function generateMetadata(): Promise<Metadata> {
  return { title: messagesFor(await getLocale()).pageTitle };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={directionOf(locale)}>
      <body>
        <I18nProvider locale={locale}>
          <div className="topbar">
            <LanguageSwitch />
          </div>
          {children}
        </I18nProvider>
      </body>
    </html>
  );
}
