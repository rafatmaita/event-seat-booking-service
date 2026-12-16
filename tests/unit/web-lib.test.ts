import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES, isValidIdempotencyKey } from '../../packages/contracts/src/index.js';
import { ar } from '../../apps/web/src/i18n/ar.js';
import { en } from '../../apps/web/src/i18n/en.js';
import { errorMessageKey } from '../../apps/web/src/i18n/error-key.js';
import { createServerClock } from '../../apps/web/src/lib/server-clock.js';
import { createUserAction } from '../../apps/web/src/lib/user-action.js';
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

describe('the server clock', () => {
  const serverNow = Date.parse('2027-06-20T17:00:00.600Z');
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('the server clock corrects a wrong device clock', () => {
    vi.setSystemTime(serverNow - 5 * 60_000); // a device 5 minutes slow
    const clock = createServerClock();
    clock.observe(new Date(serverNow).toUTCString(), Date.now()); // the Date header has whole seconds
    expect(Math.abs(clock.nowMs() - serverNow)).toBeLessThan(1000);
    vi.advanceTimersByTime(30_000);
    expect(Math.abs(clock.nowMs() - (serverNow + 30_000))).toBeLessThan(1000);
  });

  it('stays within a second of the server over many answers at every point of the second', () => {
    vi.setSystemTime(serverNow - 5 * 60_000);
    const clock = createServerClock();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(1000 + 130); // the offset between the two clocks never changes
      clock.observe(new Date(serverNow + (i + 1) * 1130).toUTCString(), Date.now());
      expect(Math.abs(clock.nowMs() - (serverNow + (i + 1) * 1130))).toBeLessThan(1000);
    }
  });

  it('follows a device clock that is corrected forward, without keeping the old offset', () => {
    vi.setSystemTime(serverNow - 5 * 60_000); // a device 5 minutes slow
    const clock = createServerClock();
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(500);
      clock.observe(new Date(serverNow + (i + 1) * 500).toUTCString(), Date.now());
    }
    vi.setSystemTime(serverNow + 5000); // the device clock is set right
    clock.observe(new Date(serverNow + 5000).toUTCString(), Date.now());
    expect(Math.abs(clock.nowMs() - (serverNow + 5000))).toBeLessThan(1000);
  });

  it('ignores a missing or unreadable header, and falls back to the device clock', () => {
    vi.setSystemTime(serverNow);
    const clock = createServerClock();
    clock.observe(null, Date.now());
    clock.observe('not a date', Date.now());
    expect(clock.nowMs()).toBe(serverNow);
  });
});

describe('a user action', () => {
  it('gets a valid key, and a new action gets a new one', () => {
    const first = createUserAction();
    const second = createUserAction();
    expect(isValidIdempotencyKey(first.key)).toBe(true);
    expect(second.key).not.toBe(first.key);
  });
});

describe('error messages', () => {
  it.each(['en', 'ar'] as const)('every error code has a message in %s', (locale) => {
    const messages = locale === 'en' ? en : ar;
    for (const code of [...ERROR_CODES, 'NETWORK'] as const) {
      expect(messages[errorMessageKey(code)], code).toBeTruthy();
    }
  });
  it('the Arabic messages are not copies of the English ones', () => {
    for (const code of [...ERROR_CODES, 'NETWORK'] as const) {
      expect(ar[errorMessageKey(code)], code).not.toBe(en[errorMessageKey(code)]);
    }
  });
});
