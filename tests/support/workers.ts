import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { env } from './env.js';

const run = promisify(execFile);
const compose = (...args: string[]) => run('docker', ['compose', ...args]);

/** A real crash: SIGKILL gives the process no chance to clean up. */
export const killWorkers = (names = env.workers) => compose('kill', '-s', 'SIGKILL', ...names);
export const startWorkers = (names = env.workers) => compose('up', '-d', '--no-deps', '--no-recreate', ...names);
