// Replaces private data in text with `[removed: <kind>]` and counts each kind.
// Nothing private is written here: values that belong to one person or machine come in as rules at run time.

export type Rule = { kind: string; pattern: RegExp };
export type RedactorConfig = {
  /** Strings that must survive every rule, such as the repository's own link. */
  allow?: string[];
  /** Rules that must run before the built-in ones, such as a path with spaces that a general path rule would cut short. */
  first?: Rule[];
  /** Rules for values that belong to one person or machine. They run after the built-in rules. */
  rules?: Rule[];
};
export type Redactor = {
  redact: (text: string) => string;
  counts: () => Record<string, number>;
};

export function literalRule(kind: string, literal: string): Rule {
  return { kind, pattern: new RegExp(escapeForRegExp(literal), 'gi') };
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Secrets first, so a token inside a URL or an assignment is not half-matched by a later rule.
export const BUILT_IN_RULES: Rule[] = [
  { kind: 'private key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: 'password in a URL', pattern: /(?<=\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:)[^\s/@\uE000-\uF8FF]+(?=@)/gi },
  {
    kind: 'token or key',
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
  },
  { kind: 'token or key', pattern: /(?<=\bBearer )[A-Za-z0-9._~+/=-]{16,}/g },
  {
    kind: 'secret assignment',
    pattern: /(?<=\b[A-Z][A-Z0-9_]*(?:SECRET|TOKEN|API_KEY|PASSWORD|PASSWD)[A-Z0-9_]*=)[^\s'"\uE000-\uF8FF]{4,}/g,
  },
  { kind: 'password value', pattern: /(?<=\bpassword['"]?\s*[:=]\s*['"])[^'"\s\uE000-\uF8FF]{3,}/gi },
  // The last label must be letters, so a package version such as `pkg@1.2.3` or `@scope/pkg@1.2.3-rc.1` is not taken for an address.
  {
    kind: 'email address',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![A-Za-z0-9-])/g,
  },
  { kind: 'local path', pattern: /\/(?:private\/)?tmp\/claude-\d+(?:\/[^\s"'`\\)\]<>,;|]*)?/g },
  { kind: 'local path', pattern: /\bclaude-\d{3,}\b/g },
  // The per-user temporary folder of macOS: its two folder names are stable for one user on one machine.
  {
    kind: 'local path',
    pattern: /(?:\/private)?\/var\/folders\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+(?:\/[^\s"'`\\)\]<>,;|]*)?/g,
  },
  // The same folder written with the shell's short forms for the home folder.
  {
    kind: 'local path',
    pattern: /(?:~|\$HOME|\$\{HOME\})\/Library\/Application Support(?:\/[^\s"'`\\)\]<>,;|]*)?/g,
  },
  // A quoted home path runs to the closing quote, so spaces inside it do not cut it short.
  { kind: 'local path', pattern: /(?<=["'`])\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/[^"'`\n]*)?(?=["'`])/g },
  // The usual folder names with a space in them (macOS keeps application data under them) are followed as one segment.
  {
    kind: 'local path',
    pattern:
      /\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/(?:Application Support|Mobile Documents|Group Containers|Saved Application State|[^\s"'`\\)\]<>,;|/]+))*\/?/g,
  },
  { kind: 'local path', pattern: /-(?:Users|home)-[A-Za-z0-9._]+(?:-[A-Za-z0-9._]+)*/g },
];

// A marker is held as private-use characters while the rules run, so no later rule can match its words or its digits.
const MARKER_START = '\uE002';
const MARKER_END = '\uE003';
const DIGIT_BASE = 0xe100;
const encodeIndex = (index: number) =>
  [...String(index)].map((digit) => String.fromCharCode(DIGIT_BASE + Number(digit))).join('');
const decodeIndex = (encoded: string) => Number([...encoded].map((char) => char.charCodeAt(0) - DIGIT_BASE).join(''));
const MARKER_IN_TEXT = /\[removed: [^\]]*\]/g;
const HELD_MARKER = new RegExp(`${MARKER_START}([\uE100-\uE109]+)${MARKER_END}`, 'g');

export function createRedactor(config: RedactorConfig = {}): Redactor {
  const allow = config.allow ?? [];
  const rules = [...(config.first ?? []), ...BUILT_IN_RULES, ...(config.rules ?? [])];
  const found: Record<string, number> = {};
  // An allowed string is swapped for a placeholder that no rule can match, then put back.
  const placeholder = (index: number) => `\uE000${index}\uE001`;

  function redact(text: string): string {
    const kinds: string[] = [];
    const hold = (kind: string) => {
      kinds.push(kind);
      return `${MARKER_START}${encodeIndex(kinds.length - 1)}${MARKER_END}`;
    };
    // A marker already in the text (from an earlier run) stays as it is and is not counted again.
    let result = text.replace(MARKER_IN_TEXT, (marker) => hold(marker.slice('[removed: '.length, -1)));
    allow.forEach((value, index) => {
      result = result.split(value).join(placeholder(index));
    });
    for (const { kind, pattern } of rules) {
      result = result.replace(pattern, () => {
        found[kind] = (found[kind] ?? 0) + 1;
        return hold(kind);
      });
    }
    allow.forEach((value, index) => {
      result = result.split(placeholder(index)).join(value);
    });
    return result.replace(HELD_MARKER, (_all, encoded: string) => `[removed: ${kinds[decodeIndex(encoded)]}]`);
  }

  return { redact, counts: () => ({ ...found }) };
}

type TermsFile = {
  allow?: string[];
  rules?: { kind: string; pattern: string; flags?: string }[];
};

/** The terms file is JSON kept outside the repository; `scripts/export-terms.example.json` shows its shape. */
export function parseTerms(json: string): RedactorConfig {
  const data = JSON.parse(json) as TermsFile;
  return {
    allow: data.allow ?? [],
    rules: (data.rules ?? []).map(({ kind, pattern, flags }) => ({
      kind,
      pattern: new RegExp(pattern, (flags ?? 'i').includes('g') ? flags : `${flags ?? 'i'}g`),
    })),
  };
}
