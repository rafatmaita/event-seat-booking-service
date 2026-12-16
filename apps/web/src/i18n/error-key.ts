import type { ErrorCode } from '@booking/contracts';

/** The message key of an error code; a code without a message in `en` is a type error where it is used. */
export const errorMessageKey = (code: ErrorCode | 'NETWORK'): `error_${ErrorCode | 'NETWORK'}` => `error_${code}`;
