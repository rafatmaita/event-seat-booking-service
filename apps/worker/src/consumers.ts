import { setTimeout as sleep } from 'node:timers/promises';
import { describeError, startConsumers } from '@booking/messaging';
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
export function superviseConsumers(prefetch: number, handle: (content: Buffer) => Promise<Verdict>, log: Logger) {
  let current: Consumers | undefined;
  let generation = 0; // one per broker connection; a retry for an older one gives up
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

  /** False when this connection or the whole worker has been replaced meanwhile and nothing was started. */
  const open = async (connection: Connection, owner: number): Promise<boolean> => {
    const channel = await connection.createConfirmChannel();
    if (stopping || owner !== generation) {
      await channel.close().catch(() => {});
      return false;
    }
    const previous = current;
    current = await startConsumers(channel, prefetch, handle, {
      log,
      onChannelClosed: () => void reopen(connection, owner),
    });
    if (previous) retire(previous);
    return true;
  };

  const reopen = async (connection: Connection, owner: number): Promise<void> => {
    while (!stopping && owner === generation) {
      await sleep(REOPEN_DELAY_MS);
      if (stopping || owner !== generation) return;
      try {
        if (await open(connection, owner)) log.info({}, 'consumers started again on a new channel');
        return;
      } catch (error) {
        log.warn(describeError(error), 'could not start consumers again, will retry');
      }
    }
  };

  return {
    /** For `connectBroker`: runs on the first connection and after every reconnect. */
    onConnection: async (connection: Connection): Promise<void> => void (await open(connection, ++generation)),
    /** No new messages; resolves when the handlers in hand, also those of older connections, have finished. */
    async stop(): Promise<void> {
      stopping = true;
      if (current) retire(current);
      current = undefined;
      await Promise.all(retired);
    },
  };
}
