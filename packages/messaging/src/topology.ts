import type { WorkType } from '@booking/contracts';
import type { ConfirmChannel } from 'amqplib';

export const COMMANDS_EXCHANGE = 'booking.commands.v1';
export const DEAD_LETTER_EXCHANGE = 'booking.dlx';
export const DEAD_LETTER_QUEUE = 'booking.dlq';

/** One queue per work type; the routing key is the type itself. */
export const WORK_QUEUES = {
  'hold.expire': 'holds.expire',
  'waitlist.allocate': 'waitlist.allocate',
} as const satisfies Record<WorkType, string>;

// SPEC section 5. Redeclaring a queue with other arguments fails, so a change here needs a new queue name.
const WORK_QUEUE_ARGUMENTS = {
  'x-queue-type': 'quorum',
  'x-dead-letter-exchange': DEAD_LETTER_EXCHANGE,
  'x-delayed-retry-type': 'failed',
  'x-delayed-retry-min': 2000,
  'x-delayed-retry-max': 10_000,
  'x-delivery-limit': 5,
};

/** Idempotent: safe to run after every reconnect. */
export async function declareTopology(channel: ConfirmChannel): Promise<void> {
  await channel.assertExchange(COMMANDS_EXCHANGE, 'direct', { durable: true });
  await channel.assertExchange(DEAD_LETTER_EXCHANGE, 'fanout', { durable: true });
  await channel.assertQueue(DEAD_LETTER_QUEUE, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
  await channel.bindQueue(DEAD_LETTER_QUEUE, DEAD_LETTER_EXCHANGE, '');
  for (const [type, queue] of Object.entries(WORK_QUEUES)) {
    await channel.assertQueue(queue, { durable: true, arguments: WORK_QUEUE_ARGUMENTS });
    await channel.bindQueue(queue, COMMANDS_EXCHANGE, type);
  }
}
