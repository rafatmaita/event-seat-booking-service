// Pure functions for the load report: no network, no database, so they can be unit tested.
export interface RequestSample {
  operation: 'seats' | 'hold' | 'confirm';
  status: number | null; // null: network error
  code: string | null;
  ms: number;
}
export interface DatabaseCheck {
  seatsBooked: number;
  doubleBookings: number;
  violations: { violation: string; detail: string }[];
  confirmedWithoutBooking: number;
}
export interface LoadRun {
  users: number;
  startWindowMs: number;
  samples: RequestSample[];
  totalMs: number;
}

/** Nearest rank: the smallest value that at least p percent of the values do not exceed. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[Math.min(rank, sorted.length) - 1] as number;
}

const isFailure = (sample: RequestSample) => sample.status === null || sample.status >= 400;

function breakdown(counts: Map<string, number>): string {
  if (counts.size === 0) return 'none';
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, count]) => `${key}=${count}`)
    .join(', ');
}

function countBy(samples: RequestSample[], key: (sample: RequestSample) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const sample of samples) counts.set(key(sample), (counts.get(key(sample)) ?? 0) + 1);
  return counts;
}

export function formatReport(run: LoadRun, check: DatabaseCheck): string {
  const { samples } = run;
  const ok = (operation: RequestSample['operation'], status: number) =>
    samples.filter((s) => s.operation === operation && s.status === status).length;
  const byCode = countBy(samples.filter(isFailure), (s) => s.code ?? (s.status === null ? 'NETWORK_ERROR' : 'NO_CODE'));
  const byStatus = countBy(samples, (s) => (s.status === null ? 'network error' : String(s.status)));
  return [
    `Simulated users: ${run.users}`,
    `User start window: ${(run.startWindowMs / 1000).toFixed(1)} s`,
    `Total HTTP requests: ${samples.length}`,
    `Successful holds: ${ok('hold', 201)}`,
    `Successful confirmations: ${ok('confirm', 200)}`,
    `Seats booked: ${check.seatsBooked}`,
    `Double bookings found: ${check.doubleBookings}`,
    `Failed requests by error code: ${breakdown(byCode)}`,
    `HTTP status distribution: ${breakdown(byStatus)}`,
    `p95 response time: ${Math.round(
      percentile(
        samples.map((s) => s.ms),
        95,
      ),
    )} ms`,
    `Total run time: ${(run.totalMs / 1000).toFixed(1)} s`,
  ].join('\n');
}

const EXPECTED_STATUSES = new Set([200, 201, 409, 429]);

/** Reasons the run must exit 1. Only 200, 201, 409 and 429 are normal results; any other answer is a problem. */
export function failures(run: LoadRun, check: DatabaseCheck): string[] {
  const problems: string[] = [];
  const network = run.samples.filter((s) => s.status === null).length;
  const server = run.samples.filter((s) => s.status !== null && s.status >= 500).length;
  if (network > 0) problems.push(`${network} network errors`);
  if (server > 0) problems.push(`${server} responses with status 5xx`);
  const unexpected = countBy(
    run.samples.filter((s) => s.status !== null && s.status < 500 && !EXPECTED_STATUSES.has(s.status)),
    (s) => `${s.operation} ${s.status} ${s.code ?? 'NO_CODE'}`,
  );
  if (unexpected.size > 0) problems.push(`unexpected answers: ${breakdown(unexpected)}`);
  if (check.doubleBookings > 0) problems.push(`${check.doubleBookings} double bookings`);
  for (const v of check.violations) problems.push(`invariant ${v.violation}: ${v.detail}`);
  if (check.confirmedWithoutBooking > 0)
    problems.push(`${check.confirmedWithoutBooking} confirmed answers without a booking`);
  return problems;
}
