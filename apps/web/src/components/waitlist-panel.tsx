'use client';

import type { Section, WaitlistEntryDto } from '@booking/contracts';
import { MAX_SEATS_PER_HOLD, SECTIONS } from '@booking/contracts';
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useI18n } from '../i18n/context';
import { focusIsLost, isInView } from '../lib/focus';

interface Props {
  entries: readonly WaitlistEntryDto[];
  /** Some change is on its way: every button waits. */
  busy: boolean;
  /** The change on its way is joining: only then does the Join button say so. */
  joining: boolean;
  onJoin: (section: Section, count: number) => void;
  /** Resolves to whether the entry was left. */
  onLeave: (entryId: string) => Promise<boolean>;
}

/** How long a failed Leave may still turn out to have worked. */
const STALE_AFTER_MS = 4000;

const COUNTS = Array.from({ length: MAX_SEATS_PER_HOLD }, (_, index) => index + 1);

export function WaitlistPanel({ entries, busy, joining, onJoin, onLeave }: Props) {
  const { t, tf, plural } = useI18n();
  const sectionId = useId();
  const countId = useId();
  const [section, setSection] = useState<Section>(SECTIONS[0]);
  const [count, setCount] = useState(2);
  const list = useRef<HTMLUListElement>(null);
  const sectionSelect = useRef<HTMLSelectElement>(null);
  /** The entry being left and the place of its button: the entry leaves the page with the next answer of /me. */
  const leaving = useRef<{ entryId: string; index: number } | null>(null);

  // The button that had the keyboard is gone: focus goes to the next entry's button, else to the form. While a change
  // is on its way the buttons are disabled and cannot take focus, so this waits for it to end (hence `busy`).
  useEffect(() => {
    const gone = leaving.current;
    if (busy || !gone) return;
    const entry = entries.find((candidate) => candidate.entryId === gone.entryId);
    if (entry) {
      // Leaving did nothing: the entry was offered at the same moment. The place is forgotten, or minutes later it
      // would pull the focus away when the offer is confirmed.
      if (entry.status !== 'waiting') leaving.current = null;
      return;
    }
    leaving.current = null;
    // Only if the focus was lost with the button (or sits on one that is still here). Someone who has moved on to a
    // seat or a field keeps it.
    if (!focusIsLost() && !list.current?.contains(document.activeElement)) return;
    const buttons = list.current?.querySelectorAll('button') ?? [];
    const next = buttons[Math.min(gone.index, buttons.length - 1)] ?? sectionSelect.current;
    next?.focus({ preventScroll: isInView(next) });
  }, [entries, busy]);

  async function leave(entryId: string, event: MouseEvent<HTMLButtonElement>) {
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    leaving.current = { entryId, index: buttons.indexOf(event.currentTarget) };
    await onLeave(entryId);
    // The next poll removes the entry, after a success and after a lost answer that was one. Keep the place for a few
    // polls only: if the entry is still there then, nothing happened.
    window.setTimeout(() => {
      if (leaving.current?.entryId === entryId) leaving.current = null;
    }, STALE_AFTER_MS);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    onJoin(section, count);
  }

  return (
    <section className="panel" data-testid="waitlist" aria-labelledby="waitlist-heading">
      <h2 id="waitlist-heading">{t.waitlistHeading}</h2>
      <p className="muted">{t.waitlistIntro}</p>
      <form className="waitlist-form" onSubmit={submit}>
        <label htmlFor={sectionId}>{t.waitlistSection}</label>
        <select
          ref={sectionSelect}
          id={sectionId}
          value={section}
          onChange={(event) => setSection(event.target.value as Section)}
        >
          {SECTIONS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <label htmlFor={countId}>{t.waitlistSeatsWanted}</label>
        <select id={countId} value={count} onChange={(event) => setCount(Number(event.target.value))}>
          {COUNTS.map((number) => (
            <option key={number} value={number}>
              {number}
            </option>
          ))}
        </select>
        <button type="submit" disabled={busy}>
          {joining ? t.waitlistJoining : t.waitlistJoin}
        </button>
      </form>
      {entries.length === 0 ? (
        <p className="muted">{t.waitlistEmpty}</p>
      ) : (
        <ul ref={list} className="waitlist-entries">
          {entries.map((entry) => (
            <li key={entry.entryId}>
              {/* Each part is isolated, so the letter and the digit never join into one left-to-right run. */}
              <span>
                <bdi>{tf('sectionLabel', { section: entry.section })}</bdi> ·{' '}
                <bdi>{plural('seatCount', entry.count)}</bdi>
              </span>
              {entry.status === 'waiting' ? (
                <>
                  <span>
                    {t.waitlistPosition} <strong data-testid="position">{entry.position}</strong>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={`${t.waitlistLeave}: ${tf('sectionLabel', { section: entry.section })}`}
                    onClick={(event) => void leave(entry.entryId, event)}
                  >
                    {t.waitlistLeave}
                  </button>
                </>
              ) : (
                <span className="muted">{t.waitlistOffered}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
