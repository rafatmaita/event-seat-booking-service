/** Redis could not answer in time. Holds are refused with 503; there is no local fallback (SPEC 7.2). */
export class RateLimiterUnavailable extends Error {
  override readonly name = 'RateLimiterUnavailable';
  /** What may be logged about the Redis failure (see describeRedisFailure); the request line carries it. */
  constructor(
    readonly detail: string,
    options: { cause: unknown },
  ) {
    super('rate limiter unavailable', options);
  }
}
