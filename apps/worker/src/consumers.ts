import { setTimeout as sleep } from 'node:timers/promises';
import { declareTopology, describeError, startConsumers } from '@booking/messaging';
import type { BrokerOptions, Verdict } from '@booking/messaging';
import type { Logger } from 'pino';

const REOPEN_DELAY_MS = 1000;
type Consumers = Awaited<ReturnType<typeof startConsumers>>;
type Connection = Parameters<NonNullable<BrokerOptions['onConnection']>>[0];

/**
 * Keeps one set of consumers alive. They get a channel of their own, so a repair of the publisher channel cannot take
 * their messages with it. A new set replaces the old one after a reconnect (amqplib calls `onConnection` again) and
 * after the consumer channel closes on its own. Handlers of an old set may still be running: they are waited for on stop.
 */
export function superviseConsumers(
  prefetch: number,
  handle: (content: Buffer) => Promise<Verdict>,
  log: Logger,
  { reopenDelayMs = REOPEN_DELAY_MS }: { reopenDelayMs?: number } = {},
) {
  let current: Consumers | undefined;
  let generation = 0; // one per broker connection; a retry for an older one gives up
  let reopeningFor: number | undefined; // the generation that has a retry loop running; never two for one generation
  let stopping = false;
  const retired = new Set<Promise<void>>();

  const retire = (consumers: Consumers): void => {
    const draining = consumers.stop().then(
      () => void retired.delete(draining),
      (error: unknown) => {
        retired.delete(draining);
        log.warn(describeError(error), 'an old consumer did not stop cleanly');
      },
    );
    retired.add(draining);
  };

  /**
   * False when this connection or the whole worker has been replaced meanwhile and nothing was kept. The topology is
   * declared on the new channel first: consuming from a missing queue would close the channel with a 404 on every try.
   * `startConsumers` closes its channel when it fails, and a close during that call is reported by the rejection alone.
   */
  const openNow = async (connection: Connection, owner: number): Promise<boolean> => {
    const channel = await connection.createConfirmChannel();
    if (stopping || owner !== generation) {
      await channel.close().catch(() => {});
      return false;
    }
    // Without a listener a channel error (a failed declare closes it with one) would throw and end the process.
    const onError = (error: Error): void => log.warn(describeError(error), 'consumer channel error while starting');
    channel.on('error', onError);
    let started: Consumers;
    try {
      await declareTopology(channel);
      started = await startConsumers(channel, prefetch, handle, {
        log,
        onChannelClosed: () => void reopen(connection, owner),
      });
    } catch (error) {
      await channel.close().catch(() => {});
      throw error;
    }
    channel.off('error', onError); // `startConsumers` has a listener of its own from here on
    // The await above took time: stop() or a reconnect may have happened, and then this set must not survive.
    if (stopping || owner !== generation) {
      retire(started);
      return false;
    }
    const previous = current;
    current = started;
    if (previous) retire(previous);
    return true;
  };

  const opening = new Set<Promise<boolean>>(); // stop() waits for an open that is under way, so none outlives it
  const open = (connection: Connection, owner: number): Promise<boolean> => {
    const running = openNow(connection, owner);
    opening.add(running);
    running.then(
      () => opening.delete(running),
      () => opening.delete(running),
    );
    return running;
  };

  const reopen = async (connection: Connection, owner: number): Promise<void> => {
    if (reopeningFor === owner) return;
    reopeningFor = owner;
    try {
      while (!stopping && owner === generation) {
        await sleep(reopenDelayMs);
        if (stopping || owner !== generation) return;
        try {
          if (await open(connection, owner)) log.info({}, 'consumers started again on a new channel');
          return;
        } catch (error) {
          log.warn(describeError(error), 'could not start consumers again, will retry');
        }
      }
    } finally {
      if (reopeningFor === owner) reopeningFor = undefined;
    }
  };

  return {
    /** For `connectBroker`: runs on the first connection and after every reconnect. */
    onConnection: async (connection: Connection): Promise<void> => void (await open(connection, ++generation)),
    /** No new messages; resolves when the handlers in hand, also those of older connections, have finished. */
    async stop(): Promise<void> {
      stopping = true;
      await Promise.allSettled(opening);
      if (current) retire(current);
      current = undefined;
      await Promise.all(retired);
    },
  };
}
