'use client';

import { Fragment } from 'react';
import { useI18n } from '../i18n/context';

/**
 * Seat ids joined by commas. Each id is its own left-to-right run that never breaks across lines, so a list that
 * wraps in a right-to-left sentence still reads B-4-7 and not 7-4-B. In an Arabic sentence (`prose`) the comma is
 * the Arabic one; other lists keep the Latin comma, which the existing browser tests look for.
 */
export function SeatList({ ids, prose = false }: { ids: readonly string[]; prose?: boolean }) {
  const { locale } = useI18n();
  const separator = prose && locale === 'ar' ? '، ' : ', ';
  return ids.map((id, index) => (
    <Fragment key={id}>
      {index > 0 && separator}
      <bdi dir="ltr" className="seat-id">
        {id}
      </bdi>
    </Fragment>
  ));
}
