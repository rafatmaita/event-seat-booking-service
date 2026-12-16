import { describe, expect, it } from 'vitest';
import {
  failures,
  formatReport,
  hasString,
  isSeatList,
  percentile,
  type DatabaseCheck,
  type LoadRun,
  type RequestSample,
} from '../load/report.ts';

const sample = (operation: RequestSample['operation'], status: number | null, code: string | null, ms: number) => ({
  operation,
  status,
  code,
  ms,
});
const clean: DatabaseCheck = { seatsBooked: 4, doubleBookings: 0, violations: [], confirmedWithoutBooking: 0 };
const run: LoadRun = {
  users: 3,
  startWindowMs: 9_800,
  totalMs: 12_340,
  samples: [
    sample('seats', 200, null, 10),
    sample('hold', 201, null, 20),
    sample('confirm', 200, null, 30),
    sample('hold', 409, 'SEAT_UNAVAILABLE', 40),
    sample('hold', 409, 'SEAT_UNAVAILABLE', 50),
    sample('hold', 429, 'RATE_LIMITED', 60),
  ],
};

describe('percentile (nearest rank)', () => {
  it('gives 95 for 1..100 at 95', () => {
    expect(
      percentile(
        Array.from({ length: 100 }, (_, i) => i + 1),
        95,
      ),
    ).toBe(95);
  });
  it('gives the only value for one value', () => {
    expect(percentile([42], 95)).toBe(42);
  });
  it('does not depend on the order of the values', () => {
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
  });
});

describe('formatReport', () => {
  it('prints the labels in the required order, one per line', () => {
    const labels = formatReport(run, clean)
      .split('\n')
      .map((line) => line.slice(0, line.indexOf(':') + 1));
    expect(labels).toEqual([
      'Simulated users:',
      'User start window:',
      'Total HTTP requests:',
      'Successful holds:',
      'Successful confirmations:',
      'Seats booked:',
      'Double bookings found:',
      'Failed requests by error code:',
      'HTTP status distribution:',
      'p95 response time:',
      'Total run time:',
    ]);
  });
  it('prints measured values', () => {
    const lines = formatReport(run, clean).split('\n');
    expect(lines).toContain('Simulated users: 3');
    expect(lines).toContain('User start window: 9.8 s');
    expect(lines).toContain('Total HTTP requests: 6');
    expect(lines).toContain('Successful holds: 1');
    expect(lines).toContain('Successful confirmations: 1');
    expect(lines).toContain('Seats booked: 4');
    expect(lines).toContain('Double bookings found: 0');
    expect(lines).toContain('Failed requests by error code: RATE_LIMITED=1, SEAT_UNAVAILABLE=2');
    expect(lines).toContain('HTTP status distribution: 200=2, 201=1, 409=2, 429=1');
    expect(lines).toContain('p95 response time: 60 ms');
    expect(lines).toContain('Total run time: 12.3 s');
  });
  it('counts a network error as a failure of its own kind', () => {
    const broken = { ...run, samples: [sample('hold', null, null, 5)] };
    const lines = formatReport(broken, clean).split('\n');
    expect(lines).toContain('Failed requests by error code: NETWORK_ERROR=1');
    expect(lines).toContain('HTTP status distribution: network error=1');
  });
  it('says none when nothing failed', () => {
    const fine = { ...run, samples: [sample('seats', 200, null, 1)] };
    expect(formatReport(fine, clean)).toContain('Failed requests by error code: none');
  });
});

