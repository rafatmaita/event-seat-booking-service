'use client';

import { MAX_SEATS_PER_HOLD } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { SeatList } from './seat-list';

interface Props {
  selected: ReadonlySet<string>;
  limitReached: boolean;
  /** Why Hold cannot be pressed, other than an empty selection. */
  blocked: boolean;
  holding: boolean;
  hasHold: boolean;
  onClear: () => void;
  onHold: () => void;
}

/** On a phone this panel sticks to the bottom of the screen while a seat is selected, so Hold is always in reach. */
export function SelectionPanel({ selected, limitReached, blocked, holding, hasHold, onClear, onHold }: Props) {
  const { t, tf } = useI18n();
  return (
    <section
      className={`panel selection${selected.size > 0 ? ' selection-sticky' : ''}`}
      data-testid="selection"
      aria-live="polite"
    >
      <h2>{t.selectionHeading}</h2>
      {selected.size === 0 ? (
        <p className="muted">{tf('selectionEmpty', { max: MAX_SEATS_PER_HOLD })}</p>
      ) : (
        <p>
          <strong>{tf('selectionCount', { count: selected.size, max: MAX_SEATS_PER_HOLD })}</strong>
          {': '}
          <SeatList ids={[...selected]} />{' '}
          <button type="button" className="link" onClick={onClear}>
            {t.selectionClear}
          </button>
        </p>
      )}
      {limitReached && <p className="field-error">{tf('selectionLimit', { max: MAX_SEATS_PER_HOLD })}</p>}
      <p>
        <button type="button" className="primary" disabled={selected.size === 0 || blocked} onClick={onHold}>
          {holding ? t.holdBusy : t.holdButton}
        </button>
      </p>
      {hasHold && <p className="muted">{t.holdAlready}</p>}
    </section>
  );
}
