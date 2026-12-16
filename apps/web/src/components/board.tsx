'use client';

import type { ActiveHoldDto, EventResponse, MeResponse, SeatDto, Section } from '@booking/contracts';
import { MAX_SEATS_PER_HOLD } from '@booking/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n/context';
import { createApi, type ApiResult } from '../lib/api';
import { createPoller, type Poller } from '../lib/polling';
import { createServerClock } from '../lib/server-clock';
import { createUserAction } from '../lib/user-action';
import type { Messages } from '../i18n/index';
import { BookingsList } from './bookings-list';
import { ConnectionStatus } from './connection-status';
import { useSecondsLeft } from './countdown';
import { ErrorMessage, type ShownError } from './error-message';
import { HoldPanel } from './hold-panel';
import { EventHeader } from './event-header';
import { OfferNotice } from './offer-notice';
import { SeatList } from './seat-list';
import { Legend, SeatMap } from './seat-map';
import { WaitlistPanel } from './waitlist-panel';

/** Failures in a row before the page says it is offline: one lost request is not an outage. */
const OFFLINE_AFTER_FAILURES = 2;
const POLL_INTERVAL_MS = 1000;
/** A round that has not answered by now counts as a failure: a stalled request must not freeze live updates. */
const POLL_TIMEOUT_MS = 4000;
/** One click is sent up to this many times, and only when no answer came back at all. */
const SEND_ATTEMPTS = 3;
const RETRY_DELAY_MS = 1000;
const deviceNow = () => Date.now();
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Everything on screen that belongs to one user. The page gives it `key={name}`, so a new name starts from nothing and
 * the old user's polling, answers in flight and selection are dropped with it.
 */
