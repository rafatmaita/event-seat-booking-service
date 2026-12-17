'use client';

import type { EventResponse } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { eventTimeParts } from '../lib/event-time';
import { PosterArt } from './poster-art';

interface Props {
  event: EventResponse | null;
  freeSeats: number | null;
  totalSeats: number;
}

export function EventHeader({ event, freeSeats, totalSeats }: Props) {
  const { t, tf, locale } = useI18n();
  const viewerZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = event && eventTimeParts(event.startsAt, event.timezone, viewerZone, locale);
  return (
    <header className="poster">
      <PosterArt />
      <div className="poster-text">
        <h1>{event ? event.name : t.eventLoading}</h1>
        {time && (
          <p className="when">
            {time.start}{' '}
            {/* Isolated, so that in Arabic the zone and its clock stay in order, and in one piece on a narrow screen. */}
            <bdi className="zone">{time.zone}</bdi>
          </p>
        )}
        {freeSeats !== null && <p className="left">{tf('freeSeats', { count: freeSeats, total: totalSeats })}</p>}
      </div>
    </header>
  );
}
