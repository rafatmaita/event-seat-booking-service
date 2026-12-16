import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBriefScrubber } from '../../scripts/brief.ts';
import { briefReader, collectIdentifiers, containerNames } from '../../scripts/export-ai-session.ts';

// Every value below is made up.
const BRIEF = [
  'Lantern Society newsletter: spring planting schedule for Willow Court allotments. Please pin this sheet beside the tool shed.',
  'Compost bins open on Saturdays from nine until noon. Volunteers bring gloves, a trowel and a flask of tea for the break.',
].join('\n\n');

describe('brief scrubber', () => {
  const scrubber = createBriefScrubber([BRIEF]);

  it('replaces a run of the brief wherever it stands, also with other line breaks and capitals', () => {
    const copy =
      'PLEASE pin this sheet\nbeside the tool shed. Compost bins open on Saturdays from nine until noon. Volunteers bring gloves';
    const text = scrubber.scrub(`before\n${copy}\nafter`);
    expect(text).toBe("before\n[removed: employer's brief]\nafter");
  });

  it('keeps text around a run, and text that only shares a few words', () => {
    const text = 'exit code 1\nthis sheet is short. Compost bins: unknown.\n';
    expect(scrubber.scrub(text)).toBe(text);
    const mixed = scrubber.scrub(`ok 12 lines\n${BRIEF}\nexit 0`);
    expect(mixed.startsWith('ok 12 lines\n')).toBe(true);
    expect(mixed.endsWith('\nexit 0')).toBe(true);
    expect(mixed).not.toContain('Lantern');
  });

  it('counts runs and reports none left after scrubbing', () => {
    const fresh = createBriefScrubber([BRIEF]);
    const text = fresh.scrub(`${BRIEF}\n---\n${BRIEF}`);
    expect(fresh.removed()).toBeGreaterThanOrEqual(1);
    expect(fresh.remaining(text)).toBe(0);
    expect(fresh.remaining(BRIEF)).toBeGreaterThan(0);
  });

  it('does nothing without a brief', () => {
    expect(createBriefScrubber([]).scrub(BRIEF)).toBe(BRIEF);
  });
});

describe('helpers of the exporter', () => {
  it('knows a call that opens a protected file, and not one that only names it', () => {
    const reads = briefReader(['SPEC_FILE.md', 'copy.md']);
    expect(reads({ name: 'Read', input: { file_path: '/a/b/copy.md' } })).toBe(true);
    expect(reads({ name: 'Bash', input: { command: 'cat /a/b/SPEC_FILE.md | head -5' } })).toBe(true);
    expect(reads({ name: 'Bash', input: { command: 'wc SPEC_FILE.md && cat other.md; which node' } })).toBe(false);
    expect(reads({ name: 'Bash', input: { command: 'diff SPEC_FILE.md other.md' } })).toBe(false);
    expect(reads({ name: 'Bash', input: { command: 'tail -n +3 SPEC_FILE.md > "$S/copy"; diff a b' } })).toBe(false);
    expect(reads({ name: 'Bash', input: { command: 'cat SPEC_FILE.md 2>&1 | head' } })).toBe(true);
    expect(reads({ name: 'Write', input: { file_path: '/a/copy.md' } })).toBe(false);
  });

  it('collects account identifiers from plain and from quoted JSON', () => {
    const id1 = 'aaaaaaaa-1111-2222-3333-bbbbbbbbbbbb';
    const id2 = 'cccccccc-4444-5555-6666-dddddddddddd';
    const raw = `{"accountUuid":"${id1}"} and {\\"organizationUuid\\":\\"${id2}\\"} and "userId": "short"`;
    expect([...collectIdentifiers(raw)].sort()).toEqual([id1, id2]);
  });

  it('reads container names from a table and from a format listing, and ignores other commands', () => {
    const table =
      'CONTAINER ID   IMAGE   STATUS   NAMES\nab12   img:1   Up   other-db-1\ncd34   img:2   Up   other-db-2\n';
    expect(containerNames('docker ps', table)).toEqual(['other-db-1', 'other-db-2']);
    expect(containerNames("docker ps -a --format '{{.Names}} {{.Status}}'", 'x-cache-1 Up 2 hours\n')).toEqual([
      'x-cache-1',
    ]);
    expect(containerNames('docker volume ls', 'DRIVER    VOLUME NAME\nlocal     other_data\n')).toEqual(['other_data']);
    expect(containerNames('ls', table)).toEqual([]);
  });
});

const line = (record: object) => JSON.stringify(record);
const at = (time: string) => `2026-01-01T${time}Z`;
const call = (time: string, id: string, name: string, input: object) =>
  line({
    type: 'assistant',
    timestamp: at(time),
    message: { content: [{ type: 'tool_use', id, name, input }] },
  });
