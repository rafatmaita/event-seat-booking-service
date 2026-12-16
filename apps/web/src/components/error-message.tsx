'use client';

import type { ErrorCode } from '@booking/contracts';
import { useState } from 'react';
import { useI18n } from '../i18n/context';
import { errorMessageKey } from '../i18n/index';
import { SeatList } from './seat-list';

export interface ShownError {
  code: ErrorCode | 'NETWORK';
  unavailable?: string[];
}

/**
 * The message is an alert, read once, with the wait as it was when the alert appeared. The seconds that count
 * down are drawn outside the alert and hidden from screen readers, so nothing is announced every second.
 */
export function ErrorMessage({ error, waitSeconds }: { error: ShownError; waitSeconds: number }) {
  const { t, tf, plural } = useI18n();
  const [spokenSeconds] = useState(waitSeconds);
  const waiting = error.code === 'RATE_LIMITED';
  // The ticking number sits in its own element; a form such as "one second" has no number to put there.
  const waitText = plural('retryIn', waitSeconds, { count: '{count}' });
  const [before = '', after = ''] = waitText.split('{count}');
  const [seatsBefore = '', seatsAfter = ''] = tf('errorSeats', { seats: '{seats}' }).split('{seats}');
  return (
    <div className="notice notice-error" data-testid="error">
      <div role="alert">
        <span aria-hidden="true">⚠ </span>
        {t[errorMessageKey(error.code)]}
        {error.unavailable && error.unavailable.length > 0 && (
          <>
            {' '}
            {seatsBefore}
            <SeatList ids={error.unavailable} />
            {seatsAfter}
          </>
        )}
        {waiting && <span className="visually-hidden"> {plural('retryIn', spokenSeconds)}</span>}
      </div>
      {waiting && waitSeconds > 0 && (
        <p aria-hidden="true">
          {waitText.includes('{count}') ? (
            <>
              {before}
              <span data-testid="wait-seconds">{waitSeconds}</span>
              {after}
            </>
          ) : (
            <span data-testid="wait-seconds">{waitText}</span>
          )}
        </p>
      )}
    </div>
  );
}
