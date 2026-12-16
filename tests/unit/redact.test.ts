import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createRedactor, literalRule, parseTerms } from '../../scripts/redact.ts';

// Every private value below is made up.
const run = (text: string, config = {}) => {
  const redactor = createRedactor(config);
  return { text: redactor.redact(text), counts: redactor.counts() };
};

describe('redaction: built-in rules', () => {
  it('replaces an email address and counts it', () => {
    const { text, counts } = run('write to jane.doe+x@mail.example.org today');
    expect(text).toBe('write to [removed: email address] today');
    expect(counts).toEqual({ 'email address': 1 });
  });

  it('replaces a home folder path with everything after it, but keeps the words around it', () => {
    const { text, counts } = run('cd /Users/jdoe/work/app/src && ls "/Users/jdoe/x"');
    expect(text).toBe('cd [removed: local path] && ls "[removed: local path]"');
    expect(counts).toEqual({ 'local path': 2 });
  });

  it('replaces the dashed form of a home folder and the tool temporary folder', () => {
    const { text } = run('-Users-jdoe-work-app and /private/tmp/claude-501/s/abc/file.txt');
    expect(text).toBe('[removed: local path] and [removed: local path]');
  });

  it('replaces tokens and keys of the common shapes', () => {
    const tokens = [
      `ghp_${'a1B2'.repeat(9)}`,
      `sk-ant-${'x9Y8'.repeat(6)}`,
      `AKIA${'ABCD1234'.repeat(2)}`,
      `xoxb-${'1234567890'.repeat(2)}`,
      'eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.c2lnbmF0dXJlMTIz',
    ];
    for (const token of tokens) {
      const { text, counts } = run(`header ${token} end`);
      expect(text, token).toBe('header [removed: token or key] end');
      expect(counts).toEqual({ 'token or key': 1 });
    }
  });

  it('replaces a bearer value, a password in a URL, a secret assignment and a private key block', () => {
    expect(run('Authorization: Bearer abcdEFGH1234ijklMNOP5678').text).toBe(
      'Authorization: Bearer [removed: token or key]',
    );
    expect(run('postgres://app:hunter2pw@db:5432/x').text).toBe(
      'postgres://app:[removed: password in a URL]@db:5432/x',
    );
    expect(run('export SERVICE_API_KEY=abc123def456').text).toBe('export SERVICE_API_KEY=[removed: secret assignment]');
    const block = '-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBg\n-----END PRIVATE KEY-----';
    expect(run(`before\n${block}\nafter`).text).toBe('before\n[removed: private key]\nafter');
  });

  it('replaces a quoted password value and the numbered tool folder name, not the word password', () => {
    expect(run(`{ user: 'x', password: 'hunter2pw', port: 1 }`).text).toBe(
      `{ user: 'x', password: '[removed: password value]', port: 1 }`,
    );
    expect(run('grep scratchpad|claude-501 file').text).toBe('grep scratchpad|[removed: local path] file');
    expect(run('password: required').text).toBe('password: required');
  });

  it('leaves ordinary code, commit ids and the word "token" alone', () => {
    const text = 'const token: string = next(); commit 29cbce7a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e; password: required';
    const { text: out, counts } = run(text);
    expect(out).toBe(text);
    expect(counts).toEqual({});
  });
});

