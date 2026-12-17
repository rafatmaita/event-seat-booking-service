import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { I18nProvider } from '../i18n/context';
import { directionOf, messagesFor } from '../i18n/index';
import { getLocale } from '../i18n/server';
import '@fontsource-variable/alexandria/index.css';
import './globals.css';

export const viewport: Viewport = { themeColor: '#ff6a3d', viewportFit: 'cover' };

export async function generateMetadata(): Promise<Metadata> {
  return { title: messagesFor(await getLocale()).pageTitle };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={directionOf(locale)}>
      <body>
        <I18nProvider locale={locale}>{children}</I18nProvider>
      </body>
    </html>
  );
}
