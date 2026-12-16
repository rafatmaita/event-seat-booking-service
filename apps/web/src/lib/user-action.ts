// No imports and no DOM types: unit tests load this file directly.

/**
 * One per click on Hold or Confirm. Its key goes with the request and with a retry after a network failure,
 * and with nothing else: the next click makes a new action (SPEC section 7.1).
 * `crypto.randomUUID` needs a secure page, `getRandomValues` does not.
 */
export function createUserAction(): { key: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return { key: Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('') };
}
