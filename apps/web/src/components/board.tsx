'use client';

import type { EventResponse, MeResponse, SeatDto } from '@booking/contracts';
import { MAX_SEATS_PER_HOLD } from '@booking/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/context';
import { createApi } from '../lib/api';
import { createPoller } from '../lib/polling';
import { ConnectionStatus } from './connection-status';
import { EventHeader } from './event-header';
import { Legend, SeatMap } from './seat-map';

/** Failures in a row before the page says it is offline: one lost request is not an outage. */
const OFFLINE_AFTER_FAILURES = 2;
const POLL_INTERVAL_MS = 1000;
/** A round that has not answered by now counts as a failure: a stalled request must not freeze live updates. */
const POLL_TIMEOUT_MS = 4000;

/**
 * Everything on screen that belongs to one user. The page gives it `key={name}`, so a new name starts from nothing and
 * the old user's polling, answers in flight and selection are dropped with it.
 */
export function Board({ name }: { name: string }) {
  const { t, tf } = useI18n();
  const api = useMemo(() => createApi(name), [name]);
  const [event, setEvent] = useState<EventResponse | null>(null);
  const [seats, setSeats] = useState<SeatDto[] | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [limitReached, setLimitReached] = useState(false);
  const eventLoaded = useRef(false);

  useEffect(() => {
    let failures = 0;
    const poller = createPoller(async (pollerSignal) => {
      const signal = AbortSignal.any([pollerSignal, AbortSignal.timeout(POLL_TIMEOUT_MS)]);
      try {
        const [seatsResult, meResult, eventResult] = await Promise.all([
          api.seats(signal),
          api.me(signal),
          eventLoaded.current ? null : api.event(signal),
        ]);
        if (pollerSignal.aborted) return; // a newer user or a hidden tab: this answer is stale
        if (eventResult?.ok) {
          eventLoaded.current = true;
          setEvent(eventResult.value);
        }
        if (!seatsResult.ok || !meResult.ok) {
          failures++;
          if (failures >= OFFLINE_AFTER_FAILURES) setOffline(true);
          return;
        }
        failures = 0;
        setOffline(false);
        setSeats(seatsResult.value);
        setMe(meResult.value);
        // A seat that someone else took is no longer a choice.
        const free = new Set(seatsResult.value.filter((seat) => seat.status === 'free').map((seat) => seat.seatId));
        setSelected((previous) => {
          const kept = [...previous].filter((id) => free.has(id));
          return kept.length === previous.size ? previous : new Set(kept);
        });
      } catch {
        // Aborted by stop(): nothing to report.
      }
    }, POLL_INTERVAL_MS);

    // A hidden tab does not poll; coming back refreshes at once.
    const onVisibility = () => (document.hidden ? poller.stop() : poller.start());
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      poller.stop();
    };
  }, [api]);

  // The latest selection, so `toggle` stays the same function and the 500 seats do not all re-render.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const toggle = useCallback((seatId: string) => {
    const next = new Set(selectedRef.current);
    if (!next.delete(seatId)) {
      if (next.size >= MAX_SEATS_PER_HOLD) {
        setLimitReached(true);
        return;
      }
      next.add(seatId);
    }
    setLimitReached(false);
    setSelected(next);
  }, []);

  const clear = () => {
    setSelected(new Set());
    setLimitReached(false);
  };

  const freeSeats = seats ? seats.filter((seat) => seat.status === 'free').length : null;

  return (
    <>
      <EventHeader event={event} freeSeats={freeSeats} totalSeats={seats?.length ?? 0} />
      <ConnectionStatus offline={offline} />
      {me?.activeHold && (
        <p className="notice" data-testid="your-hold">
          {tf('yourHold', { seats: me.activeHold.seatIds.join(', ') })}
        </p>
      )}
      <section className="panel" data-testid="selection" aria-live="polite">
        <h2>{t.selectionHeading}</h2>
        {selected.size === 0 ? (
          <p className="muted">{tf('selectionEmpty', { max: MAX_SEATS_PER_HOLD })}</p>
        ) : (
          <p>
            <strong>{tf('selectionCount', { count: selected.size, max: MAX_SEATS_PER_HOLD })}</strong>
            {': '}
            <bdi dir="ltr">{[...selected].join(', ')}</bdi>{' '}
            <button type="button" className="link" onClick={clear}>
              {t.selectionClear}
            </button>
          </p>
        )}
        {limitReached && <p className="field-error">{tf('selectionLimit', { max: MAX_SEATS_PER_HOLD })}</p>}
      </section>
      <Legend />
      {seats ? (
        <SeatMap seats={seats} selected={selected} onToggle={toggle} />
      ) : (
        <p className="muted">{t.seatsLoading}</p>
      )}
    </>
  );
}
