'use client';

import type { Section, WaitlistEntryDto } from '@booking/contracts';
import { MAX_SEATS_PER_HOLD, SECTIONS } from '@booking/contracts';
import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { useI18n } from '../i18n/context';
import { focusIfLost } from '../lib/focus';
import { ChevronIcon } from './icons';

interface Props {
  entries: readonly WaitlistEntryDto[];
  /** The sections without a free seat: the reason to have a waitlist at all. */
  fullSections: readonly Section[];
  /** Some change is on its way: every button waits. */
  busy: boolean;
  /** The change on its way is joining: only then does the Join button say so. */
  joining: boolean;
  onJoin: (section: Section, count: number) => void;
  /** Resolves to whether the entry was left. */
  onLeave: (entryId: string) => Promise<boolean>;
}

/**
 * How long the place of a pressed Leave button is kept. The next polls remove the entry if Leave worked, also when its
 * answer was lost; if the entry is still there after this time, nothing happened.
 */
const STALE_AFTER_MS = 4000;

const COUNTS = Array.from({ length: MAX_SEATS_PER_HOLD }, (_, index) => index + 1);

/** One line until it is of use: it opens by itself when a section is full or the person is on a list. */
export function WaitlistPanel({ entries, fullSections, busy, joining, onJoin, onLeave }: Props) {
  const { t, tf, plural, locale } = useI18n();
  const sectionId = useId();
  const countId = useId();
  const formId = useId();
  const [chosenSection, setSection] = useState<Section | null>(null);
  const section = chosenSection ?? SECTIONS[0];
  const [open, setOpen] = useState(false);
  /** The page opens it once; after that only the person opens and closes it. */
  const [openedByPage, setOpenedByPage] = useState(false);
  const [count, setCount] = useState(2);
  const list = useRef<HTMLUListElement>(null);
  const sectionSelect = useRef<HTMLSelectElement>(null);
  /** The entry being left and the place of its button: the entry leaves the page with the next answer of /me. */
  const leaving = useRef<{ entryId: string; index: number } | null>(null);

  const firstFull = fullSections[0];
  const useful = firstFull !== undefined || entries.length > 0;
  // Set while rendering, not in an effect: the panel is open in the same frame that shows the full section.
  if (useful && !openedByPage) {
    setOpenedByPage(true);
    setOpen(true);
    if (firstFull !== undefined) setSection((chosen) => chosen ?? firstFull);
  }

  // The button that had the keyboard is gone: focus goes to the next entry's button, else to the form. While a change
  // is on its way the buttons are disabled and cannot take focus, so this waits for it to end (hence `busy`).
  useEffect(() => {
    const gone = leaving.current;
    if (busy || !gone) return;
    const entry = entries.find((candidate) => candidate.entryId === gone.entryId);
    // Still waiting: Leave did nothing, and the place is kept for the polls that may still remove the entry.
    if (entry?.status === 'waiting') return;
    // Removed, or offered at the same moment (the button is gone either way). The place is forgotten, or minutes later
    // it would pull the focus away.
    leaving.current = null;
    const buttons = list.current?.querySelectorAll('button') ?? [];
    focusIfLost(buttons[Math.min(gone.index, buttons.length - 1)] ?? sectionSelect.current);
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
    <section
      className={firstFull === undefined ? 'panel waitlist' : 'panel waitlist waitlist-useful'}
      data-testid="waitlist"
      aria-labelledby="waitlist-heading"
    >
      <h2 id="waitlist-heading">
        <button
          type="button"
          className="disclosure"
          aria-expanded={open}
          aria-controls={formId}
          onClick={() => setOpen(!open)}
        >
          {t.waitlistHeading}
          <ChevronIcon />
        </button>
      </h2>
      <div id={formId} hidden={!open}>
        {fullSections.length > 0 && (
          <p>
            <strong>{tf('waitlistFull', { sections: fullSections.join(locale === 'ar' ? '، ' : ', ') })}</strong>
          </p>
        )}
        <p className="muted">{t.waitlistIntro}</p>
        <form className="waitlist-form" onSubmit={submit}>
          <div className="field">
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
          </div>
          <div className="field">
            <label htmlFor={countId}>{t.waitlistSeatsWanted}</label>
            <select id={countId} value={count} onChange={(event) => setCount(Number(event.target.value))}>
              {COUNTS.map((number) => (
                <option key={number} value={number}>
                  {number}
                </option>
              ))}
            </select>
          </div>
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
      </div>
    </section>
  );
}
