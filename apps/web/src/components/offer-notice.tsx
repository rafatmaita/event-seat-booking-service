'use client';

import type { ActiveHoldDto } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { Fill } from './fill';
import { SeatList } from './seat-list';
import { Countdown, useSecondsLeft } from './countdown';

/**
 * A waitlist offer is a hold with its own 10 minutes. The region is always on the page, so that a screen reader
 * announces the text when it fills; Confirm is the button of the held seats below it.
 */
export function OfferNotice({ hold, now }: { hold: ActiveHoldDto | null; now: () => number }) {
  return (
    <div role="status" className={hold ? 'notice notice-offer' : undefined} data-testid="offer">
      {hold && <Offer hold={hold} now={now} />}
    </div>
  );
}

function Offer({ hold, now }: { hold: ActiveHoldDto; now: () => number }) {
  const { t, plural } = useI18n();
  const seconds = useSecondsLeft(Date.parse(hold.expiresAt), now, 'down');
  return (
    <>
      <p>
        <strong>
          <Fill text={plural('offerReady', hold.seatIds.length)} slot="seats">
            <SeatList ids={hold.seatIds} prose />
          </Fill>
        </strong>
      </p>
      <Countdown seconds={seconds} label={t.offerTimeLeft} testId="offer-countdown" />
      <p className="muted">{t.offerHint}</p>
    </>
  );
}
