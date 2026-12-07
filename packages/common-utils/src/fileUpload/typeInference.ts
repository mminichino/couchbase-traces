import { isPlainDecimalString } from './csvParser';
import { isUnsafeIntegerString } from './largeIntegers';
import type { FieldValueType } from './types';

export function inferValueTypeFromSamples(
  values: readonly unknown[],
): FieldValueType {
  const present = values.filter(v => v !== null && v !== undefined && v !== '');
  if (present.length === 0) return 'string';

  let allNumbers = true;
  let allBooleans = true;
  let anyJson = false;

  for (const val of present) {
    if (typeof val === 'object') {
      anyJson = true;
      allNumbers = false;
      allBooleans = false;
      continue;
    }
    if (typeof val === 'boolean') {
      allNumbers = false;
      continue;
    }
    if (typeof val === 'number') {
      allBooleans = false;
      continue;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      const lower = trimmed.toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        allBooleans = false;
      }
      if (!isPlainDecimalString(trimmed)) {
        allNumbers = false;
      } else if (
        trimmed.length > 1 &&
        trimmed.startsWith('0') &&
        !trimmed.startsWith('0.')
      ) {
        allNumbers = false;
      } else if (isUnsafeIntegerString(trimmed)) {
        // Above 2^53 a number cannot round-trip, so keep the column as text.
        allNumbers = false;
      }
      continue;
    }
    allNumbers = false;
    allBooleans = false;
  }

  if (anyJson) return 'json';
  if (allBooleans) return 'boolean';
  if (allNumbers) return 'number';
  return 'string';
}
