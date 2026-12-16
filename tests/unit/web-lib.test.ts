import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUserId } from '../../packages/contracts/src/user-id.js';
import { formatEventTime } from '../../apps/web/src/lib/event-time.js';
import { createPoller } from '../../apps/web/src/lib/polling.js';
import { encodeUserId } from '../../apps/web/src/lib/user-name.js';

describe('formatEventTime', () => {
  const startsAt = '2027-06-20T17:00:00Z';

  it('shows the viewer time with the event time in brackets', () => {
    expect(formatEventTime(startsAt, 'Asia/Amman', 'Asia/Dubai', 'en')).toBe('Sun 20 June, 21:00 (Asia/Amman 20:00)');
  });

  it('names the event day when it differs from the viewer day', () => {
    expect(formatEventTime(startsAt, 'Asia/Amman', 'Pacific/Auckland', 'en')).toBe(
      'Mon 21 June, 05:00 (Asia/Amman Sun 20 June, 20:00)',
    );
  });

  it('shows only the zone when viewer and event are in the same zone', () => {
    expect(formatEventTime(startsAt, 'Asia/Amman', 'Asia/Amman', 'en')).toBe('Sun 20 June, 20:00 (Asia/Amman)');
  });

  it('keeps Latin digits in Arabic', () => {
    const text = formatEventTime(startsAt, 'Asia/Amman', 'Asia/Dubai', 'ar');
    expect(text).toContain('21:00');
    expect(text).toContain('20:00');
    expect(text).not.toMatch(/[٠-٩]/);
  });
});

describe('encodeUserId', () => {
  it.each(['سلمى', 'José', '😀', 'plain'])('parseUserId(encodeUserId(%s)) is the same name', (name) => {
    expect(parseUserId(encodeUserId(name))).toBe(name);
  });
  it('only produces characters a header can carry', () => {
    expect([...encodeUserId('سلمى')].every((character) => character.charCodeAt(0) <= 0xff)).toBe(true);
  });
});

describe('the poller', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('the poller never overlaps', async () => {
    let running = 0;
    let maxRunning = 0;
    let started = 0;
    const poller = createPoller(async () => {
      started++;
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      running--;
    }, 1000);
    poller.start();
    await vi.advanceTimersByTimeAsync(20_000);
    poller.stop();
    expect(started).toBeGreaterThan(3);
    expect(maxRunning).toBe(1);
  });

  it('polls once per interval when the task is fast', async () => {
    const task = vi.fn(async () => {});
    const poller = createPoller(task, 1000);
    poller.start();
    await vi.advanceTimersByTimeAsync(3500);
    poller.stop();
    expect(task).toHaveBeenCalledTimes(4);
  });

  it('stop aborts the signal and nothing runs afterwards', async () => {
    let signal: AbortSignal | undefined;
    const task = vi.fn(async (s: AbortSignal) => {
      signal = s;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    });
    const poller = createPoller(task, 1000);
    poller.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(signal?.aborted).toBe(false);
    poller.stop();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('refresh runs the task now, or right after the running one', async () => {
    const task = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    const poller = createPoller(task, 10_000);
    poller.start();
    await vi.advanceTimersByTimeAsync(100);
    poller.refresh();
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(task).toHaveBeenCalledTimes(2);
    poller.stop();
  });
});
