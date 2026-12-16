// Finds text of a protected document (the employer's brief) inside any other text, whatever file it was read from.
// The match is on runs of words, so a different line wrap, a copy under another name or a quote in a message is found too.

export const BRIEF_MARKER = "[removed: employer's brief]";

const WORD = /[\p{L}\p{N}]+/gu;
type Token = { word: string; start: number; end: number };

function tokens(text: string): Token[] {
  return [...text.matchAll(WORD)].map((m) => ({
    word: m[0].toLowerCase(),
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
}

export type BriefScrubber = {
  /** Replaces every run of words that the brief also holds, and counts the runs. */
  scrub: (text: string) => string;
  /** How many runs of the brief this text still holds (0 after `scrub`). */
  remaining: (text: string) => number;
  /** Number of runs replaced so far. */
  removed: () => number;
};

/** `size` is the number of words in a row that must be shared before a text counts as brief text. */
export function createBriefScrubber(briefTexts: string[], size = 8): BriefScrubber {
  const known = new Set<string>();
  for (const text of briefTexts) {
    const words = tokens(text).map((t) => t.word);
    for (let i = 0; i + size <= words.length; i += 1) known.add(words.slice(i, i + size).join(' '));
  }
  let removedRuns = 0;

  // Marks every word that lies inside a shared run, then merges neighbouring marks into spans of characters.
  function spans(text: string): [number, number][] {
    const list = tokens(text);
    const marked = new Array<boolean>(list.length).fill(false);
    for (let i = 0; i + size <= list.length; i += 1) {
      if (
        !known.has(
          list
            .slice(i, i + size)
            .map((t) => t.word)
            .join(' '),
        )
      )
        continue;
      for (let j = i; j < i + size; j += 1) marked[j] = true;
    }
    const result: [number, number][] = [];
    let open: number | undefined;
    list.forEach((token, index) => {
      if (marked[index] && open === undefined) open = token.start;
      if (open !== undefined && !marked[index + 1]) {
        result.push([open, token.end]);
        open = undefined;
      }
    });
    return result;
  }

  return {
    scrub(text) {
      if (known.size === 0) return text;
      const found = spans(text);
      if (found.length === 0) return text;
      removedRuns += found.length;
      let out = '';
      let at = 0;
      for (const [start, end] of found) {
        out += text.slice(at, start) + BRIEF_MARKER;
        at = end;
      }
      return out + text.slice(at);
    },
    remaining: (text) => (known.size === 0 ? 0 : spans(text).length),
    removed: () => removedRuns,
  };
}