const result = (time: string, id: string, content: string, isError = false) =>
  line({
    type: 'user',
    timestamp: at(time),
    message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
  });

describe('export script: leaks found in review', () => {
  const folder = mkdtempSync(join(tmpdir(), 'export-leaks-'));
  const session = 'sess2';
  mkdirSync(join(folder, session), { recursive: true });
  const briefFile = join(folder, 'brief-copy.md');
  writeFileSync(briefFile, BRIEF);
  const accountId = '99999999-aaaa-bbbb-cccc-000000000001';
  writeFileSync(
    join(folder, `${session}.jsonl`),
    [
      line({
        type: 'attachment',
        timestamp: at('09:59:59'),
        attachment: {
          type: 'credential_org',
          organizationUuid: 'orgorgor-1111-2222-3333-444444444444',
          accountUuid: accountId,
        },
      }),
      // A brief read under another file name still carries the brief's words.
      call('10:00:01', 'r1', 'Read', { file_path: '/downloads/task-from-employer.md' }),
      result('10:00:02', 'r1', `${BRIEF}\nand more text of my own`),
      // A call that names the master file but returns other output keeps its output and its error status.
      call('10:00:03', 'w1', 'Bash', { command: 'wc SEAT_BOOKING_MASTER_SPEC.md; ls nothing' }),
      result('10:00:04', 'w1', 'ls: nothing: No such file or directory\nexit code 1', true),
      call('10:00:05', 'w2', 'Bash', { command: 'diff SEAT_BOOKING_MASTER_SPEC.md SPEC.md' }),
      result('10:00:06', 'w2', `12 lines differ\n${BRIEF}\nversion pkg@1.2.3 ok`),
      // Reading the brief file itself fails: the error is kept.
      call('10:00:07', 'e1', 'Read', { file_path: '/x/SEAT_BOOKING_MASTER_SPEC.md' }),
      result('10:00:08', 'e1', 'File does not exist.', true),
      // Containers of another project, an account id in a file listing, and the macOS temporary folder.
      call('10:00:09', 'd1', 'Bash', { command: 'docker ps' }),
      result(
        '10:00:10',
        'd1',
        'CONTAINER ID   IMAGE   NAMES\nab12   img   unrelated-db-1\ncd34   img   mysite-api-1\n',
      ),
      line({
        type: 'assistant',
        timestamp: at('10:00:11'),
        message: {
          content: [
            {
              type: 'text',
              text: `see unrelated-db-1 and mysite-api-1, id ${accountId}, tmp /var/folders/h9/abc123/T/x and /Users/jdoe/Library/Application Support/Tool/f.json and ${homedir()}/Library/Application Support/Tool/g.json`,
            },
          ],
        },
      }),
    ].join('\n'),
  );
  const out = join(folder, 'out');
  const run = spawnSync(
    process.execPath,
    [
      'scripts/export-ai-session.ts',
      '--input',
      folder,
      '--session',
      session,
      '--out',
      out,
      '--brief',
      briefFile,
      '--own-project',
      'mysite',
      '--result-chars',
      '2000',
    ],
    { encoding: 'utf8' },
  );
  const text = () => readFileSync(join(out, 'coordinator.md'), 'utf8');

  it('runs, with nothing of the brief left', () => {
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe('');
    expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain('0 runs of 8 or more of its words are left');
  });

  it('removes brief text from a read made under another file name, and keeps the words around it', () => {
    expect(text()).not.toMatch(/Lantern|Willow Court|Compost bins/);
    expect(text()).toContain("[removed: employer's brief].\nand more text of my own");
  });

  it('keeps the output and the error label of a call that only names the brief file', () => {
    expect(text()).toContain('ls: nothing: No such file or directory\nexit code 1');
    expect(text()).toMatch(/RESULT \(error\)\n\nls: nothing/);
    expect(text()).toMatch(/RESULT \(error\)\n\nFile does not exist\./);
  });

  it('keeps the other output of a mixed result and only cuts the brief part', () => {
    expect(text()).toMatch(/12 lines differ\n\[removed: employer's brief\]\.\nversion pkg@1\.2\.3 ok/);
  });

  it("removes containers of other projects, account ids and the temporary folder, and keeps this project's containers", () => {
    expect(text()).not.toContain('unrelated-db');
    expect(text()).not.toContain(accountId);
    expect(text()).not.toContain('/var/folders');
    expect(text()).not.toContain('Application Support');
    expect(text()).toContain('mysite-api-1');
    expect(text()).toContain('see [removed: other container] and mysite-api-1, id [removed: account identifier]');
  });
});
