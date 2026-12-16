// Turns the AI tool's session records of this project into a readable, cleaned transcript.
// Run with Node 24 (it runs .ts files directly):
//   node scripts/export-ai-session.ts --input <records folder> --session <session id> --out <folder> \
//        [--terms <json file>] [--repo <git folder>] [--brief <protected document>]... [--own-project <name>] [--input-chars 300] [--result-chars 300]
// The records folder is read and never changed. See docs/ai-session/README.md for what is kept and what is left out.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createBriefScrubber } from './brief.ts';

const BRIEF_WORDS = 8;
import {
  BUILT_IN_RULES,
  createRedactor,
  literalRule,
  parseTerms,
  type Redactor,
  type RedactorConfig,
  type Rule,
} from './redact.ts';

type Block = {
  id?: string;
  tool_use_id?: string;
  type?: string;
  text?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
  is_error?: boolean;
};
type Record_ = {
  type?: string;
  timestamp?: string;
  cwd?: string;
  isMeta?: boolean;
  origin?: { kind?: string };
  isCompactSummary?: boolean;
  message?: { content?: string | Block[] };
};
type Meta = { description?: string; workflowPhase?: string; model?: string };
type Agent = { id: string; meta: Meta; records: Record_[] };
type Cuts = { input: number; result: number };

const INTRODUCTION = [
  'This is a readable transcript of the AI coding sessions that built this repository, made from the records the AI tool',
  'keeps on disk. It is not a copy of those records: it shows what was said and done, cleaned of private data and cut to a size',
  'a person can read. The mistakes, failed runs and corrections are in it as they happened; the list of the real mistakes',
  'is in [../AI_MISTAKES.md](../AI_MISTAKES.md).',
  '',
  '**How it was made.** The command line help of the tool (`claude --help`, searched for export, transcript, session and history) lists',
  'no export command. The desktop app has a session export that writes a zip of the raw records to the Downloads folder; it was not',
  'used, because that would copy unredacted private data outside the repository. This script is the export of record. The records are',
  "JSON-lines files in the tool's project folder: one for the coordinator session and one per sub-agent. The script reads them and never changes them:",
  '',
  '```',
  'node scripts/export-ai-session.ts --input <records folder> --session <session id> --out docs/ai-session \\',
  '  --terms <private terms file, not in the repository> --repo . --exclude-agent <label of an agent that worked on the export> [--exclude-agent <...> for each such agent] \\',
  '  --input-chars 300 --result-chars 300 \\',
  "  --brief <protected document, such as the employer's task file> --brief <another copy or version of it>",
  '```',
  '',
  'The terms file lists the private values that belong to one person or machine (names, money figures, other software on the machine).',
  'It is not committed, because it is itself private. [scripts/export-terms.example.json](../../scripts/export-terms.example.json)',
  'shows its shape. The built-in rules (emails, tokens, keys, passwords in URLs, home-folder paths, user and host name of the machine that runs',
  'the export) are in [scripts/redact.ts](../../scripts/redact.ts) and are tested in `tests/unit/redact.test.ts`.',
  '',
  '**Words that are removed because they equal a private value.** The user name of the machine is also an ordinary word,',
  'so that word is removed wherever it stands, also in a product name. The marker is the same, `[removed: user name]`.',
  '',
  '**What is in the transcript.** Every message of the owner (the coordinator file), every message of the assistant, every tool call',
  'in short form and its result, each cut at 300 characters (the options `--input-chars 300 --result-chars 300` above; messages are cut at 4000 and 8000, see "Size of the export"), for the coordinator and for every sub-agent.',
  '',
  '**What is not in it.**',
  '',
  '- Hidden reasoning of the model, system messages and system reminders, hook records, loaded skills, the lists of connectors and tools,',
  "  and the tool's memory files. They hold the tool's own instructions and private data of the owner, and are not part of the work.",
  '- The answers of the advisor tool: the record stores them encrypted, so they cannot be read by anyone, including the owner.',
  '- The full text of long tool results, long commands and the long task texts given to sub-agents (cut, and marked where cut).',
  "- The records of the tool's workflow scripts, journals, model-call logs and saved large outputs: they repeat what is in the transcript or are not conversation.",
  '- Another session found in the same tool folder belongs to an unrelated project of the owner. It is not exported. Only its title and its first three',
  '  messages, cut at 300 characters, were looked at, by the agent that made this export, to see that it is unrelated.',
  '- ALL agents that worked on the export are left out (listed under "Left out of the export"): the one that built it, the reviewers that checked it and the agents that fixed it. Their records hold the private search terms used to check the export, and the record of the agent making the export is unfinished while it runs.',
  '- Compaction summaries (the text the tool writes when it shortens a long conversation) are left out, because they repeat the transcript.',
  "- The talk with the owner and the earlier discussion that led to the employer's brief are not in these records; the first record is the first message about this project.",
  '- Anything that happened outside these records, such as talk with the owner in another place, or thinking time that wrote no record.',
  '- The export is a snapshot: records written after it ran, such as the commit of the export and any publication, are not in it. It ends before task K05 (the last fresh-clone run, the final review of the whole project and the hand-over to the owner), so none of those is in it.',
  '',
];

