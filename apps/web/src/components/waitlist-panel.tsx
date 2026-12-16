'use client';

import type { Section, WaitlistEntryDto } from '@booking/contracts';
import { MAX_SEATS_PER_HOLD, SECTIONS } from '@booking/contracts';
import { useId, useState, type FormEvent } from 'react';
import { useI18n } from '../i18n/context';

interface Props {
  entries: readonly WaitlistEntryDto[];
  busy: boolean;
  onJoin: (section: Section, count: number) => void;
  onLeave: (entryId: string) => void;
}

const COUNTS = Array.from({ length: MAX_SEATS_PER_HOLD }, (_, index) => index + 1);

export function WaitlistPanel({ entries, busy, onJoin, onLeave }: Props) {
  const { t, tf, plural } = useI18n();
  const sectionId = useId();
  const countId = useId();
  const [section, setSection] = useState<Section>(SECTIONS[0]);
  const [count, setCount] = useState(2);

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
        <select id={sectionId} value={section} onChange={(event) => setSection(event.target.value as Section)}>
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
          {busy ? t.waitlistJoining : t.waitlistJoin}
        </button>
      </form>
      {entries.length === 0 ? (
        <p className="muted">{t.waitlistEmpty}</p>
      ) : (
        <ul className="waitlist-entries">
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
                    onClick={() => onLeave(entry.entryId)}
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
