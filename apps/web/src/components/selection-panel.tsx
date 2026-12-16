'use client';

import { MAX_SEATS_PER_HOLD } from '@booking/contracts';
import { useI18n } from '../i18n/context';
import { ErrorEcho } from './error-message';
import type { ShownError } from './error-message';
import { SeatList } from './seat-list';

interface Props {
  selected: ReadonlySet<string>;
  limitReached: boolean;
  /** Why Hold cannot be pressed, other than an empty selection. */
  blocked: boolean;
  holding: boolean;
  hasHold: boolean;
  /** The last answer that went wrong and the wait of a 429, repeated here because the real message is off screen. */
  error: ShownError | null;
  waitSeconds: number;
  onClear: () => void;
  onHold: () => void;
}

/** On a phone this panel sticks to the bottom of the screen while a seat is selected, so Hold is always in reach. */
export function SelectionPanel({
  selected,
  limitReached,
  blocked,
  holding,
  hasHold,
  error,
  waitSeconds,
  onClear,
  onHold,
}: Props) {
  const { t, tf } = useI18n();
  // The answer to a failed Hold stays with the panel even when the refresh dropped every seat that was chosen
  // (a taken seat is no longer a choice), or the reason would leave the screen with the seats.
  const showsAnswer = error !== null || waitSeconds > 0;
  return (
    <section
      className={`panel selection${selected.size > 0 || showsAnswer ? ' selection-sticky' : ''}`}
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
      <ErrorEcho error={error} waitSeconds={waitSeconds} />
      <p>
        <button type="button" className="primary" disabled={selected.size === 0 || blocked} onClick={onHold}>
          {holding ? t.holdBusy : t.holdButton}
        </button>
      </p>
      {hasHold && <p className="muted">{t.holdAlready}</p>}
    </section>
  );
}
