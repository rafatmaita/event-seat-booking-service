import { createHash } from 'node:crypto';

// This file imports nothing from the workspace, so unit tests can load it without a build.

export type FingerprintOperation = 'hold.create' | 'hold.confirm';

/**
 * SHA-256 of operation, target id and canonical body (SPEC 7.1). Object keys are written in sorted order, and
 * `seatIds` is sorted when it is an array of strings, so the same seats in another order are the same request.
 * Any body is accepted, however deeply nested: a 400 for a bad body is decided after the idempotency check.
 */
export function fingerprint(operation: FingerprintOperation, targetId: string, body: unknown): string {
  const text = `[${JSON.stringify(operation)},${JSON.stringify(targetId)},${canonicalText(body)}]`;
  return createHash('sha256').update(text).digest('hex');
}

type Task = { text: string } | { value: unknown; key: string };

/**
 * The canonical JSON text of a value. It uses an explicit stack instead of recursion, so the nesting depth of the
 * body cannot overflow the call stack.
 */
function canonicalText(root: unknown): string {
  const out: string[] = [];
  const stack: Task[] = [{ value: root, key: '' }];
  for (let task = stack.pop(); task !== undefined; task = stack.pop()) {
    if ('text' in task) {
      out.push(task.text);
      continue;
    }
    const { value, key } = task;
    if (Array.isArray(value)) {
      const items: unknown[] =
        key === 'seatIds' && value.every((item) => typeof item === 'string') ? [...value].sort() : value;
      stack.push({ text: ']' });
      for (let i = items.length - 1; i >= 0; i--) {
        stack.push({ value: items[i], key: '' });
        if (i > 0) stack.push({ text: ',' });
      }
      stack.push({ text: '[' });
    } else if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      stack.push({ text: '}' });
      for (let i = entries.length - 1; i >= 0; i--) {
        const [name, item] = entries[i] as [string, unknown];
        stack.push({ value: item, key: name });
        stack.push({ text: `${i > 0 ? ',' : ''}${JSON.stringify(name)}:` });
      }
      stack.push({ text: '{' });
    } else {
      out.push(JSON.stringify(value) ?? 'null');
    }
  }
  return out.join('');
}
