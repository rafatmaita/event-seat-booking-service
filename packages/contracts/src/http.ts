import type { ErrorCode } from './errors.js';
import type { Section } from './seat-id.js';
import { MAX_SEATS_PER_HOLD, SECTIONS, compareSeatIds, parseSeatId } from './seat-id.js';

// Times in these types are UTC, ISO 8601, ending in Z (SPEC section 6).

export interface HoldResponse {
  holdId: string;
  seatIds: string[];
  status: 'active';
  expiresAt: string;
}
export interface ConfirmResponse {
  bookingId: string;
  seatIds: string[];
}
export interface ActiveHoldDto {
  holdId: string;
  seatIds: string[];
  expiresAt: string;
  fromWaitlist: boolean;
}
export interface BookingDto {
  bookingId: string;
  seatIds: string[];
  confirmedAt: string;
}
export interface WaitlistEntryDto {
  entryId: string;
  section: Section;
  count: number;
  status: 'waiting' | 'offered';
  position: number | null;
}
export interface MeResponse {
  activeHold: ActiveHoldDto | null;
  bookings: BookingDto[];
  waitlist: WaitlistEntryDto[];
}
export interface EventResponse {
  id: string;
  name: string;
  startsAt: string;
  timezone: string;
  sections: Section[];
}
export interface SeatDto {
  seatId: string;
  section: Section;
  row: number;
  number: number;
  status: 'free' | 'held' | 'booked' | 'mine';
}
export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: 'up' | 'down';
  redis: 'up' | 'down';
}
export interface ErrorResponse {
  error: { code: ErrorCode; message: string; unavailable?: string[] };
  /** Only for SEAT_UNAVAILABLE: the same list again, at top level. */
  unavailable?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The seat ids of a valid hold request, sorted, or null. Unknown fields are ignored. */
export function parseHoldBody(body: unknown): string[] | null {
  if (!isRecord(body)) return null;
  const seatIds = body['seatIds'];
  if (!Array.isArray(seatIds) || seatIds.length < 1 || seatIds.length > MAX_SEATS_PER_HOLD) return null;
  const valid = seatIds.filter((id): id is string => typeof id === 'string' && parseSeatId(id) !== null);
  if (valid.length !== seatIds.length || new Set(valid).size !== valid.length) return null;
  return valid.sort(compareSeatIds);
}

export function parseWaitlistBody(body: unknown): { section: Section; count: number } | null {
  if (!isRecord(body)) return null;
  const { section, count } = body;
  const knownSection = SECTIONS.find((candidate) => candidate === section);
  if (!knownSection) return null;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > MAX_SEATS_PER_HOLD) return null;
  return { section: knownSection, count };
}