const USER_TEXT_CAP = 4000;
const ASSISTANT_TEXT_CAP = 8000;

// Every raw record text goes to `seen`, so identifiers that sit inside the records can be collected before cleaning.
function readJsonl(file: string, seen?: (raw: string) => void): Record_[] {
  const raw = readFileSync(file, 'utf8');
  seen?.(raw);
  return raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record_);
}

function cut(text: string, max: number, stats: { cut: number }): string {
  if (text.length <= max) return text;
  stats.cut += 1;
  return `${text.slice(0, max)} [cut: ${text.length - max} more characters]`;
}

function stripReminders(text: string, stats: { reminders: number }): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, () => {
    stats.reminders += 1;
    return '';
  });
}

function blockText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part: Block) => part.text ?? '').join('\n');
  return '';
}

function describeCall(block: Block): string {
  const input = (block.input ?? {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
  switch (block.name) {
    case 'Bash':
      return text(input.command);
    case 'Read':
    case 'Write':
      return text(input.file_path);
    case 'Edit':
      return `${text(input.file_path)}\nold: ${text(input.old_string)}\nnew: ${text(input.new_string)}`;
    default:
      return JSON.stringify(input);
  }
}

type Stats = {
  records: number;
  entries: number;
  omittedByType: Record<string, number>;
  thinking: number;
  advisor: number;
  reminders: number;
  cut: number;
  emptyAfterCleaning: number;
  briefResults: number;
};
/** What the renderer needs besides the records: the cleaning function and the test for a call that reads a protected document. */
export type Render = { clean: (text: string) => string; readsBrief: (block: Block) => boolean };
const newStats = (): Stats => ({
  records: 0,
  entries: 0,
  omittedByType: {},
  thinking: 0,
  advisor: 0,
  reminders: 0,
  cut: 0,
  emptyAfterCleaning: 0,
  briefResults: 0,
});

// Private data is removed before a text is cut: a cut in the middle of an address or a name would leave a part that no rule matches.
function renderRecords(records: Record_[], cuts: Cuts, stats: Stats, { clean, readsBrief }: Render): string[] {
  const lines: string[] = [];
  // The result of a call that only reads a protected document is replaced whole, unless it failed. Any other result keeps
  // its text: the cleaning function (`clean`) takes out the runs of words that belong to the brief.
  const briefCalls = new Map<string, string>();
  const add = (record: Record_, label: string, body: string) => {
    stats.entries += 1;
    const time = (record.timestamp ?? '').slice(0, 19).replace('T', ' ');
    lines.push(`#### ${time} ${label}\n\n${body}\n`);
  };
  for (const record of records) {
    stats.records += 1;
    const content = record.message?.content;
    if (record.type !== 'user' && record.type !== 'assistant') {
      const type = record.type ?? 'unknown';
      stats.omittedByType[type] = (stats.omittedByType[type] ?? 0) + 1;
      continue;
    }
    if (record.type === 'user' && (record.isMeta || record.isCompactSummary)) {
      const key = record.isMeta ? 'user (tool-generated meta)' : 'user (compaction summary)';
      stats.omittedByType[key] = (stats.omittedByType[key] ?? 0) + 1;
      continue;
    }
    const blocks: Block[] = typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []);
    for (const block of blocks) {
      if (record.type === 'user' && block.type === 'text') {
        const text = stripReminders(block.text ?? '', stats).trim();
        if (text === '') stats.emptyAfterCleaning += 1;
        else
          add(
            record,
            record.origin?.kind === 'human' ? 'OWNER' : 'HARNESS MESSAGE',
            cut(clean(text), USER_TEXT_CAP, stats),
          );
      } else if (record.type === 'user' && block.type === 'tool_result') {
        const replacement = block.is_error ? undefined : briefCalls.get(block.tool_use_id ?? '');
        if (replacement) stats.briefResults += 1;
        const text = replacement ?? blockText(block.content).trim();
        add(record, block.is_error ? 'RESULT (error)' : 'RESULT', cut(clean(text), cuts.result, stats));
      } else if (block.type === 'text') {
        add(record, 'ASSISTANT', cut(clean((block.text ?? '').trim()), ASSISTANT_TEXT_CAP, stats));
      } else if (block.type === 'tool_use') {
        const input = JSON.stringify(block.input ?? {});
        if (block.id && readsBrief(block)) briefCalls.set(block.id, "[removed: employer's brief]");
        // A saved large output can hold any earlier result, the brief included, so it is not shown either.
        else if (block.id && block.name === 'Read' && input.includes('/tool-results/'))
          briefCalls.set(block.id, '[removed: saved tool output]');
        add(record, `CALL ${block.name ?? ''}`, cut(clean(describeCall(block)), cuts.input, stats));
      } else if (block.type === 'server_tool_use') {
        stats.advisor += block.name === 'advisor' ? 1 : 0;
        add(record, `CALL ${block.name ?? ''} (run by the server)`, cut(clean(describeCall(block)), cuts.input, stats));
      } else if (block.type === 'thinking') {
        stats.thinking += 1;
      } else if (block.type === 'advisor_tool_result') {
        add(record, 'RESULT advisor', '(the answer is stored encrypted in the record and is not exported)');
      }
    }
  }
  return lines;
}

const escapeText = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A call "reads" a protected document when it opens the file itself (the Read tool, or cat, head, tail, sed, nl, less, more, bat
 * with the file as an argument, and the output not sent to a file). A call that only names the file (wc, diff, a version lookup,
 * a write) does not.
 */
export function briefReader(fileNames: string[]): (block: Block) => boolean {
  const names = fileNames.map((name) => escapeText(name));
  const viewer = new RegExp(`\\b(?:cat|head|tail|sed|nl|less|more|bat)\\b([^|;&\\n]*)`, 'g');
  const file = new RegExp(`(?:${names.join('|')})`);
  // A viewer that sends its output to a file (`tail f > copy`) shows nothing in the result.
  const prints = (args: string) => file.test(args) && !/(?:^|\s)>/.test(args);
  return (block) => {
    if (names.length === 0) return false;
    const input = (block.input ?? {}) as Record<string, unknown>;
    if (block.name === 'Read') return new RegExp(`(?:${names.join('|')})$`).test(String(input.file_path ?? ''));
    if (block.name === 'Bash') return [...String(input.command ?? '').matchAll(viewer)].some((m) => prints(m[1] ?? ''));
    return false;
  };
}

/** Account and organisation identifiers that the records hold as values, found wherever they are written (also inside quoted JSON). */
export function collectIdentifiers(raw: string): Set<string> {
  const found = new Set<string>();
  const pattern =
    /(?:account|organization|organisation|user|device|anonymous)(?:Uuid|ID|Id)\\*"\s*:\s*\\*"([0-9A-Za-z_-]{16,})/g;
  for (const [, value] of raw.matchAll(pattern)) if (value) found.add(value);
  return found;
}

const CONTAINER_LISTING = /\bdocker\s+(?:container\s+(?:ls|list)|ps|volume\s+ls|compose\s+ps)\b/;
const NAME_SHAPE = /^[A-Za-z0-9][\w.-]*$/;

/**
 * Names of containers and volumes in the result of a `docker ps` style listing: a table whose header is the one of docker
 * (a NAMES column, or the VOLUME NAME column), or one name per line from `--format '{{.Names}}'`.
 */
export function containerNames(command: string, result: string): string[] {
  if (!CONTAINER_LISTING.test(command)) return [];
  const rows = result.split('\n').filter((row) => row.trim() !== '');
  const table = rows.findIndex((row) =>
    /^(?:CONTAINER ID\b.*\bNAMES|DRIVER\s+VOLUME NAME|NAME\s+IMAGE\b.*)\s*$/.test(row.trim()),
  );
  const names: string[] = [];
  if (table >= 0) {
    const first = rows[table]?.startsWith('NAME ') ?? false;
    for (const row of rows.slice(table + 1)) {
      const cells = row.trim().split(/\s+/);
      names.push((first ? cells[0] : cells.at(-1)) ?? '');
    }
  } else if (/\.Names?\b/.test(command)) {
    // Only when the listing is the one command (after a `cd`): in a longer command the rows could be anything.
    const statements = command.split(/&&|;|\n/).filter((part) => part.trim() !== '' && !/^\s*cd\b/.test(part));
    if (statements.length === 1) for (const row of rows) names.push(row.trim().split(/\s+/)[0] ?? '');
  }
  // Real names carry a hyphen, underscore or digit; this keeps ordinary words that appear in other output out.
  return names.filter(
    (name) =>
      name.length >= 4 &&
      NAME_SHAPE.test(name) &&
      /^[A-Za-z]/.test(name) &&
      !/\.(?:ts|js|mjs|json|md|log|txt|sh|ya?ml)$/.test(name) &&
      /[-_\d]/.test(name),
  );
}

function containerNamesOf(records: Record_[], into: Set<string>): void {
  const commands = new Map<string, string>();
  for (const record of records) {
    const content = record.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === 'tool_use' && block.id && block.name === 'Bash')
        commands.set(block.id, String((block.input as Record<string, unknown> | undefined)?.command ?? ''));
      else if (block.type === 'tool_result' && block.tool_use_id && !block.is_error)
        for (const name of containerNames(commands.get(block.tool_use_id) ?? '', blockText(block.content)))
          into.add(name);
    }
  }
}

