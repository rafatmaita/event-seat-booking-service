// No imports and no DOM types: unit tests load this file directly.

/** Latin digits in Arabic too, so times and seat ids look alike (SPEC section 8). */
const INTL_LOCALE = { en: 'en-GB', ar: 'ar-u-ca-gregory-nu-latn' } as const;
const COMMA = { en: ',', ar: '،' } as const;

type Locale = keyof typeof INTL_LOCALE;

function parts(instant: Date, zone: string, locale: Locale) {
  const formatted = new Intl.DateTimeFormat(INTL_LOCALE[locale], {
    timeZone: zone,
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: Intl.DateTimeFormatPartTypes) => formatted.find((part) => part.type === type)?.value ?? '';
  return { day: `${get('weekday')} ${get('day')} ${get('month')}`, time: `${get('hour')}:${get('minute')}` };
}

/**
 * "Sun 20 June, 21:00 (Asia/Amman 20:00)" in two pieces: the start in the viewer's zone, then the event's zone and
 * clock in brackets. The page draws the bracket as one unbreakable, isolated piece. The event's day is added only
 * when it differs from the viewer's.
 */
export function eventTimeParts(
  startsAt: string,
  eventZone: string,
  viewerZone: string,
  locale: Locale,
): { start: string; zone: string } {
  const instant = new Date(startsAt);
  const viewer = parts(instant, viewerZone, locale);
  const start = `${viewer.day}${COMMA[locale]} ${viewer.time}`;
  if (viewerZone === eventZone) return { start, zone: `(${eventZone})` };
  const event = parts(instant, eventZone, locale);
  const eventClock = event.day === viewer.day ? event.time : `${event.day}${COMMA[locale]} ${event.time}`;
  return { start, zone: `(${eventZone} ${eventClock})` };
}

export function formatEventTime(startsAt: string, eventZone: string, viewerZone: string, locale: Locale): string {
  const { start, zone } = eventTimeParts(startsAt, eventZone, viewerZone, locale);
  return `${start} ${zone}`;
}
