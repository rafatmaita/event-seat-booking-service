'use client';

import type { SeatDto, Section } from '@booking/contracts';
import { SECTIONS } from '@booking/contracts';
import { memo, useCallback, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useI18n } from '../i18n/context';
import { directionOf, type Messages } from '../i18n/index';
import { CheckIcon, CrossIcon, HalfIcon, StarIcon } from './icons';

type View = SeatDto['status'] | 'selected';

/** A shape for each state, so colour is never the only difference. */
const MARK: Record<View, ReactNode> = {
  free: null,
  held: <HalfIcon />,
  booked: <CrossIcon />,
  mine: <StarIcon />,
  selected: <CheckIcon />,
};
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
      {/* The button fills its cell, so there is no dead space between seats; the face is what is drawn. */}
      <span className="seat-face" aria-hidden="true">
        <span className="seat-number">{seat.number}</span>
        {MARK[view] && <span className="seat-mark">{MARK[view]}</span>}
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
  /**
   * The one seat the Tab key reaches. Its section is also the one a phone shows, so the two can never disagree. It
   * starts in the first section that still has a free seat.
   */
  const [roving, setRoving] = useState(() => (seats.find((seat) => seat.status === 'free') ?? seats[0])?.seatId);
  const openSection = seats.find((seat) => seat.seatId === roving)?.section;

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

  const freeIn = (section: Section) => {
    const count = seats.filter((seat) => seat.section === section && seat.status === 'free').length;
    return { count, text: count === 0 ? t.sectionFull : tf('sectionFree', { count }) };
  };

  /** On a phone: shows one section. The Tab key then lands on its first free seat. */
  function showSection(section: Section) {
    const inside = seats.filter((seat) => seat.section === section);
    setRoving((inside.find((seat) => seat.status === 'free') ?? inside[0])?.seatId);
  }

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
    // On a phone the next seat can be in a section that is not shown yet: show it first, or it cannot take the focus.
    flushSync(() => setRoving(seats[next]?.seatId));
    mapRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.focus();
  }

  return (
    <>
      <div className="map-intro">
        <Legend />
        <p id={hintId} className="muted map-hint">
          {t.seatMapHint}
        </p>
      </div>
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
        {/* Only on a phone (CSS): the plan of the venue, which chooses the section below it. */}
        <div className="plan" role="group" aria-label={t.planLabel}>
          {SECTIONS.map((section) => {
            const chosen = [...selected].filter((id) => id.startsWith(`${section}-`)).length;
            const free = freeIn(section);
            return (
              <button
                key={section}
                type="button"
                className={free.count === 0 ? 'plan-section plan-full' : 'plan-section'}
                data-section={section}
                aria-current={section === openSection ? 'true' : undefined}
                onClick={() => showSection(section)}
              >
                <span className="visually-hidden">{tf('sectionLabel', { section })}, </span>
                <span className="plan-letter" aria-hidden="true">
                  {section}
                </span>
                <span className="plan-free" dir={directionOf(locale)}>
                  {free.text}
                </span>
                {chosen > 0 && (
                  <span className="plan-chosen">
                    <span className="visually-hidden">, </span>
                    {chosen}
                    <span className="visually-hidden"> {t.statusSelected}</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="sections">
          {SECTIONS.map((section) => (
            <section
              key={section}
              className="section"
              data-open={section === openSection ? '' : undefined}
              aria-labelledby={`section-${section}`}
            >
              <div className="section-head" dir={directionOf(locale)}>
                <h3 id={`section-${section}`}>{tf('sectionLabel', { section })}</h3>
                <span className="muted">{freeIn(section).text}</span>
              </div>
              <div className="seat-row column-numbers" aria-hidden="true">
                <span />
                {Array.from({ length: 10 }, (_, index) => (
                  <span key={index}>{index + 1}</span>
                ))}
              </div>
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
                        tabbable={seat.seatId === roving}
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

function Legend() {
  const { t } = useI18n();
  const views: View[] = ['free', 'selected', 'mine', 'held', 'booked'];
  return (
    <ul className="legend" aria-label={t.legendLabel}>
      {views.map((view) => (
        <li key={view}>
          <span className={`seat seat-${view} seat-sample`} aria-hidden="true">
            <span className="seat-face">
              <span className="seat-mark">{MARK[view]}</span>
            </span>
          </span>
          {t[STATUS_KEY[view]]}
        </li>
      ))}
    </ul>
  );
}