function loadAgents(sessionDir: string, seen?: (raw: string) => void): { workflow: string; agents: Agent[] }[] {
  const root = join(sessionDir, 'subagents', 'workflows');
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .map((workflow) => {
      const folder = join(root, workflow);
      const agents = readdirSync(folder)
        .filter((name) => /^agent-.*\.jsonl$/.test(name))
        .map((name): Agent => {
          const metaFile = join(folder, name.replace(/\.jsonl$/, '.meta.json'));
          const meta = existsSync(metaFile) ? (JSON.parse(readFileSync(metaFile, 'utf8')) as Meta) : {};
          return { id: name.replace(/^agent-|\.jsonl$/g, ''), meta, records: readJsonl(join(folder, name), seen) };
        })
        .sort((a, b) => timeOf(a.records[0]).localeCompare(timeOf(b.records[0])));
      return { workflow, agents };
    });
}

const timeOf = (record: Record_ | undefined) => record?.timestamp ?? '';

// Active time: the gaps between neighbouring record times that are at most `limitMinutes`. Longer gaps are waiting.
export function activeMinutes(times: string[], limitMinutes: number): number {
  const sorted = times.map((time) => Date.parse(time)).sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = (sorted[i] ?? 0) - (sorted[i - 1] ?? 0);
    if (gap <= limitMinutes * 60_000) total += gap;
  }
  return Math.round(total / 60_000);
}

