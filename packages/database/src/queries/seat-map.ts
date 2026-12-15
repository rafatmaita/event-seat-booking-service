import type { Section, SeatDto } from '@booking/contracts';
import type { Database } from '../client.js';

interface SeatRow {
  seat_id: string;
  section: Section;
  row_no: number;
  seat_no: number;
  status: SeatDto['status'];
}

/**
 * One query decides every status (SPEC section 4.5): a seat whose hold is overdue but not yet processed
 * is still shown as held, never as free. Only the viewer's own live hold is `mine`.
 */
export async function getSeatMap(db: Database, eventId: string, viewerId: string): Promise<SeatDto[] | null> {
  const seats = await db.$queryRaw<SeatRow[]>`
    SELECT s.seat_id, s.section, s.row_no, s.seat_no,
           CASE
             WHEN s.state = 'free' THEN 'free'
             WHEN s.state = 'booked' THEN 'booked'
             WHEN s.state = 'held' AND h.user_id = ${viewerId} AND h.expires_at > clock_timestamp() THEN 'mine'
             ELSE 'held'
           END AS status
      FROM seats s
      LEFT JOIN holds h ON h.id = s.hold_id
     WHERE s.event_id = ${eventId}
     ORDER BY s.section, s.row_no, s.seat_no`;
  if (seats.length === 0) {
    const [event] = await db.$queryRaw<{ id: string }[]>`SELECT id FROM events WHERE id = ${eventId}`;
    if (!event) return null;
  }
  return seats.map((s) => ({
    seatId: s.seat_id,
    section: s.section,
    row: s.row_no,
    number: s.seat_no,
    status: s.status,
  }));
}
