import type { ReactNode } from 'react';

/** A message with one `{slot}` that is filled with an element (a list of seats, a name) instead of text. */
export function Fill({ text, slot, children }: { text: string; slot: string; children: ReactNode }) {
  const marker = `{${slot}}`;
  if (!text.includes(marker)) return text;
  const [before = '', after = ''] = text.split(marker);
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}
