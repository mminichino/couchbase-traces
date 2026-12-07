import {
  decryptToken,
  encryptToken,
  isSecretEncryptionActive,
  isTokenEnvelope,
} from '@/utils/tokenEncryption';

/**
 * Field-level helpers for secrets stored in metadata documents (connection
 * passwords, webhook signing secrets, SSO client secrets and signing keys).
 *
 * Stored form is the `v1:<provider>:<payload>` envelope from
 * `tokenEncryption`. Anything that is not an envelope is legacy plain text
 * written before encryption was enforced; it is still readable and is
 * upgraded by the startup sweep.
 */

const NONE_PREFIX = 'v1:none:';

/** True when the stored value is plain text or a `v1:none:` pseudo-envelope. */
export function isUnencryptedSecret(value: unknown): value is string {
  if (typeof value !== 'string' || value === '') return false;
  return !isTokenEnvelope(value) || value.startsWith(NONE_PREFIX);
}

/**
 * Returns the stored form of `value`. Idempotent: values that are already
 * encrypted are returned untouched, and `v1:none:` values are unwrapped and
 * re-encrypted. Empty and nullish values pass through.
 */
export async function sealSecret<T extends string | undefined | null>(
  value: T,
): Promise<T | string> {
  if (value === undefined || value === null || value === '') return value;
  if (value.startsWith(NONE_PREFIX)) {
    return encryptToken(value.slice(NONE_PREFIX.length));
  }
  if (isTokenEnvelope(value)) return value;
  return encryptToken(value);
}

/** Returns the plain-text secret for stored `value`, whatever its form. */
export async function openSecret<T extends string | undefined | null>(
  value: T,
): Promise<T | string> {
  if (value === undefined || value === null || value === '') return value;
  if (!isTokenEnvelope(value)) return value;
  return decryptToken(value);
}

async function mapFields<T extends object>(
  doc: T,
  fields: readonly (keyof T)[],
  fn: (value: string) => Promise<string>,
): Promise<T> {
  const out = { ...doc };
  for (const field of fields) {
    const value: unknown = Reflect.get(out, field);
    if (typeof value === 'string') Reflect.set(out, field, await fn(value));
  }
  return out;
}

/**
 * Seals the listed string fields of a plain object, returning a shallow copy.
 * Fields that are absent are left absent.
 */
export function sealFields<T extends object>(
  doc: T,
  fields: readonly (keyof T)[],
): Promise<T> {
  return mapFields(doc, fields, sealSecret);
}

/** Opens the listed string fields of a stored object, returning a shallow copy. */
export function openFields<T extends object>(
  doc: T,
  fields: readonly (keyof T)[],
): Promise<T> {
  return mapFields(doc, fields, openSecret);
}

export { isSecretEncryptionActive };
