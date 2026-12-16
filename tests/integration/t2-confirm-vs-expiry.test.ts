import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirm, me, mustHold, newUser } from '../support/api.js';
import {
  createTestEvent, dropTestEvent, expectNoViolations, expireIn, lockEvent, rows, sleep, waitFor,
} from '../support/db.js';

let eventId: string;
beforeAll(async () => void (eventId = await createTestEvent()));
afterAll(() => dropTestEvent(eventId));

const outcome = async (holdId: string) =>
  (
    await rows(
      `SELECT h.status, s.state, s.booking_id IS NOT NULL AS owned_by_booking,
              (SELECT count(*)::int FROM bookings b WHERE b.hold_id = h.id) AS bookings
         FROM holds h JOIN hold_seats hs ON hs.hold_id = h.id
         JOIN seats s ON s.event_id = hs.event_id AND s.seat_id = hs.seat_id
        WHERE h.id = $1`,
      [holdId],
    )
  )[0];
const BOOKED = { status: 'confirmed', state: 'booked', owned_by_booking: true, bookings: 1 };
const RELEASED = { status: 'expired', state: 'free', owned_by_booking: false, bookings: 0 };

describe('T2: confirm and expiry at the same moment', () => {
  it('50 races through the real worker each end in exactly one consistent result', async () => {
    const wins = { confirm: 0, expiry: 0 };

    for (let run = 0; run < 50; run++) {
      const user = newUser('t2');
      const seat = `${'ABCDE'[run % 5]}-${1 + Math.floor(run / 5)}-1`;
      const holdId = await mustHold(eventId, user, [seat]);

      // The deadline is 400 ms away. Confirms are sent from 200 ms before it to 60 ms after it, in steps of 10 ms, so
      // the close race is met (seven steps are within 30 ms of it) and a slow machine, which delays every confirm by
      // some tens of ms, still lets the early ones win. The worker picks the expiry up itself.
      await expireIn(holdId, 400);
      await sleep(200 + (run % 27) * 10);
      const response = await confirm(holdId, user);

      const final = await waitFor('hold to reach a final state', async () => {
        const row = await outcome(holdId);
        return row?.status !== 'active' && row;
      });
      if (response.status === 200) {
        wins.confirm++;
        expect(final).toEqual(BOOKED);
      } else {
        wins.expiry++;
        expect(response.status).toBe(409);
        expect(response.body.error.code).toBe('HOLD_EXPIRED');
        expect(final).toEqual(RELEASED);
      }
    }

    console.log(`T2 winners: confirm ${wins.confirm}, expiry ${wins.expiry}`);
    // Each run adds to exactly one counter, so the sum proves nothing. Both sides must really have won: the confirms
    // are sent from 200 ms before the deadline to 60 ms after it.
    expect(wins.confirm).toBeGreaterThan(0);
    expect(wins.expiry).toBeGreaterThan(0);
    expect(wins.confirm + wins.expiry).toBe(50);
    await expectNoViolations(eventId);
  }, 120_000);

  it('a confirm sent before the deadline but unblocked after it is refused', async () => {
    // Catches now(), which is frozen at transaction start, being used in place of clock_timestamp().
    const user = newUser('late');
    const holdId = await mustHold(eventId, user, ['A-9-9']);
    const unlock = await lockEvent(eventId);
    try {
      await expireIn(holdId, 400);
      const pending = confirm(holdId, user);
      await waitFor('confirm to wait for the event lock', async () =>
        (await rows(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE '%events%FOR NO KEY UPDATE%'`)).length > 0);
      expect((await rows('SELECT expires_at > clock_timestamp() AS valid FROM holds WHERE id = $1', [holdId]))[0].valid).toBe(true);
      await sleep(500);
      await unlock();
      const response = await pending;
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('HOLD_EXPIRED');
    } finally {
      await unlock();
    }
    await waitFor('the worker to release the seat', async () => (await outcome(holdId))?.status === 'expired');
    expect(await outcome(holdId)).toEqual(RELEASED);
  });

  it('well before the deadline confirm wins, and the hold stays booked while its expiry time passes', async () => {
    const user = newUser('early');
    const holdId = await mustHold(eventId, user, ['A-9-8']);
    await expireIn(holdId, 1_500);
    expect((await confirm(holdId, user)).status).toBe(200);
    // The confirm completes the hold.expire row, so no expiry is ever published for this hold. The deterministic
    // cases where an expiry does arrive are in tests/core/confirm-vs-expiry.test.ts.
    await sleep(2_500);
    expect(await outcome(holdId)).toEqual(BOOKED);
    expect((await me(user)).body.bookings).toHaveLength(1);
    await expectNoViolations(eventId);
  });
});
