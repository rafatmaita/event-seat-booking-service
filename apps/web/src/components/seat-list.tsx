import { Fragment } from 'react';

/**
 * Seat ids joined by commas. Each id is its own left-to-right run that never breaks across lines, so a list that
 * wraps in a right-to-left sentence still reads B-4-7 and not 7-4-B.
 */
export function SeatList({ ids }: { ids: readonly string[] }) {
  return ids.map((id, index) => (
    <Fragment key={id}>
      {index > 0 && ', '}
      <bdi dir="ltr" className="seat-id">
        {id}
      </bdi>
    </Fragment>
  ));
}
