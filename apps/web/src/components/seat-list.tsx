'use client';

import { Fragment, type ReactNode } from 'react';
import { useI18n } from '../i18n/context';

interface Props {
  ids: readonly string[];
  /** Draws each seat as a tag. The commas are still there for a screen reader and for copied text. */
  tags?: boolean;
  /** What to draw around one id, for example a button that removes it. */
  wrap?: (id: string, seat: ReactNode) => ReactNode;
}

/**
 * Seat ids joined by commas, the Arabic one in Arabic. Each id is its own left-to-right run that never breaks across
 * lines, so a list that wraps in a right-to-left sentence still reads B-4-7 and not 7-4-B.
 */
export function SeatList({ ids, tags = false, wrap = (_, seat) => seat }: Props) {
  const { locale } = useI18n();
  const separator = locale === 'ar' ? '، ' : ', ';
  return ids.map((id, index) => (
    <Fragment key={id}>
      {index > 0 && (tags ? <span className="visually-hidden">{separator}</span> : separator)}
      {wrap(
        id,
        <bdi dir="ltr" className={tags ? 'seat-id tag' : 'seat-id'}>
          {id}
        </bdi>,
      )}
    </Fragment>
  ));
}
