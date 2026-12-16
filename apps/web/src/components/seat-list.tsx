'use client';

import { Fragment } from 'react';
import { useI18n } from '../i18n/context';

/**
 * Seat ids joined by commas, the Arabic one in Arabic. Each id is its own left-to-right run that never breaks across
 * lines, so a list that wraps in a right-to-left sentence still reads B-4-7 and not 7-4-B.
 */
export function SeatList({ ids }: { ids: readonly string[] }) {
  const { locale } = useI18n();
  const separator = locale === 'ar' ? '، ' : ', ';
  return ids.map((id, index) => (
    <Fragment key={id}>
      {index > 0 && separator}
      <bdi dir="ltr" className="seat-id">
        {id}
      </bdi>
    </Fragment>
  ));
}
