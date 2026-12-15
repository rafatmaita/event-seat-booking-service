'use client';

import type { EventResponse } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { formatEventTime } from '../lib/event-time';

interface Props {
  event: EventResponse | null;
  freeSeats: number | null;
  totalSeats: number;
}

export function EventHeader({ event, freeSeats, totalSeats }: Props) {
  const { t, tf, locale } = useI18n();
  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <header className="ticket">
      <div className="ticket-main">
        <h1>{event ? event.name : t.eventLoading}</h1>
        {event && <p className="when">{formatEventTime(event.startsAt, event.timezone, viewerZone, locale)}</p>}
      </div>
      <div className="ticket-stub">
        {freeSeats !== null && <p>{tf('freeSeats', { count: freeSeats, total: totalSeats })}</p>}
      </div>
    </header>
  );
}
