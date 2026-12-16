import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mustHold, newUser } from '../support/api.js';
import { envelopeOf, publishWork, queueLength } from '../support/broker.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  expireIn,
  lockEvent,
  rows,
  sleep,
  waitFor,
} from '../support/db.js';
import { killBothWorkers, restoreWorkers, startBothWorkers, startBothWorkersNow } from '../support/services.js';

// The worker has no test hook, so a relay that died at a chosen moment cannot be made to die there. What it leaves
// behind is only a row in `outbox`, so these tests write that row's state with SQL and let live workers find it.
// Only the relay's own crash is simulated this way; the recovery that follows is the real code on the real stack.

let eventId: string;
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(() => dropTestEvent(eventId));
// Workers first (never leave one paused or dead, even after a failure), then nothing may have reached the DLQ.
let deadLettersBefore = 0;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
afterAll(async () => {
  try {
    await restoreWorkers();
  } finally {
    expect(await queueLength('booking.dlq')).toBe(deadLettersBefore);
  }
});

const workOf = async (holdId: string) =>
  (await rows(`SELECT * FROM outbox WHERE work_key = 'hold.expire:' || $1::text`, [holdId]))[0];
const holdOf = async (holdId: string) => (await rows(`SELECT * FROM holds WHERE id = $1::uuid`, [holdId]))[0];

describe('R10: a relay that died leaves work that is picked up again', () => {
  it('died after claiming, before publishing: nothing happens until the lease ends, then the hold expires once', async () => {
    // Live workers stay up. The row is not due until the single statement below, so no relay can see it half-written:
    // it is overdue, claimed for 2 s and unpublished, exactly what a relay that died after its claim leaves.
    await startBothWorkers();
    const holdId = await mustHold(eventId, newUser('claimed'), ['A-1-1']);
    const [claim] = await rows<{ lease: string }>(
      `WITH moved AS (
         UPDATE holds SET created_at = d.at - interval '10 minutes', expires_at = d.at
           FROM (SELECT clock_timestamp() - interval '1 second' AS at) d WHERE id = $1::uuid RETURNING expires_at)
       UPDATE outbox SET available_at = (SELECT expires_at FROM moved), claimed_until = clock_timestamp() + interval '2 seconds'
        WHERE work_key = 'hold.expire:' || $1::text RETURNING claimed_until::text AS lease`,
      [holdId],
    );

    await sleep(1000); // well inside the lease
    expect((await holdOf(holdId)).status).toBe('active');
    expect((await workOf(holdId)).published_at).toBeNull();

    await waitFor('the hold to expire', async () => (await holdOf(holdId)).status === 'expired', 30_000);
    const work = await workOf(holdId);
    expect(work.completed_at).not.toBeNull();
    const [{ after }] = await rows(`SELECT $1::timestamptz >= $2::timestamptz AS after`, [
      work.completed_at,
      claim!.lease,
    ]);
    expect(after).toBe(true); // the work was not done before the lease ended
    expect(work.resend_count).toBe(0);

    await sleep(1500);
    expect((await workOf(holdId)).completed_at).toEqual(work.completed_at); // once: nothing completed it again
    expect(await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-1-1'`, [eventId])).toEqual([
      { state: 'free' },
    ]);
    await expectNoViolations(eventId);
  }, 60_000);

  it('died after the broker confirmed, before recording it: the message exists and the row looks unpublished', async () => {
    await killBothWorkers();
    const holdId = await mustHold(eventId, newUser('confirmed'), ['A-1-2']);
    await expireIn(holdId, -1000);
    await rows(
      `UPDATE outbox SET claimed_until = clock_timestamp() + interval '2 seconds' WHERE work_key = 'hold.expire:' || $1::text`,
      [holdId],
    );
    await publishWork(envelopeOf(await workOf(holdId))); // what the dead relay had already sent
    expect((await workOf(holdId)).published_at).toBeNull();

    // The consumer must not finish the work before the relay has sent its own copy. So the event is locked while the
    // workers start: the consumer waits for the lock (the relay takes none), the lease ends, the relay publishes the
    // same message again, and only then is the lock let go. Two copies are delivered, one effect is allowed.
    const unlock = await lockEvent(eventId);
    try {
      await startBothWorkersNow();
      await waitFor(
        'the relay to publish its own copy',
        async () => (await workOf(holdId)).published_at !== null,
        9000,
      );
    } finally {
      await unlock();
    }

    await waitFor('the hold to expire', async () => (await holdOf(holdId)).status === 'expired', 30_000);
    const work = await workOf(holdId);
    expect(work.published_at).not.toBeNull(); // the relay's copy really was sent
    expect(work.completed_at).not.toBeNull();
    const endedAt = (await holdOf(holdId)).ended_at;
    await sleep(3000); // the second copy has been handled by now
    const later = await workOf(holdId);
    expect(later.completed_at).toEqual(work.completed_at);
    expect(later.last_error).toBeNull(); // neither copy failed and was retried
    expect((await holdOf(holdId)).ended_at).toEqual(endedAt);
    expect(await rows(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = 'A-1-2'`, [eventId])).toEqual([
      { state: 'free' },
    ]);
    await expectNoViolations(eventId);
  }, 90_000);

  it('message lost after it was recorded as published: it is sent again once, after 60 s', async () => {
    await killBothWorkers();
    const holdId = await mustHold(eventId, newUser('lost'), ['A-1-3']);
    await expireIn(holdId, -1000);
    // Recorded as published 80 s ago, and no message in any queue: the broker lost it.
    await rows(
      `UPDATE outbox SET published_at = clock_timestamp() - interval '80 seconds', claimed_until = clock_timestamp() - interval '50 seconds'
        WHERE work_key = 'hold.expire:' || $1::text`,
      [holdId],
    );

    await startBothWorkers();

    await waitFor('the hold to expire', async () => (await holdOf(holdId)).status === 'expired', 60_000);
    const work = await workOf(holdId);
    expect(work.resend_count).toBe(1);
    expect(work.completed_at).not.toBeNull();
    await expectNoViolations(eventId);
  }, 120_000);
});
