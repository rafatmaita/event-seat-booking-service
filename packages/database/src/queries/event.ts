import { SECTIONS } from '@booking/contracts';
import type { EventResponse } from '@booking/contracts';
import type { Database } from '../client.js';

interface EventRow {
  id: string;
  name: string;
  starts_at: string;
  timezone: string;
}

export async function getEvent(db: Database, eventId: string): Promise<EventResponse | null> {
  const [row] = await db.$queryRaw<EventRow[]>`
    SELECT id, name, timezone,
           to_char(starts_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS starts_at
      FROM events WHERE id = ${eventId}`;
  if (!row) return null;
  return { id: row.id, name: row.name, startsAt: row.starts_at, timezone: row.timezone, sections: [...SECTIONS] };
}
