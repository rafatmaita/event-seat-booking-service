// Only types, so that `ar.ts` and the unit tests can load the dictionaries without the rest of this folder.
import type { en } from './en.js';

/** A missing Arabic key is a type error. */
export type Messages = { readonly [K in keyof typeof en]: string };