describe('failures (what makes the load run exit 1)', () => {
  it('accepts 409 and 429 as normal results', () => {
    expect(failures(run, clean)).toEqual([]);
  });
  it('fails on a network error', () => {
    expect(failures({ ...run, samples: [sample('hold', null, null, 1)] }, clean)).toEqual(['1 network errors']);
  });
  it('fails on a 5xx answer', () => {
    expect(failures({ ...run, samples: [sample('confirm', 503, 'SERVICE_UNAVAILABLE', 1)] }, clean)).toHaveLength(1);
  });
  it('fails on answers that are not 200, 201, 409 or 429, such as 404 and 400', () => {
    const samples = [
      sample('seats', 404, 'EVENT_NOT_FOUND', 1),
      sample('seats', 404, 'EVENT_NOT_FOUND', 1),
      sample('hold', 400, 'VALIDATION_ERROR', 1),
    ];
    expect(failures({ ...run, samples }, clean)).toEqual([
      'unexpected answers: hold 400 VALIDATION_ERROR=1, seats 404 EVENT_NOT_FOUND=2',
    ]);
  });
  it('fails on a hold or confirm answered 410 or 413', () => {
    expect(failures({ ...run, samples: [sample('confirm', 410, 'HOLD_EXPIRED', 1)] }, clean)).toHaveLength(1);
    expect(failures({ ...run, samples: [sample('hold', 413, null, 1)] }, clean)).toHaveLength(1);
  });
  it('accepts a sold-out event where every seat map answered 200 and nothing else was sent', () => {
    expect(failures({ ...run, samples: [sample('seats', 200, null, 1)] }, clean)).toEqual([]);
  });
  it('fails on a 201 hold, a 200 confirm or a 200 seat map that lacks the body it must have', () => {
    for (const operation of ['hold', 'confirm', 'seats'] as const) {
      const status = operation === 'hold' ? 201 : 200;
      const problems = failures(
        { ...run, samples: [{ ...sample(operation, status, null, 1), malformed: true }] },
        clean,
      );
      expect(problems).toEqual([`answers without the body they must have: ${operation} ${status}=1`]);
    }
  });
  it('fails on a double booking, a violation and a confirmed answer without booking', () => {
    const bad: DatabaseCheck = {
      seatsBooked: 1,
      doubleBookings: 1,
      violations: [{ violation: 'R2_user_has_two_active_holds', detail: 'u' }],
      confirmedWithoutBooking: 2,
    };
    expect(failures(run, bad)).toHaveLength(3);
  });

  it('fails on a status that is normal for another operation: a 429 on the seat map or a confirm, a 201 on a confirm', () => {
    const only = (...samples: RequestSample[]) => failures({ ...run, samples: [...run.samples, ...samples] }, clean);
    expect(only(sample('seats', 429, 'RATE_LIMITED', 1))).toHaveLength(1);
    expect(only(sample('confirm', 429, 'RATE_LIMITED', 1))).toHaveLength(1);
    expect(only(sample('confirm', 201, null, 1))).toHaveLength(1);
    expect(only(sample('hold', 200, null, 1))).toHaveLength(1);
    expect(only(sample('hold', 409, 'SEAT_UNAVAILABLE', 1), sample('confirm', 409, 'HOLD_EXPIRED', 1))).toEqual([]);
  });

  describe('on an event made for the run, which must end with bookings', () => {
    const asNew = { newEvent: true };
    const nothingBooked: DatabaseCheck = { ...clean, seatsBooked: 0 };
    const allRefused = (status: number, code: string) => ({
      ...run,
      samples: [
        ...Array.from({ length: 1000 }, () => sample('seats', 200, null, 1)),
        ...Array.from({ length: 1000 }, () => sample('hold', status, code, 1)),
      ],
    });

    it('fails when every hold was answered 429, as a broken limiter would do', () => {
      expect(failures(allRefused(429, 'RATE_LIMITED'), nothingBooked, asNew)).not.toEqual([]);
    });
    it('fails when every hold was answered 409', () => {
      expect(failures(allRefused(409, 'SEAT_UNAVAILABLE'), nothingBooked, asNew)).not.toEqual([]);
    });
    it('fails when holds succeeded but nothing was confirmed or booked', () => {
      const holdsOnly = { ...run, samples: [sample('seats', 200, null, 1), sample('hold', 201, null, 1)] };
      const problems = failures(holdsOnly, nothingBooked, asNew);
      expect(problems).toContain('no hold was confirmed');
      expect(problems).toContain('no seat was booked');
    });
    it('passes for the normal run, and is not applied to an event that was given', () => {
      expect(failures(run, clean, asNew)).toEqual([]);
      expect(failures(allRefused(409, 'SEAT_UNAVAILABLE'), nothingBooked)).toEqual([]);
    });
  });
});

describe('the checks of an answer body', () => {
  it('accepts a list of seats and refuses anything else', () => {
    expect(isSeatList([{ seatId: 'A-1-1', status: 'free' }])).toBe(true);
    expect(isSeatList([])).toBe(true);
    for (const body of [undefined, null, {}, 'x', [{ seatId: 'A-1-1' }], [{ seatId: 'A-1-1', status: 'free' }, 3]]) {
      expect(isSeatList(body)).toBe(false);
    }
  });
  it('wants a string field', () => {
    expect(hasString({ holdId: 'h' }, 'holdId')).toBe(true);
    for (const body of [undefined, null, {}, { holdId: 3 }, []]) expect(hasString(body, 'holdId')).toBe(false);
  });
});
