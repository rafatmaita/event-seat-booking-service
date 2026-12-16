'use client';

import type { BookingDto } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { SeatList } from './seat-list';

export function BookingsList({ bookings }: { bookings: readonly BookingDto[] }) {
  const { t, locale } = useI18n();
  const time = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-u-nu-latn' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <section className="panel" data-testid="bookings" aria-labelledby="bookings-heading">
      <h2 id="bookings-heading">{t.bookingsHeading}</h2>
      {bookings.length === 0 ? (
        <p className="muted">{t.bookingsEmpty}</p>
      ) : (
        <ul>
          {bookings.map((booking) => (
            <li key={booking.bookingId}>
              <SeatList ids={booking.seatIds} />
              <span className="muted"> · {time.format(new Date(booking.confirmedAt))}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
