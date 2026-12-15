import { setTimeout as sleep } from 'node:timers/promises';
import type { OutboxPort, WorkEnvelope } from '@booking/contracts';

export interface Publisher {
  /** 'returned': nobody could route it. Rejects when the broker is lost or does not confirm in time. */
  publish(envelope: WorkEnvelope): Promise<'confirmed' | 'returned'>;
}

const BATCH = 50;

/** The broker accepted a message but no queue is bound for it, so it was dropped. Left due, it is tried again. */
export class PublishReturnedError extends Error {
  constructor(
    readonly messageId: string,
    readonly type: string,
  ) {
    super('the broker returned the message: no queue is bound for it');
    this.name = 'PublishReturnedError';
  }
}

/**
 * Claims due work, publishes it and marks what the broker confirmed. A returned or failed message is reported through `onPublishFailure` and left alone:
 * its lease runs out and it is claimed again. Returns how many were marked published.
 */
export async function relayOnce(
  outbox: OutboxPort,
  publisher: Publisher,
  onPublishFailure: (error: unknown) => void = () => {},
): Promise<number> {
  const claimed = await outbox.claimDue(BATCH);
  const outcomes = await Promise.allSettled(claimed.map((work) => publisher.publish(work.envelope)));
  let marked = 0;
  for (const [index, work] of claimed.entries()) {
    const outcome = outcomes[index];
    if (outcome?.status === 'rejected') onPublishFailure(outcome.reason);
    if (outcome?.status === 'fulfilled' && outcome.value === 'returned')
      onPublishFailure(new PublishReturnedError(work.envelope.messageId, work.envelope.type));
    if (outcome?.status === 'fulfilled' && outcome.value === 'confirmed' && (await outbox.markPublished(work)))
      marked++;
  }
  return marked;
}

export interface RelayOptions {
  outbox: OutboxPort;
  publisher: Publisher;
  /** False while the broker connection is down: nothing is claimed, so an outage does not use up leases. */
  brokerReady: () => boolean;
  /** Called on every round, ready or not, so the worker stays alive while it waits for the broker. A throw goes to `onError`. */
  beat: () => void;
  onError: (error: unknown) => void;
  intervalMs?: number;
}

export interface Loop {
  /** Stops the loop and waits for the round in progress. */
  stop(): Promise<void>;
}

/** Only the relay publishes (SPEC section 5). Every 250 ms. */
export function startRelay(options: RelayOptions): Loop {
  const { outbox, publisher, brokerReady, beat, onError, intervalMs = 250 } = options;
  const stopping = new AbortController();
  const running = (async () => {
    while (!stopping.signal.aborted) {
      try {
        beat();
      } catch (error) {
        onError(error); // a file that cannot be written turns the worker unhealthy, but must not stop publishing
      }
      if (brokerReady()) {
        try {
          await relayOnce(outbox, publisher, onError);
        } catch (error) {
          onError(error);
        }
      }
      await sleep(intervalMs, undefined, { signal: stopping.signal }).catch(() => {});
    }
  })();
  return {
    async stop() {
      stopping.abort();
      await running;
    },
  };
}
