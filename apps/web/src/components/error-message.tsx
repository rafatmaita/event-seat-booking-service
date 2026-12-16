'use client';

import type { ErrorCode } from '@booking/contracts';
import { useState } from 'react';
import { useI18n } from '../i18n/context';
import { errorMessageKey } from '../i18n/index';

export interface ShownError {
  code: ErrorCode | 'NETWORK';
  unavailable?: string[];
}

/**
 * The message is an alert, read once, with the wait as it was when the alert appeared. The seconds that count
 * down are drawn outside the alert and hidden from screen readers, so nothing is announced every second.
 */
export function ErrorMessage({ error, waitSeconds }: { error: ShownError; waitSeconds: number }) {
  const { t, tf } = useI18n();
  const [spokenSeconds] = useState(waitSeconds);
  const waiting = error.code === 'RATE_LIMITED';
  const [before = '', after = ''] = t.errorWait.split('{seconds}');
  return (
    <div className="notice notice-error" data-testid="error">
      <div role="alert">
        <span aria-hidden="true">⚠ </span>
        {t[errorMessageKey(error.code)]}
        {error.unavailable && error.unavailable.length > 0 && (
          <>
            {' '}
            <bdi dir="ltr">{tf('errorSeats', { seats: error.unavailable.join(', ') })}</bdi>
          </>
        )}
        {waiting && <span className="visually-hidden"> {tf('errorWaitSpoken', { seconds: spokenSeconds })}</span>}
      </div>
      {waiting && waitSeconds > 0 && (
        <p aria-hidden="true">
          {before}
          <span data-testid="wait-seconds">{waitSeconds}</span>
          {after}
        </p>
      )}
    </div>
  );
}
