import { afterAll } from 'vitest';
import { db } from './db.js';

afterAll(() => db.end());
