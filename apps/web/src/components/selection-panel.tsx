'use client';

import { MAX_SEATS_PER_HOLD } from '@booking/contracts';
import { useRef } from 'react';
import { useI18n } from '../i18n/context';
import { usePublishedHeight } from '../lib/published-height';
import { ErrorEcho } from './error-message';
import type { ShownError } from './error-message';
import { CrossIcon } from './icons';
import { SeatList } from './seat-list';

interface Props {
  selected: ReadonlySet<string>;
  limitReached: boolean;
  /** Why Hold cannot be pressed, other than an empty selection. */
  blocked: boolean;
  holding: boolean;
  hasHold: boolean;
  /** The answer to the last Hold, if it went wrong; repeated here because the real message can be off screen. */
  answer: ShownError | null;
  waitSeconds: number;
  onClear: () => void;
  onRemove: (seatId: string) => void;
  onHold: () => void;
}

/** On a phone this panel sticks to the bottom of the screen while a seat is selected, so Hold is always in reach. */
export function SelectionPanel({
  selected,
  limitReached,
  blocked,
  holding,
  hasHold,
  answer,
  waitSeconds,
  onClear,
  onRemove,
  onHold,
}: Props) {
  const { t, tf } = useI18n();
  // The answer to a failed Hold stays with the panel even when the refresh dropped every seat that was chosen
  // (a taken seat is no longer a choice), or the reason would leave the screen with the seats. A wait that is over
  // has nothing left to say.
  const shown = answer !== null && (answer.code !== 'RATE_LIMITED' || waitSeconds > 0) ? answer : null;
  // While seats are held, the held seats have that place: there is one next step at a time.
  const sticky = !hasHold && (selected.size > 0 || shown !== null);
  const idle = hasHold && selected.size === 0;
  const panel = useRef<HTMLElement>(null);

  // The room the page keeps above the panel (CSS `scroll-padding`) is the panel's own height, whatever it holds.
  usePublishedHeight(panel, '--sticky-room', sticky);

  return (
    <section
      ref={panel}
      className={`panel selection${sticky ? ' selection-sticky' : ''}`}
      data-testid="selection"
      aria-live="polite"
    >
      <h2>{t.selectionHeading}</h2>
      {selected.size > 0 && (
        <>
          <div className="selection-count">
            <strong>{tf('selectionCount', { count: selected.size, max: MAX_SEATS_PER_HOLD })}</strong>
            <button type="button" className="link" onClick={onClear}>
              {t.selectionClear}
            </button>
          </div>
          <p className="tags">
            <SeatList
              ids={[...selected]}
              tags
              wrap={(id, seat) => (
                <button
                  type="button"
                  className="tag-button"
                  aria-label={`${t.selectionRemove} ${id}`}
                  onClick={() => onRemove(id)}
                >
                  {seat}
                  <CrossIcon />
                </button>
              )}
            />
          </p>
        </>
      )}
      {selected.size === 0 && !idle && <p className="muted">{tf('selectionEmpty', { max: MAX_SEATS_PER_HOLD })}</p>}
      {limitReached && <p className="field-error">{tf('selectionLimit', { max: MAX_SEATS_PER_HOLD })}</p>}
      <ErrorEcho error={shown} waitSeconds={waitSeconds} />
      {!idle && (
        <button type="button" className="primary wide" disabled={selected.size === 0 || blocked} onClick={onHold}>
          {holding ? t.holdBusy : t.holdButton}
        </button>
      )}
      <p className="muted selection-note">{hasHold ? t.holdAlready : t.selectionNote}</p>
    </section>
  );
}
