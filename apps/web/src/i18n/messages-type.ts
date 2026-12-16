// Only types, so that `ar.ts` and the unit tests can load the dictionaries without the rest of this folder.
import type { en } from './en.js';

/** A missing Arabic key is a type error. */
export type Messages = { readonly [K in keyof typeof en]: string };

/** One phrase whose words depend on a number. Every language needs `other`; Arabic also uses the rest. */
export type PluralForms = { readonly other: string } & {
  readonly [K in 'zero' | 'one' | 'two' | 'few' | 'many']?: string;
};
export type PluralKey = 'seatCount' | 'retryIn' | 'offerReady';
export type Plurals = { readonly [K in PluralKey]: PluralForms };
