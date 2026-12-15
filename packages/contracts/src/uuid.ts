/** A UUID in text form. A path id that is not one is "not found" and never reaches PostgreSQL. */
export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** The lowercase form of a UUID, or null. Work keys and request fingerprints compare text, so ids are canonical before they are used. */
export function canonicalUuid(value: string): string | null {
  return isUuid(value) ? value.toLowerCase() : null;
}
