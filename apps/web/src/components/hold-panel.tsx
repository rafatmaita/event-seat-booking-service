'use client';

import type { ActiveHoldDto } from '@booking/contracts';
import { useEffect } from 'react';
import { useI18n } from '../i18n/context';
import { Fill } from './fill';
import { SeatList } from './seat-list';
import { Countdown, useSecondsLeft } from './countdown';

interface Props {
  hold: ActiveHoldDto;
  /** The server's time, from the Date header of its answers. */
  now: () => number;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** The countdown reached zero. The server still decides; this only asks for a fresh answer. The panel stays. */
  onZero: () => void;
}

export function HoldPanel({ hold, now, busy, onConfirm, onCancel, onZero }: Props) {
  const { t, tf, locale } = useI18n();
  const expiresMs = Date.parse(hold.expiresAt);
  const seconds = useSecondsLeft(expiresMs, now, 'down');

  useEffect(() => {
    if (seconds === 0) onZero();
  }, [seconds, onZero]);

  // The end as a clock time is said once; the ticking number is not announced.
  const until = new Date(expiresMs).toLocaleTimeString(locale === 'ar' ? 'ar-u-nu-latn' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <section className="panel hold-panel" data-testid="your-hold" aria-labelledby="hold-heading">
      <h2 id="hold-heading" tabIndex={-1} data-focus-target="hold">
        {t.holdHeading}
      </h2>
      <p>
        <Fill text={t.yourHold} slot="seats">
          <SeatList ids={hold.seatIds} />
        </Fill>
      </p>
      <p className="muted">{tf('holdUntil', { time: until })}</p>
      <Countdown seconds={seconds} label={t.holdTimeLeft} />
      <p className="visually-hidden" role="status">
        {seconds > 0 && seconds <= 60 ? t.holdMinuteLeft : ''}
      </p>
      <div className="actions">
        <button type="button" className="primary" disabled={busy || seconds === 0} onClick={onConfirm}>
          {t.holdConfirm}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          {t.holdCancel}
        </button>
      </div>
    </section>
  );
}
