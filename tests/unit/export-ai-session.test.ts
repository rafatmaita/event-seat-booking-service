import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { activeMinutes } from '../../scripts/export-ai-session.ts';

describe('working time from record times', () => {
  it('adds the gaps up to the limit and counts a longer gap as waiting', () => {
    const times = ['2026-01-01T10:00:00Z', '2026-01-01T10:04:00Z', '2026-01-01T10:20:00Z', '2026-01-01T10:23:00Z'];
    expect(activeMinutes(times, 5)).toBe(7);
    expect(activeMinutes(times, 30)).toBe(23);
  });

  it('does not depend on the order of the records', () => {
    expect(activeMinutes(['2026-01-01T10:10:00Z', '2026-01-01T10:00:00Z', '2026-01-01T10:05:00Z'], 5)).toBe(10);
  });

  it('is 0 for no record or one record', () => {
    expect(activeMinutes([], 5)).toBe(0);
    expect(activeMinutes(['2026-01-01T10:00:00Z'], 5)).toBe(0);
  });
});

// The records below are made up: they carry invented private values that the export must not let through.
const line = (record: object) => JSON.stringify(record);
const at = (time: string) => `2026-01-01T${time}Z`;

function writeRecords(folder: string, session: string): void {
  mkdirSync(join(folder, session, 'subagents', 'workflows', 'wf_x'), { recursive: true });
  const cwd = '/Users/jdoe/my work ';
  writeFileSync(
    join(folder, `${session}.jsonl`),
    [
      line({
        type: 'user',
        timestamp: at('10:00:00'),
        cwd,
        message: { content: 'hello, I am Jane Doe, mail jane@mail.example.org' },
      }),
      line({ type: 'user', timestamp: at('10:00:01'), isMeta: true, message: { content: 'meta text' } }),
      line({
        type: 'assistant',
        timestamp: at('10:00:02'),
        message: {
          content: [
            { type: 'thinking', thinking: 'secret reasoning' },
            { type: 'text', text: 'I wrote it to /Users/jdoe/my work /app/file.ts' },
            {
              type: 'tool_use',
              name: 'Bash',
              input: { command: 'cat /Users/jdoe/my work /a && echo ' + 'x'.repeat(900) },
            },
          ],
        },
      }),
      line({
        type: 'user',
        timestamp: at('10:00:03'),
        message: { content: [{ type: 'tool_result', is_error: true, content: 'failed for jdoe: ' + 'y'.repeat(900) }] },
      }),
      line({
        type: 'assistant',
        timestamp: at('10:00:03'),
        message: {
          content: [
            { type: 'tool_use', id: 't9', name: 'Read', input: { file_path: '/x/SEAT_BOOKING_MASTER_SPEC.md' } },
          ],
        },
      }),
      line({
        type: 'user',
        timestamp: at('10:00:03'),
        message: { content: [{ type: 'tool_result', tool_use_id: 't9', content: 'EMPLOYER BRIEF TEXT' }] },
      }),
      line({
        type: 'assistant',
        timestamp: at('10:00:03'),
        message: {
          content: [{ type: 'tool_use', id: 't8', name: 'Read', input: { file_path: '/x/tool-results/abc.txt' } }],
        },
      }),
      line({
        type: 'user',
        timestamp: at('10:00:03'),
        message: { content: [{ type: 'tool_result', tool_use_id: 't8', content: 'SAVED OUTPUT TEXT' }] },
      }),
      line({ type: 'user', origin: { kind: 'human' }, timestamp: at('10:00:03'), message: { content: 'by hand' } }),
      line({ type: 'system', timestamp: at('10:00:04'), message: { content: 'hook output' } }),
      line({
        type: 'user',
        timestamp: at('10:00:05'),
        message: { content: '<system-reminder>memory of Jane</system-reminder>' },
      }),
    ].join('\n'),
  );
  const agent = join(folder, session, 'subagents', 'workflows', 'wf_x', 'agent-a1.jsonl');
  writeFileSync(
    agent.replace('.jsonl', '.meta.json'),
    JSON.stringify({ description: 'implement:X1', model: 'sonnet' }),
  );
  const own = join(folder, session, 'subagents', 'workflows', 'wf_x', 'agent-a2.jsonl');
  writeFileSync(own.replace('.jsonl', '.meta.json'), JSON.stringify({ description: 'implement:SELF' }));
  writeFileSync(
    own,
    line({
      type: 'assistant',
      timestamp: at('10:06:00'),
      message: { content: [{ type: 'text', text: 'own record' }] },
    }),
  );
  writeFileSync(
    agent,
    line({
      type: 'assistant',
      timestamp: at('10:05:00'),
      message: { content: [{ type: 'text', text: 'agent says Jane' }] },
    }),
  );
}

describe('export script on made-up records', () => {
  const folder = mkdtempSync(join(tmpdir(), 'export-test-'));
  const out = join(folder, 'out');
  writeRecords(folder, 'sess1');
  const terms = join(folder, 'terms.json');
  writeFileSync(terms, JSON.stringify({ rules: [{ kind: 'owner name', pattern: 'jane( doe)?|jdoe', flags: 'i' }] }));
  const result = spawnSync(
    process.execPath,
    [
      'scripts/export-ai-session.ts',
      '--input',
      folder,
      '--session',
      'sess1',
      '--out',
      out,
      '--terms',
      terms,
      '--exclude-agent',
      'implement:SELF',
    ],
    { encoding: 'utf8' },
  );
  const read = (file: string) => readFileSync(join(out, file), 'utf8');

  it('runs and reports a second pass with nothing left to remove', () => {
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Second pass removals: 0');
  });

  it('writes no private value into any file', () => {
    for (const file of ['coordinator.md', 'workflows/wf_x.md', 'README.md']) {
      expect(read(file), file).not.toMatch(/jane|doe|jdoe|mail\.example|my work/i);
    }
  });

  it('keeps messages, calls and results, marks removals and cuts, and leaves out reasoning and system records', () => {
    const text = read('coordinator.md');
    expect(text).toContain('hello, I am [removed: owner name], mail [removed: email address]');
    expect(text).toContain('I wrote it to [removed: local path]');
    expect(text).toContain('CALL Bash');
    expect(text).toMatch(/RESULT \(error\)[\s\S]*failed for \[removed: owner name\]: y+ \[cut: \d+ more characters\]/);
    expect(text).not.toContain('secret reasoning');
    expect(text).not.toContain('hook output');
    expect(text).not.toContain('meta text');
    expect(text).not.toContain('memory of');
    expect(text).not.toContain('EMPLOYER BRIEF TEXT');
    expect(text).toContain("[removed: employer's brief]");
    expect(text).not.toContain('SAVED OUTPUT TEXT');
    expect(text).toContain('[removed: saved tool output]');
    expect(text).toMatch(/OWNER\n\nby hand/);
    expect(text).toMatch(/HARNESS MESSAGE\n\nhello/);
    expect(read('workflows/wf_x.md')).not.toContain('own record');
    expect(read('README.md')).toContain('Agents left out on request (--exclude-agent): implement:SELF');
    expect(read('workflows/wf_x.md')).toContain('Agent a1 (implement:X1, sonnet)');
  });

  it('counts what it left out and what it removed in the index', () => {
    const index = read('README.md');
    expect(index).toContain('Hidden reasoning blocks not exported: coordinator 1');
    expect(index).toContain('System-reminder blocks removed from owner and harness messages: coordinator 1');
    expect(index).toMatch(/\| owner name \| 3 \|/);
    expect(index).toMatch(/\| email address \| 1 \|/);
  });
});
