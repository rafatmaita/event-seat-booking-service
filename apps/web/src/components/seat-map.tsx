'use client';

import type { SeatDto, Section } from '@booking/contracts';
import { SECTIONS } from '@booking/contracts';
import { memo, useCallback, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../i18n/context';
import { directionOf, type Messages } from '../i18n/index';

type View = SeatDto['status'] | 'selected';

/** A shape or letter for each state, so colour is never the only difference. */
const MARK: Record<View, string> = { free: '', held: '◐', booked: '✕', mine: '★', selected: '✓' };
const STATUS_KEY: Record<View, keyof Messages> = {
  free: 'statusFree',
  held: 'statusHeld',
  booked: 'statusBooked',
  mine: 'statusMine',
  selected: 'statusSelected',
};

interface SeatProps {
  seat: SeatDto;
  index: number;
  selected: boolean;
  tabbable: boolean;
  statusText: string;
  onToggle: (seatId: string) => void;
}

const Seat = memo(function Seat({ seat, index, selected, tabbable, statusText, onToggle }: SeatProps) {
  const view: View = selected ? 'selected' : seat.status;
  const selectable = seat.status === 'free';
  return (
    <button
      type="button"
      className={`seat seat-${view}`}
      data-seat={seat.seatId}
      data-index={index}
      aria-pressed={selectable ? selected : undefined}
      aria-disabled={selectable ? undefined : true}
      tabIndex={tabbable ? 0 : -1}
      onClick={selectable ? () => onToggle(seat.seatId) : undefined}
    >
      <span className="seat-number" aria-hidden="true">
        {seat.number}
      </span>
      <span className="seat-mark" aria-hidden="true">
        {MARK[view]}
      </span>
      <span className="visually-hidden">{`${seat.seatId}, ${statusText}`}</span>
    </button>
  );
});

interface Props {
  seats: readonly SeatDto[];
  selected: ReadonlySet<string>;
  onToggle: (seatId: string) => void;
}

export function SeatMap({ seats, selected, onToggle }: Props) {
  const { t, tf, locale } = useI18n();
  const mapRef = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [roving, setRoving] = useState<string | null>(null);

  // Section, then row, then seat: the order of the API (SPEC section 6).
  const grouped = useMemo(() => {
    const sections = new Map<Section, Map<number, { seat: SeatDto; index: number }[]>>();
    seats.forEach((seat, index) => {
      const rows = sections.get(seat.section) ?? new Map();
      rows.set(seat.row, [...(rows.get(seat.row) ?? []), { seat, index }]);
      sections.set(seat.section, rows);
    });
    return sections;
  }, [seats]);

  const stableToggle = useCallback((seatId: string) => onToggle(seatId), [onToggle]);
  const tabbableId = roving ?? seats[0]?.seatId;

  // One tab stop for the whole map; arrow keys move between seats.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = Number((event.target as HTMLElement).closest<HTMLElement>('[data-index]')?.dataset['index']);
    if (Number.isNaN(current)) return;
    const step: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 10, ArrowUp: -10 };
    let next: number | undefined = step[event.key] === undefined ? undefined : current + step[event.key]!;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = seats.length - 1;
    if (next === undefined || next < 0 || next >= seats.length) return;
    event.preventDefault();
    mapRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
  }

  return (
    <>
      <p id={hintId} className="muted map-hint">
        {t.seatMapHint}
      </p>
      <div
        ref={mapRef}
        className="seat-map"
        data-testid="seat-map"
        role="group"
        aria-label={t.seatMapLabel}
        aria-describedby={hintId}
        // The venue plan has seat 1 on the left in every language.
        dir="ltr"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onFocus={(event) => {
          const id = (event.target as HTMLElement).dataset['seat'];
          if (id) setRoving(id);
        }}
      >
        <div className="stage" aria-hidden="true">
          {t.stage}
        </div>
        <div className="sections">
          {SECTIONS.map((section) => (
            <section key={section} className="section" aria-labelledby={`section-${section}`}>
              <h3 id={`section-${section}`} dir={directionOf(locale)}>
                {tf('sectionLabel', { section })}
              </h3>
              {[...(grouped.get(section) ?? [])].map(([row, entries]) => (
                <div key={row} className="seat-row">
                  <span className="row-number" aria-hidden="true">
                    {row}
                  </span>
                  {entries.map(({ seat, index }) => {
                    const isSelected = selected.has(seat.seatId);
                    return (
                      <Seat
                        key={seat.seatId}
                        seat={seat}
                        index={index}
                        selected={isSelected}
                        tabbable={seat.seatId === tabbableId}
                        statusText={t[STATUS_KEY[isSelected ? 'selected' : seat.status]]}
                        onToggle={stableToggle}
                      />
                    );
                  })}
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}

export function Legend() {
  const { t } = useI18n();
  const views: View[] = ['free', 'selected', 'mine', 'held', 'booked'];
  return (
    <ul className="legend" aria-label={t.legendLabel}>
      {views.map((view) => (
        <li key={view}>
          <span className={`seat seat-${view} seat-sample`} aria-hidden="true">
            <span className="seat-mark">{MARK[view]}</span>
          </span>
          {t[STATUS_KEY[view]]}
        </li>
      ))}
    </ul>
  );
}