describe('redaction: rules that come in at run time', () => {
  it('applies a literal rule without case, and escapes characters that are special in a pattern', () => {
    const { text, counts } = run('Host Jane-PC.local and jane-pc.local, but not janexpc', {
      rules: [literalRule('host name', 'jane-pc.local')],
    });
    expect(text).toBe('Host [removed: host name] and [removed: host name], but not janexpc');
    expect(counts).toEqual({ 'host name': 2 });
  });

  it('keeps an allowed string even when a rule would match inside it', () => {
    const { text, counts } = run('see github.com/jdoe/repo and the user jdoe', {
      allow: ['github.com/jdoe/repo'],
      rules: [literalRule('owner name', 'jdoe')],
    });
    expect(text).toBe('see github.com/jdoe/repo and the user [removed: owner name]');
    expect(counts).toEqual({ 'owner name': 1 });
  });

  it('runs an email rule before a name rule, so an address is one removal', () => {
    const { text, counts } = run('jdoe1234@mail.example.org', { rules: [literalRule('owner name', 'jdoe')] });
    expect(text).toBe('[removed: email address]');
    expect(counts).toEqual({ 'email address': 1 });
  });

  it('reads rules from a terms file and adds the global flag', () => {
    const config = parseTerms(
      JSON.stringify({ allow: ['keep-me'], rules: [{ kind: 'salary', pattern: '\\b1,?234\\s*EUR\\b' }] }),
    );
    const { text, counts } = run('asked for 1,234 EUR and 1234 eur; keep-me', config);
    expect(text).toBe('asked for [removed: salary] and [removed: salary]; keep-me');
    expect(counts).toEqual({ salary: 2 });
  });

  it('removes every spelling of a name in Arabic script that the terms file lists (made-up name, two spellings)', () => {
    const example = readFileSync(new URL('../../scripts/export-terms.example.json', import.meta.url), 'utf8');
    const { text, counts } = run(
      'names: \u062c\u064a\u0646 and \u062c\u0627\u064a\u0646 and \u062c\u0649\u0646',
      parseTerms(example),
    );
    expect(text).toBe('names: [removed: owner name] and [removed: owner name] and [removed: owner name]');
    expect(counts).toEqual({ 'owner name': 3 });
  });

  it('does not let a later rule match the words of a marker that an earlier rule wrote', () => {
    const config = { rules: [literalRule('pay figure', '1234 EUR'), literalRule('form field', 'pay')] };
    const { text, counts } = run('asked 1234 EUR, then pay', config);
    expect(text).toBe('asked [removed: pay figure], then [removed: form field]');
    expect(counts).toEqual({ 'pay figure': 1, 'form field': 1 });
  });

  it('does not let a rule with a digit match the numbers of a marker', () => {
    const config = { rules: [literalRule('first', 'abc'), literalRule('digits', '0')] };
    expect(run('abc and 0', config).text).toBe('[removed: first] and [removed: digits]');
  });

  it('finds nothing left when its own output is run again', () => {
    const config = { rules: [literalRule('owner name', 'jdoe')] };
    const first = run('jdoe at /Users/jdoe/x wrote jdoe@mail.example.org', config).text;
    const second = run(first, config);
    expect(second.text).toBe(first);
    expect(second.counts).toEqual({});
  });
});

describe('redaction: paths with spaces, the macOS temporary folder, and package versions', () => {
  const id = '12345678-aaaa-bbbb-cccc-1234567890ab';

  it('follows a home path through "Application Support", so nothing after the space stays', () => {
    const { text } = run(`cat /Users/jdoe/Library/Application Support/Tool/state.json and "accountUuid": "${id}"`);
    expect(text).not.toContain('Support');
    expect(text).not.toContain('state.json');
    expect(text).toContain('and "accountUuid"');
  });

  it('removes the short forms of the home folder with Application Support', () => {
    const { text } = run('ls ~/Library/Application Support/Tool/x.json; cd $HOME/Library/Application Support/Tool');
    expect(text).toBe('ls [removed: local path]; cd [removed: local path]');
  });

  it('removes a quoted home path up to the closing quote, spaces included', () => {
    const { text } = run(`open "/Users/jdoe/My Documents/a b/c.txt" now and '/home/jdoe/x y/z' too`);
    expect(text).toBe('open "[removed: local path]" now and \'[removed: local path]\' too');
  });

  it('does not eat a quoted search pattern that has no user name after the folder', () => {
    expect(run(`grep -E "/Users/|gmail"`).text).toBe('grep -E "/Users/|gmail"');
  });

  it('removes the per-user temporary folder, with and without the /private prefix', () => {
    const { text } = run('x /var/folders/h9/abc123_XYZ/T/tmp.k1/file and /private/var/folders/h9/abc123_XYZ/T/ y');
    expect(text).toBe('x [removed: local path] and [removed: local path] y');
  });

  it('leaves the words /var/folders and a placeholder path alone', () => {
    const sample = 'the /var/folders/<xx>/<id>/... folder, or /var/folders/ in general';
    expect(run(sample).text).toBe(sample);
  });

  it('keeps package versions and removes real addresses', () => {
    const versions = ['jest@30.1.0', '@nestjs/core@12.7.0', 'pkg@1.2.3-rc.1', 'pnpm@12.29.0', 'tool@2.0.0-beta.2'];
    for (const version of versions) expect(run(`installed ${version} ok`).text).toBe(`installed ${version} ok`);
    expect(run('mail a@b.example.org or c@d.io.').text).toBe(
      'mail [removed: email address] or [removed: email address].',
    );
  });
});
