'use client';

import { useEffect, useState } from 'react';

type Rounding = 'up' | 'down';

const secondsUntil = (untilMs: number | null, now: () => number, rounding: Rounding): number =>
  untilMs === null ? 0 : Math.max(0, (rounding === 'up' ? Math.ceil : Math.floor)((untilMs - now()) / 1000));

/**
 * Whole seconds until `untilMs` by `now`; never below 0. Re-read five times a second, rendered once per second.
 * A wait is rounded up (stay blocked until it is over); a deadline is rounded down, so the page never shows more
 * time than there is and reaches 0:00 a little early rather than late.
 */
export function useSecondsLeft(untilMs: number | null, now: () => number, rounding: Rounding = 'up'): number {
  const [, setShown] = useState(0); // only to render again: the value returned is always read fresh
  useEffect(() => {
    if (untilMs === null) return;
    const timer = setInterval(() => setShown(secondsUntil(untilMs, now, rounding)), 200);
    return () => clearInterval(timer);
  }, [untilMs, now, rounding]);
  return secondsUntil(untilMs, now, rounding);
}

export const formatClock = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * The visible time is hidden from screen readers (`aria-hidden`), which would otherwise announce every second.
 * The panel says the end time once, and `role="timer"` keeps the element out of live announcements.
 */
export function Countdown({
  seconds,
  label,
  testId = 'countdown',
}: {
  seconds: number;
  label: string;
  testId?: string;
}) {
  return (
    <p className="countdown">
      <span className="muted">{label} </span>
      <span role="timer" aria-live="off" data-testid={testId} className="countdown-time">
        {formatClock(seconds)}
      </span>
    </p>
  );
}
