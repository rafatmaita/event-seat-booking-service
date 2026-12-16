# ADR 0007: Polling for live updates

Status: Accepted by the owner, 2026-12-15

## Context

Seat status and offers must show within 2 seconds without a reload. The page talks to two API instances through Nginx.

## Options

1. Server-sent events.
2. WebSockets.
3. Polling every second.

## Decision

Option 3, as in [SPEC §8](../../SPEC.md#8-web-page). The page polls `/seats` and `/me` every second, never overlaps requests, pauses when the tab is hidden, refreshes on return, and shows "offline" after failures. Budget: 250 ms relay, worker time, one poll interval, under 2 s.

## Consequences

- No connection state is shared between the two instances.
- Cost is two requests per second per open page. The 500-seat map is about 33.5 KB per response before compression ([docs/PERFORMANCE_STRATEGY.md](../PERFORMANCE_STRATEGY.md)).
- This does not scale to 50,000 seats unchanged. Server-sent events and change-only updates are the way forward.
- Freshness is tested in a browser: `tests/e2e/seat-map.spec.ts` ("a seat taken elsewhere changes within 2 seconds"). It was run, not measured as a distribution.