export function Board({ name }: { name: string }) {
  const { t, tf } = useI18n();
  const clock = useMemo(() => createServerClock(), [name]);
  const api = useMemo(() => createApi(name, clock), [name, clock]);
  const [event, setEvent] = useState<EventResponse | null>(null);
  const [seats, setSeats] = useState<SeatDto[] | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [limitReached, setLimitReached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ShownError | null>(null);
  const [notice, setNotice] = useState<keyof Messages | null>(null);
  const [noticeSeats, setNoticeSeats] = useState('');
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const eventLoaded = useRef(false);
  const pollerRef = useRef<Poller | null>(null);
  /** Counts changes made by this user; an answer to a poll that began before a change is out of date. */
  const changes = useRef(0);
  const lastHold = useRef<ActiveHoldDto | null>(null);
  /** True while a click of this user is on its way: what the server will answer is not yet known. */
  const inFlight = useRef(false);
  const waitSeconds = useSecondsLeft(blockedUntil, deviceNow);

  useEffect(() => {
    let failures = 0;
    const poller = createPoller(async (pollerSignal) => {
      const signal = AbortSignal.any([pollerSignal, AbortSignal.timeout(POLL_TIMEOUT_MS)]);
      const changesBefore = changes.current;
      try {
        const [seatsResult, meResult, eventResult] = await Promise.all([
          api.seats(signal),
          api.me(signal),
          eventLoaded.current ? null : api.event(signal),
        ]);
        if (pollerSignal.aborted || changesBefore !== changes.current) return; // a newer user, a hidden tab or a change since: stale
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
        const before = lastHold.current;
        lastHold.current = meResult.value.activeHold;
        // The hold is gone. Only the server's answer says why: a booking with its seats means it was confirmed (here, in
        // another tab, or with a lost answer); otherwise, close to its end, it ran out. While a click of ours is on its
        // way the answer to that click says it, and nothing is guessed.
        if (before && !meResult.value.activeHold && !inFlight.current) {
          const held = [...before.seatIds].sort().join();
          const booking = meResult.value.bookings.find((b) => [...b.seatIds].sort().join() === held);
          if (booking) {
            setNoticeSeats(booking.seatIds.join(', '));
            setNotice('noticeConfirmed');
          } else if (Date.parse(before.expiresAt) - clock.nowMs() < 2000) {
            setNotice('noticeExpired');
          }
        }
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
    pollerRef.current = poller;
    const onVisibility = () => (document.hidden ? poller.stop() : poller.start());
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) poller.start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      poller.stop();
      pollerRef.current = null;
    };
  }, [api, clock]);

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

  /** Sends one click. The same key goes again only when no answer came at all; any answer ends the click. */
  async function send<T>(call: (key: string) => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
    const action = createUserAction();
    let result = await call(action.key);
    for (let attempt = 1; !result.ok && result.code === 'NETWORK' && attempt < SEND_ATTEMPTS; attempt++) {
      await pause(RETRY_DELAY_MS);
      result = await call(action.key);
    }
    return result;
  }

  /** Runs one change by the user and keeps the page honest about what the server answered. */
  async function change<T>(call: () => Promise<ApiResult<T>>, onDone: (value: T) => void) {
    setBusy(true);
    setError(null);
    setNotice(null);
    inFlight.current = true;
    const result = await call().finally(() => {
      inFlight.current = false;
    });
    changes.current++;
    setBusy(false);
    if (result.ok) {
      onDone(result.value);
    } else {
      setError({ code: result.code, ...(result.unavailable ? { unavailable: result.unavailable } : {}) });
      if (result.code === 'RATE_LIMITED') setBlockedUntil(Date.now() + (result.retryAfterSeconds ?? 1) * 1000);
    }
    pollerRef.current?.refresh();
  }

  const setActiveHold = (activeHold: ActiveHoldDto | null) => {
    lastHold.current = activeHold;
    setMe((previous) => (previous ? { ...previous, activeHold } : previous));
  };

  const holdSelected = () =>
    change(
      () => send((key) => api.hold([...selected], key)),
      (held) => {
        setActiveHold({ holdId: held.holdId, seatIds: held.seatIds, expiresAt: held.expiresAt, fromWaitlist: false });
        clear();
      },
    );

  const confirmHold = (hold: ActiveHoldDto) =>
    change(
      () => send((key) => api.confirm(hold.holdId, key)),
      (booked) => {
        setActiveHold(null);
        setNoticeSeats(booked.seatIds.join(', '));
        setNotice('noticeConfirmed');
      },
    );

  const cancelHold = (hold: ActiveHoldDto) =>
    change(
      () => api.cancelHold(hold.holdId),
      () => {
        setActiveHold(null);
        setNotice('noticeCancelled');
      },
    );

  const joinWaitlist = (section: Section, count: number) =>
    change(
      () => api.joinWaitlist(section, count),
      () => undefined, // the entry appears with the next answer of /me, which `change` asks for
    );

  const leaveWaitlist = (entryId: string) =>
    change(
      () => api.leaveWaitlist(entryId),
      () => undefined,
    );

  // Stable, because the panel runs it from an effect. At zero the panel only disables Confirm; the server decides, and
  // the hold leaves the screen when /me stops returning it.
  const holdReachedZero = useCallback(() => {
    pollerRef.current?.refresh();
  }, []);

  const activeHold = me?.activeHold ?? null;
  const waiting = error?.code === 'RATE_LIMITED' && waitSeconds > 0;
  const freeSeats = seats ? seats.filter((seat) => seat.status === 'free').length : null;

  return (
    <>
      <EventHeader event={event} freeSeats={freeSeats} totalSeats={seats?.length ?? 0} />
      <ConnectionStatus offline={offline} />
      <div role="status" className={notice ? 'notice' : undefined} data-testid="notice">
        {notice && tf(notice, { seats: noticeSeats })}
      </div>
      {error && (error.code !== 'RATE_LIMITED' || waiting) && <ErrorMessage error={error} waitSeconds={waitSeconds} />}
      <OfferNotice hold={activeHold?.fromWaitlist ? activeHold : null} now={clock.nowMs} />
      {activeHold && (
        <HoldPanel
          hold={activeHold}
          now={clock.nowMs}
          busy={busy}
          onConfirm={() => void confirmHold(activeHold)}
          onCancel={() => void cancelHold(activeHold)}
          onZero={holdReachedZero}
        />
      )}
      <section className="panel" data-testid="selection" aria-live="polite">
        <h2>{t.selectionHeading}</h2>
        {selected.size === 0 ? (
          <p className="muted">{tf('selectionEmpty', { max: MAX_SEATS_PER_HOLD })}</p>
        ) : (
          <p>
            <strong>{tf('selectionCount', { count: selected.size, max: MAX_SEATS_PER_HOLD })}</strong>
            {': '}
            <SeatList ids={[...selected]} />{' '}
            <button type="button" className="link" onClick={clear}>
              {t.selectionClear}
            </button>
          </p>
        )}
        {limitReached && <p className="field-error">{tf('selectionLimit', { max: MAX_SEATS_PER_HOLD })}</p>}
        <p>
          <button
            type="button"
            className="primary"
            disabled={selected.size === 0 || busy || activeHold !== null || waiting}
            onClick={() => void holdSelected()}
          >
            {busy ? t.holdBusy : t.holdButton}
          </button>
        </p>
        {activeHold && <p className="muted">{t.holdAlready}</p>}
      </section>
      <WaitlistPanel entries={me?.waitlist ?? []} busy={busy} onJoin={joinWaitlist} onLeave={leaveWaitlist} />
      <Legend />
      {seats ? (
        <SeatMap seats={seats} selected={selected} onToggle={toggle} />
      ) : (
        <p className="muted">{t.seatsLoading}</p>
      )}
      <BookingsList bookings={me?.bookings ?? []} />
    </>
  );
}
