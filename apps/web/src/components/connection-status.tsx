'use client';

import { useI18n } from '../i18n/context';
import { AlertIcon } from './icons';

/** The live region exists from the start, so a screen reader announces the notice when it appears. */
export function ConnectionStatus({ offline }: { offline: boolean }) {
  const { t } = useI18n();
  return (
    <div role="status" className={offline ? 'notice notice-offline' : undefined}>
      {offline && (
        <>
          <AlertIcon />
          {t.offline}
        </>
      )}
    </div>
  );
}
