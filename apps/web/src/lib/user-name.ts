// No imports and no DOM types: unit tests load this file directly.

export const USER_NAME_KEY = 'booking.userName';

/**
 * The value for the X-User-Id header. Browsers send a header value as bytes 0-255, so a name such as "سلمى" goes
 * as its UTF-8 bytes, one per character; the API decodes them as UTF-8 (SPEC section 6).
 */
export function encodeUserId(name: string): string {
  return Array.from(new TextEncoder().encode(name), (byte) => String.fromCharCode(byte)).join('');
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadUserName(store: KeyValueStore): string | null {
  try {
    const name = store.getItem(USER_NAME_KEY);
    return name !== null && name.trim() !== '' ? name : null;
  } catch {
    return null; // storage can be blocked; the person simply enters the name again
  }
}

export function saveUserName(store: KeyValueStore, name: string): void {
  try {
    store.setItem(USER_NAME_KEY, name);
  } catch {
    // The name stays valid for this visit.
  }
}