function timelineSection(all: Record_[], main: Record_[], repo: string | undefined): string {
  const times = (records: Record_[]) => records.map((r) => r.timestamp).filter((t): t is string => Boolean(t));
  const allTimes = times(all).sort();
  const mainTimes = times(main).sort();
  const hours = (minutes: number) => `${(minutes / 60).toFixed(1)} h`;
  const rows = [5, 10, 30].map((limit) => {
    const a = activeMinutes(allTimes, limit);
    const m = activeMinutes(mainTimes, limit);
    return `| ${limit} min | ${hours(a)} (${a} min) | ${hours(m)} (${m} min) |`;
  });
  const lines = [
    '## Working time, from record times',
    '',
    `- First record: ${allTimes[0]}. Last record: ${allTimes.at(-1)} (UTC, all records of the session and its sub-agents).`,
    `- Elapsed between them: ${hours(Math.round((Date.parse(allTimes.at(-1) ?? '') - Date.parse(allTimes[0] ?? '')) / 60_000))}. This includes waits, nights and time when the owner was away.`,
    '- Active time: the sum of the gaps between neighbouring record times that are at most the limit in the first column; any longer gap is counted as waiting, not work.',
    '  The limit is a rule, not a measurement of effort. Time the owner spent reading or thinking without any record being written is not counted, and a record in the middle of a long gap is counted in full.',
    '',
    '| Limit for one gap | All records (coordinator and sub-agents) | Coordinator session only |',
    '|---|---|---|',
    ...rows,
    '',
  ];
  if (repo) {
    const commits = execFileSync('git', ['-C', repo, 'log', '--format=%cI'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .sort();
    lines.push(
      `- Commits on the current branch: ${commits.length}; first ${commits[0]}, last ${commits.at(-1)} (committer time, with the offset the commit was made in).`,
      '',
    );
  }
  return lines.join('\n');
}

function formatCounts(counts: Record<string, number>): string {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return '| (none) | 0 |';
  return entries.map(([kind, count]) => `| ${kind} | ${count} |`).join('\n');
}

// The working folders named in the records are removed first: their names contain spaces, which a general path rule cannot follow.
function runtimeFirstRules(cwds: Set<string>): Rule[] {
  const home = homedir();
  const paths = [...cwds, ...[...cwds].map((cwd) => cwd.trimEnd()), home, home.replaceAll('/', '-')]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  // What lies under the home folder's Library (application data, with spaces in its names and account identifiers in its path) goes with it.
  const libraryTail = String.raw`(?:\/Library(?:\/(?:Application Support|Mobile Documents|Group Containers|[^\s"'\x60\\)\]<>,;|/]+))*\/?)?`;
  return paths.map((path) =>
    path === home
      ? { kind: 'local path', pattern: new RegExp(`${escapeText(home)}${libraryTail}`, 'gi') }
      : literalRule('local path', path),
  );
}

function runtimeRules(): Rule[] {
  const host = hostname().replace(/\.local$/i, '');
  return [
    literalRule('host name', hostname()),
    literalRule('host name', host),
    { kind: 'user name', pattern: new RegExp(userInfo().username.replace(/[^\w-]/g, ''), 'gi') },
  ];
}

function main(): void {
  const { values } = parseArgs({
    options: {
      input: { type: 'string' },
      session: { type: 'string' },
      out: { type: 'string' },
      terms: { type: 'string' },
      repo: { type: 'string' },
      brief: { type: 'string', multiple: true },
      'own-project': { type: 'string' },
      'exclude-agent': { type: 'string', multiple: true },
      'input-chars': { type: 'string', default: '300' },
      'result-chars': { type: 'string', default: '300' },
    },
  });
  if (!values.input || !values.session || !values.out) {
    console.error(
      'Usage: node scripts/export-ai-session.ts --input <folder> --session <id> --out <folder> [--terms <file>] [--repo <folder>]',
    );
    process.exit(2);
  }
  const outDir = values.out;
  const cuts: Cuts = { input: Number(values['input-chars']), result: Number(values['result-chars']) };
  const sessionFile = join(values.input, `${values.session}.jsonl`);
  const identifiers = new Set<string>();
  const seen = (raw: string) => collectIdentifiers(raw).forEach((id) => identifiers.add(id));
  const mainRecords = readJsonl(sessionFile, seen);
  const excluded = values['exclude-agent'] ?? [];
  const loaded = loadAgents(join(values.input, values.session), seen);
  const workflows = loaded.map(({ workflow, agents }) => ({
    workflow,
    agents: agents.filter((agent) => !excluded.includes(agent.meta.description ?? '')),
  }));
  // The working time counts every record, also those of an agent that is left out of the transcript.
  const allRecords = [...mainRecords, ...loaded.flatMap((w) => w.agents.flatMap((a) => a.records))];

  // Protected documents come in as files, so that a copy of one under another name is found by its words.
  const briefFiles = values.brief ?? [];
  const brief = createBriefScrubber(
    briefFiles.map((file) => readFileSync(file, 'utf8')),
    BRIEF_WORDS,
  );
  const readsBrief = briefReader(['SEAT_BOOKING_MASTER_SPEC.md', ...briefFiles.map((file) => basename(file))]);

  // Containers and volumes of other projects are named in the listings the agents ran; this project's own are kept.
  const ownProject = values['own-project'] ?? basename(resolve(values.repo ?? '.'));
  const containers = new Set<string>();
  containerNamesOf(allRecords, containers);
  const foreignContainers = [...containers]
    .filter((name) => !name.startsWith(ownProject))
    .sort((a, b) => b.length - a.length);

  const cwds = new Set(allRecords.map((r) => r.cwd).filter((cwd): cwd is string => Boolean(cwd)));
  const terms = values.terms ? parseTerms(readFileSync(values.terms, 'utf8')) : {};
  // Rules from the terms file go after the built-in and run-time ones, but the owner's email is caught first as an address.
  const config: RedactorConfig = {
    allow: terms.allow ?? [],
    first: runtimeFirstRules(cwds),
    rules: [
      ...runtimeRules(),
      ...[...identifiers].map((id) => literalRule('account identifier', id)),
      ...foreignContainers.map((name) => ({
        kind: 'other container',
        pattern: new RegExp(`(?<![\\w-])${escapeText(name)}`, 'gi'),
      })),
      ...(terms.rules ?? []),
    ],
  };
  const redactor: Redactor = createRedactor(config);
  const render: Render = {
    clean: (text) => redactor.redact(brief.scrub(text)),
    readsBrief,
  };

  // Only the folder this script owns is cleared, so a wrong --out cannot delete anything else.
  rmSync(join(outDir, 'workflows'), { recursive: true, force: true });
  mkdirSync(join(outDir, 'workflows'), { recursive: true });
  const written: { file: string; bytes: number; title: string }[] = [];
  const write = (file: string, title: string, parts: string[]) => {
    const text = redactor.redact(parts.join('\n'));
    writeFileSync(join(outDir, file), text);
    written.push({ file, bytes: Buffer.byteLength(text), title });
  };

  const mainStats = newStats();
  const mainLines = renderRecords(mainRecords, cuts, mainStats, render);
  write('coordinator.md', 'Coordinator session (the conversation with the owner and the orchestration)', [
    '# Coordinator session',
    '',
    ...mainLines,
  ]);

  const agentStats = newStats();
  let agentCount = 0;
  const workflowRows: string[] = [];
  for (const { workflow, agents } of workflows) {
    const parts = [`# Workflow ${workflow}`, ''];
    for (const agent of agents) {
      agentCount += 1;
      const label = [
        agent.meta.description,
        agent.meta.workflowPhase && `phase ${agent.meta.workflowPhase}`,
        agent.meta.model,
      ]
        .filter(Boolean)
        .join(', ');
      parts.push(`## Agent ${agent.id} (${label})`, '', ...renderRecords(agent.records, cuts, agentStats, render));
    }
    write(`workflows/${workflow}.md`, `Sub-agents of ${workflow}: ${agents.length} agents`, parts);
    const stamps = agents
      .flatMap((a) => a.records.map((r) => r.timestamp ?? ''))
      .filter(Boolean)
      .sort();
    const labels = agents.map((a) => a.meta.description ?? a.id).join(', ');
    workflowRows.push(
      `| [${workflow}](workflows/${workflow}.md) | ${stamps[0]?.slice(0, 16)} to ${stamps.at(-1)?.slice(0, 16)} | ${labels} |`,
    );
  }

  // The table counts the markers that are in the written files, so `grep -o` on the files gives the same numbers.
  const markerCounts: Record<string, number> = {};
  const kinds = new Set([...BUILT_IN_RULES, ...(config.first ?? []), ...(config.rules ?? [])].map((rule) => rule.kind));
  kinds.add("employer's brief").add('saved tool output');
  for (const { file } of written) {
    for (const [, kind] of readFileSync(join(outDir, file), 'utf8').matchAll(/\[removed: ([^\][\n]+)\]/g)) {
      // Text that only looks like a marker (a transcript of this script's own help, a marker cut in half) is not counted.
      if (!kinds.has(kind ?? '')) continue;
      markerCounts[kind ?? ''] = (markerCounts[kind ?? ''] ?? 0) + 1;
    }
  }

  // A second pass over the cleaned text must find nothing more to remove.
  const second = createRedactor(config);
  for (const { file } of written) {
    second.redact(readFileSync(join(outDir, file), 'utf8'));
  }
  const leftovers = Object.values(second.counts()).reduce((sum, n) => sum + n, 0);
  if (leftovers > 0) console.error('Second pass found more:', JSON.stringify(second.counts()));
  // The same check for the protected documents: no run of their words may be left in a written file.
  const briefLeft = written.reduce(
    (sum, { file }) => sum + brief.remaining(readFileSync(join(outDir, file), 'utf8')),
    0,
  );
  if (briefLeft > 0) console.error(`Text of a protected document is still in the files: ${briefLeft} runs`);

  const totalBytes = written.reduce((sum, w) => sum + w.bytes, 0);
  const omitted = (stats: Stats) =>
    Object.entries(stats.omittedByType)
      .sort()
      .map(([type, n]) => `${type}: ${n}`)
      .join(', ');
  const index = [
    '# AI session export: index',
    '',
    'Generated by `scripts/export-ai-session.ts`. This file is regenerated with the export; do not edit it by hand. One account number in coordinator.md was replaced by hand with the marker [removed: account identifier], because the export had no rule for it; a new export would need that rule first.',
    '',
    ...INTRODUCTION,
    '## Files',
    '',
    '| File | Size (bytes) | What it holds |',
    '|---|---|---|',
    ...written.map((w) => `| [${w.file}](${w.file}) | ${w.bytes} | ${w.title} |`),
    '',
    `Total: ${totalBytes} bytes in ${written.length} files. ${agentCount} sub-agents in ${workflows.length} workflows.`,
    '',
    '## Sub-agent workflows',
    '',
    'Times are UTC. The label of an agent is `phase:task`; a `review` or `re-review` agent checks the work of an `implement` or `fix` agent.',
    '',
    '| Workflow | First to last record | Agents, in order of start |',
    '|---|---|---|',
    ...workflowRows,
    '',
    timelineSection(allRecords, mainRecords, values.repo),
    '## Size of the export',
    '',
    `Records read: coordinator ${mainStats.records}, sub-agents ${agentStats.records}. Entries written: coordinator ${mainStats.entries}, sub-agents ${agentStats.entries}.`,
    `Cuts: tool calls longer than ${cuts.input} characters and tool results longer than ${cuts.result} characters are cut and marked "[cut: N more characters]"; messages from the owner or the harness are cut at ${USER_TEXT_CAP}, messages from the assistant at ${ASSISTANT_TEXT_CAP}. Entries cut: coordinator ${mainStats.cut}, sub-agents ${agentStats.cut}.`,
    '',
    '## Redaction',
    '',
    'Private data is replaced by `[removed: <kind>]`. Mistakes, failed runs and wrong turns are in the text as they happened. The rules are heuristics and remove more than the one value they aim at; the known cases are listed under "Over-removal" below. Markers in the written files, by kind (a count of `[removed: <kind>]` in the transcripts):',
    '',
    '| Kind | Count |',
    '|---|---|',
    formatCounts(markerCounts),
    '',
    `Second pass: the cleaned files were run through the same rules again and ${leftovers} more removals were found. Check for the protected document: ${briefLeft} runs of ${BRIEF_WORDS} or more of its words are left in the files.`,
    '',
    '### Over-removal',
    '',
    'These rules take out more than the private value, so a reader will see a marker where ordinary text stood:',
    '',
    '- The user name of the machine is an ordinary word and is removed wherever it stands, also inside a product or font name (`[removed: user name]`).',
    '- The home-folder rules remove a path to the end of its last segment, so a file name in it goes too, and a quoted home path is removed up to the closing quote.',
    '- An email address is any text of the form name, at sign, domain whose last part is letters only; example addresses in fixtures and co-author lines are removed as well. A package version (a name, at sign and a number) is **not** an address and stays.',
    '- A password in a URL is removed in the local development URLs too (`[removed: password in a URL]`).',
    "- Words of the owner's application (money and form-field words) are removed where they stand, so an ordinary word of that kind is gone from the text too; a word that is also common in the harness text (the legal sense of agreeing) is removed only next to the form field it names.",
    "- Text of the employer's brief is found by comparing runs of words, in every message, call and result, whichever file it was read from. The result of a call that opens the brief file itself (the Read tool, or `cat`, `head`, `sed` and similar with the file as argument) is replaced whole, unless the call failed. A result of any other call keeps its text, and only the runs that are also in the brief are replaced (`[removed: employer's brief]`). A short quote of fewer than the number of words above, and a paraphrase, are not found.",
    "- The names of containers and volumes of other projects that appear in the listings the agents ran (`docker ps`, `docker volume ls`) and the identifiers of the owner's account and organisation that the records hold are removed as values. Other software on the machine is also removed by the private terms file.",
    '',
  ];
  writeFileSync(
    join(outDir, 'README.md'),
    [
      ...index,
      '## Left out of the export',
      '',
      `Record kinds that are not conversation (coordinator): ${omitted(mainStats) || 'none'}.`,
      `Record kinds that are not conversation (sub-agents): ${omitted(agentStats) || 'none'}.`,
      `Agents left out on request (--exclude-agent): ${excluded.length > 0 ? excluded.join(', ') : 'none'}. Every agent that works on the export itself (the one that builds it, the reviewers that check it and the agents that fix it) is left out: their records hold the private search terms used to check the export, and the record of the agent making the export is unfinished when it runs.`,
      `Hidden reasoning blocks not exported: coordinator ${mainStats.thinking}, sub-agents ${agentStats.thinking}.`,
      `Advisor answers (encrypted in the record, not readable): coordinator ${mainStats.advisor}, sub-agents ${agentStats.advisor}.`,
      `Results of calls that opened the employer's brief file itself or a saved large output, replaced whole: coordinator ${mainStats.briefResults}, sub-agents ${agentStats.briefResults}. Runs of the brief's words replaced in any text, counted before the cuts, so more than the markers that remain in the files: ${brief.removed()}.`,
      `System-reminder blocks removed from owner and harness messages: coordinator ${mainStats.reminders}, sub-agents ${agentStats.reminders}.`,
      '',
    ].join('\n'),
  );
  console.log(`Wrote ${written.length} files, ${totalBytes} bytes. Second pass removals: ${leftovers}.`);
  console.log(JSON.stringify(redactor.counts()));
}

// The module is imported by the tests for `activeMinutes`; it only runs when started as a script.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main();
