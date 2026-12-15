export const MAX_USER_ID_CHARACTERS = 50;

// This file imports nothing, so unit tests can load it without a build.

/**
 * Node gives header bytes as a latin1 string. Read them as strict UTF-8; if they are not valid UTF-8, keep
 * the latin1 text, so "José" and "Josè" stay two people. Length counts characters (code points), as
 * PostgreSQL's char_length() does, not UTF-16 units. ignoreBOM keeps a leading byte order mark as part of the name.
 */
export function parseUserId(rawHeader: string | undefined): string | null {
  if (rawHeader === undefined) return null;
  const name = decode(rawHeader);
  if (name.trim() === '') return null;
  return [...name].length <= MAX_USER_ID_CHARACTERS ? name : null;
}

function decode(raw: string): string {
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code > 0xff) return raw; // not from an HTTP header; nothing to decode
    bytes[i] = code;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return raw;
  }
}
