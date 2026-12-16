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
import { Fill } from './fill';
import { SeatList } from './seat-list';
import { SelectionPanel } from './selection-panel';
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
/** Waits, and gives up with the signal's reason when the page is left. */
const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** The change the user made last; only its own button shows that it is busy. */
type Action = 'hold' | 'confirm' | 'cancel' | 'join' | 'leave';

/**
 * Everything on screen that belongs to one user. The page gives it `key={name}`, so a new name starts from nothing and
 * the old user's polling, answers in flight and selection are dropped with it.
 */
export function Board({ name }: { name: string }) {
  const { t } = useI18n();
  const clock = useMemo(() => createServerClock(), [name]);
  const api = useMemo(() => createApi(name, clock), [name, clock]);
  const [event, setEvent] = useState<EventResponse | null>(null);
  const [seats, setSeats] = useState<SeatDto[] | null>(null);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [offline, setOffline] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [limitReached, setLimitReached] = useState(false);
  const [busyAction, setBusyAction] = useState<Action | null>(null);
  const [error, setError] = useState<ShownError | null>(null);
  const [notice, setNotice] = useState<keyof Messages | null>(null);
  const [noticeSeats, setNoticeSeats] = useState<string[]>([]);
  const [blockedUntil, setBlockedUntil] = useState<number | null>(null);
  const eventLoaded = useRef(false);
  const pollerRef = useRef<Poller | null>(null);
  /** Counts changes made by this user; an answer to a poll that began before a change is out of date. */
  const changes = useRef(0);
  const lastHold = useRef<ActiveHoldDto | null>(null);
  /** True while a click of this user is on its way: what the server will answer is not yet known. */
  const inFlight = useRef(false);
  /** Ends when this board is left (another name, or the page closing): its clicks send nothing more. */
  const lifetime = useRef(new AbortController());
  const waitSeconds = useSecondsLeft(blockedUntil, deviceNow);

  useEffect(() => {
    lifetime.current = new AbortController();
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
            setNoticeSeats(booking.seatIds);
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
      lifetime.current.abort();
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
  async function send<T>(
    call: (key: string, signal: AbortSignal) => Promise<ApiResult<T>>,
    signal: AbortSignal,
  ): Promise<ApiResult<T>> {
    const action = createUserAction();
    let result = await call(action.key, signal);
    for (let attempt = 1; !result.ok && result.code === 'NETWORK' && attempt < SEND_ATTEMPTS; attempt++) {
      await pause(RETRY_DELAY_MS, signal); // rejects when the page is left: the retry is never sent
      result = await call(action.key, signal);
    }
    return result;
  }

  /**
   * Runs one change by the user and keeps the page honest about what the server answered. Resolves to whether it
   * worked. When the board is left meanwhile (a new name), nothing is shown and it resolves to false.
   */
  async function change<T>(
    action: Action,
    call: (signal: AbortSignal) => Promise<ApiResult<T>>,
    onDone: (value: T) => void,
  ): Promise<boolean> {
    const signal = lifetime.current.signal;
    setBusyAction(action);
    setError(null);
    setNotice(null);
    inFlight.current = true;
    let result: ApiResult<T>;
    try {
      result = await call(signal);
    } catch {
      return false; // left while waiting: the answer, if any, belongs to a user who is no longer on screen
    } finally {
      inFlight.current = false;
    }
    changes.current++;
    setBusyAction(null);
    if (result.ok) {
      onDone(result.value);
    } else if (result.code === 'RATE_LIMITED') {
      setBlockedUntil(Date.now() + (result.retryAfterSeconds ?? 1) * 1000);
    } else {
      setError({ code: result.code, ...(result.unavailable ? { unavailable: result.unavailable } : {}) });
    }
    pollerRef.current?.refresh();
    return result.ok;
  }

  const setActiveHold = (activeHold: ActiveHoldDto | null) => {
    lastHold.current = activeHold;
    setMe((previous) => (previous ? { ...previous, activeHold } : previous));
  };

  const holdSelected = () =>
    change(
      'hold',
      (signal) => send((key, sent) => api.hold([...selected], key, sent), signal),
      (held) => {
        setActiveHold({ holdId: held.holdId, seatIds: held.seatIds, expiresAt: held.expiresAt, fromWaitlist: false });
        clear();
      },
    );

  const confirmHold = (hold: ActiveHoldDto) =>
    change(
      'confirm',
      (signal) => send((key, sent) => api.confirm(hold.holdId, key, sent), signal),
      (booked) => {
        setActiveHold(null);
        setNoticeSeats(booked.seatIds);
        setNotice('noticeConfirmed');
      },
    );

  const cancelHold = (hold: ActiveHoldDto) =>
    change(
      'cancel',
      (signal) => api.cancelHold(hold.holdId, signal),
      () => {
        setActiveHold(null);
        setNotice('noticeCancelled');
      },
    );

  const joinWaitlist = (section: Section, count: number) =>
    change(
      'join',
      (signal) => api.joinWaitlist(section, count, signal),
      () => undefined, // the entry appears with the next answer of /me, which `change` asks for
    );

  const leaveWaitlist = (entryId: string) =>
    change(
      'leave',
      (signal) => api.leaveWaitlist(entryId, signal),
      () => undefined,
    );

  // Stable, because the panel runs it from an effect. At zero the panel only disables Confirm; the server decides, and
  // the hold leaves the screen when /me stops returning it.
  const holdReachedZero = useCallback(() => {
    pollerRef.current?.refresh();
  }, []);

  const activeHold = me?.activeHold ?? null;
  // The wait comes from the server's Retry-After and ends by itself; no other message or action ends it early.
  const waiting = waitSeconds > 0;
  const busy = busyAction !== null;
  const freeSeats = seats ? seats.filter((seat) => seat.status === 'free').length : null;

  // The order of the page is the order of reading and of the Tab key (SPEC section 8): the map is what people come for.
  return (
    <div className="board">
      <EventHeader event={event} freeSeats={freeSeats} totalSeats={seats?.length ?? 0} />
      <ConnectionStatus offline={offline} />
      <div role="status" className={notice ? 'notice' : undefined} data-testid="notice">
        {notice && (
          <Fill text={t[notice]} slot="seats">
            <SeatList ids={noticeSeats} prose />
          </Fill>
        )}
      </div>
      {error && <ErrorMessage error={error} waitSeconds={0} />}
      {waiting && <ErrorMessage key={blockedUntil} error={{ code: 'RATE_LIMITED' }} waitSeconds={waitSeconds} />}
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
      <div className="map-area">
        <Legend />
        {seats ? (
          <SeatMap seats={seats} selected={selected} onToggle={toggle} />
        ) : (
          <p className="muted">{t.seatsLoading}</p>
        )}
      </div>
      <div className="side">
        <SelectionPanel
          selected={selected}
          limitReached={limitReached}
          blocked={busy || activeHold !== null || waiting}
          holding={busyAction === 'hold'}
          hasHold={activeHold !== null}
          error={error}
          waitSeconds={waitSeconds}
          onClear={clear}
          onHold={() => void holdSelected()}
        />
        <WaitlistPanel
          entries={me?.waitlist ?? []}
          busy={busy}
          joining={busyAction === 'join'}
          onJoin={joinWaitlist}
          onLeave={leaveWaitlist}
        />
        <BookingsList bookings={me?.bookings ?? []} />
      </div>
    </div>
  );
}
