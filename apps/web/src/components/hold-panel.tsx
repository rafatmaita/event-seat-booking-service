'use client';

import type { ActiveHoldDto } from '@booking/contracts';
import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n/context';
import { usePublishedHeight } from '../lib/published-height';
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

/** How long a hold lasts (SPEC, R4), for the bar only: the end itself always comes from the server. */
const HOLD_SECONDS = 600;
/** From here on the time is drawn as urgent. */
const URGENT_SECONDS = 60;

/** On a phone this panel stays at the bottom of the screen, so the time left and Confirm are always in sight. */
export function HoldPanel({ hold, now, busy, onConfirm, onCancel, onZero }: Props) {
  const { t, tf, locale } = useI18n();
  const expiresMs = Date.parse(hold.expiresAt);
  const seconds = useSecondsLeft(expiresMs, now, 'down');

  const panel = useRef<HTMLElement>(null);
  usePublishedHeight(panel, '--hold-room');

  useEffect(() => {
    if (seconds === 0) onZero();
  }, [seconds, onZero]);

  // The end as a clock time is said once; the ticking number is not announced.
  const until = new Date(expiresMs).toLocaleTimeString(locale === 'ar' ? 'ar-u-nu-latn' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
  return (
    <section
      ref={panel}
      className={seconds <= URGENT_SECONDS ? 'hold-panel hold-urgent' : 'hold-panel'}
      data-testid="your-hold"
      aria-labelledby="hold-heading"
    >
      <div className="hold-top">
        <h2 id="hold-heading" tabIndex={-1} data-focus-target="hold">
          {t.holdHeading}
        </h2>
        <Countdown seconds={seconds} label={t.holdTimeLeft} />
      </div>
      <div className="hold-bar" aria-hidden="true">
        <span style={{ transform: `scaleX(${Math.min(1, seconds / HOLD_SECONDS)})` }} />
      </div>
      <p className="tags">
        <SeatList ids={hold.seatIds} tags />
      </p>
      <p className="hold-until">{tf('holdUntil', { time: until })}</p>
      <p className="visually-hidden" role="status">
        {seconds > 0 && seconds <= URGENT_SECONDS ? t.holdMinuteLeft : ''}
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
