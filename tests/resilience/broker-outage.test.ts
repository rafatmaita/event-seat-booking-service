import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cancel, confirm, hold, joinWaitlist, me, mustHold, newUser, seatMap } from '../support/api.js';
import { queueLength } from '../support/broker.js';
import {
  createTestEvent,
  dropTestEvent,
  expectNoViolations,
  expireIn,
  rows,
  sleep,
  waitFor,
  waitUntilQuiet,
} from '../support/db.js';
import { env } from '../support/env.js';
import {
  consumersPerWorker,
  restoreServices,
  startService,
  startTimes,
  stopService,
  waitForStack,
} from '../support/services.js';
import { fillSectionE, offersOf } from '../support/waitlist.js';

let eventId: string;
let deadLettersBefore: number;
beforeAll(async () => void (deadLettersBefore = await queueLength('booking.dlq')));
beforeEach(async () => void (eventId = await createTestEvent()));
afterEach(async () => {
  try {
    await restoreServices(['rabbitmq']);
    await waitForStack();
  } finally {
    await dropTestEvent(eventId);
  }
});
afterAll(async () => expect(await queueLength('booking.dlq')).toBe(deadLettersBefore));

const oneConsumerSet = { 'holds.expire': 1, 'waitlist.allocate': 1 };
const seatState = async (seatId: string) =>
  (await rows<{ state: string }>(`SELECT state FROM seats WHERE event_id = $1 AND seat_id = $2`, [eventId, seatId]))[0]
    ?.state;

describe('R10: RabbitMQ is away', () => {
  it('sales go on, late confirms are refused, gated seats stay held; after the restart the work is done, once, without restarting a process', async () => {
    const watched = ['api-1', 'api-2', ...env.workers];
    const startedBefore = await startTimes(watched);
    // Each worker has exactly one consumer on each work queue. The queue totals cannot show it: 2 + 0 looks like 1 + 1.
    expect(await consumersPerWorker()).toEqual({ 'worker-1': oneConsumerSet, 'worker-2': oneConsumerSet });

    const seats = ['E-1-1', 'E-1-2'];
    const [owner, waiter, stranger] = [newUser('owner'), newUser('waiter'), newUser('stranger')];
    await fillSectionE(eventId, seats);
    const ownerHold = await mustHold(eventId, owner, seats);
    expect((await joinWaitlist(eventId, waiter, 'E', 2)).status).toBe(201);

    await stopService('rabbitmq');

    // Hold, confirm and cancel need only PostgreSQL.
    const [buyer, quitter] = [newUser('buyer'), newUser('quitter')];
    const bought = await hold(eventId, buyer, ['B-1-1']);
    expect(bought.status).toBe(201);
    expect((await confirm(bought.body.holdId, buyer)).status).toBe(200);
    const quit = await hold(eventId, quitter, ['B-1-2']);
    expect(quit.status).toBe(201);
    expect((await cancel(quit.body.holdId, quitter)).status).toBe(204);
    expect(await seatState('B-1-2')).toBe('free'); // nobody waits in section B

    // A hold that is overdue cannot be confirmed, but nothing frees its seat while the worker gets no message.
    const late = newUser('late');
    const lateHold = await mustHold(eventId, late, ['A-1-1']);
    await expireIn(lateHold, -1000);
    const refused = await confirm(lateHold, late);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'HOLD_EXPIRED']);
    expect(await seatState('A-1-1')).toBe('held');
    expect(
      (await seatMap(eventId, stranger)).body.find((seat: { seatId: string }) => seat.seatId === 'A-1-1').status,
    ).toBe('held');

    // The owner cancels: the seats are gated for the waiter, and nobody else can take them.
    expect((await cancel(ownerHold, owner)).status).toBe(204);
    expect(await seatState('E-1-1')).toBe('handoff');
    expect(
      (await seatMap(eventId, stranger)).body.find((seat: { seatId: string }) => seat.seatId === 'E-1-1').status,
    ).toBe('held');
    const taken = await hold(eventId, stranger, ['E-1-1']);
    expect([taken.status, taken.body.error.code]).toEqual([409, 'SEAT_UNAVAILABLE']);

    await sleep(4000);
    expect(await seatState('A-1-1')).toBe('held'); // still nothing happens without the broker
    expect(await offersOf(eventId)).toEqual([]);

    await startService('rabbitmq');
    await waitFor('the overdue seat to be free', async () => (await seatState('A-1-1')) === 'free', 90_000);
    await waitFor('the waiter to have an offer', async () => (await offersOf(eventId)).length > 0, 90_000);
    await waitUntilQuiet(eventId);
    expect(await offersOf(eventId)).toEqual([{ user_id: waiter, waitlist_entry_id: expect.any(String), seats }]);
    expect((await me(waiter)).body.activeHold).toMatchObject({ seatIds: seats, fromWaitlist: true });
    expect((await me(late)).body.activeHold).toBeNull();

    // The workers found the broker again by themselves: no process was restarted, and each has one set of consumers
    // (not none, not two), also after a few seconds in which a late reconnect or a double one would show.
    await waitFor(
      'each worker to have its consumers again',
      async () => {
        const found = await consumersPerWorker();
        return found['worker-1']?.['holds.expire'] === 1 && found['worker-2']?.['holds.expire'] === 1;
      },
      60_000,
    );
    await sleep(5000);
    expect(await consumersPerWorker()).toEqual({ 'worker-1': oneConsumerSet, 'worker-2': oneConsumerSet });
    expect(await startTimes(watched)).toEqual(startedBefore);
    await expectNoViolations(eventId);
  }, 300_000);
});
