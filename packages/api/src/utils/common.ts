import { Granularity } from '@couchbase-traces/common-utils/dist/core/utils';

export type JSONBlob = Record<string, Json>;

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };

const useTry = <T>(fn: () => T): [null | Error | unknown, null | T] => {
  let output: null | T = null;
  let error: null | Error | unknown = null;
  try {
    output = fn();
    return [error, output];
  } catch (e) {
    error = e;
    return [error, output];
  }
};

export const tryJSONStringify = (json: Json) => {
  const [_, result] = useTry<string>(() => JSON.stringify(json));
  return result;
};

export function parseJSON<T = unknown>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    throw new Error(`${label} is not valid JSON: ${(e as Error).message}`);
  }
}

export const truncateString = (str: string, length: number) => {
  if (str.length > length) {
    return str.substring(0, length) + '...';
  }
  return str;
};

const MS_GRANULARITY_STEPS: readonly [number, Granularity][] = [
  [30, Granularity.ThirtySecond],
  [60, Granularity.OneMinute],
  [5 * 60, Granularity.FiveMinute],
  [10 * 60, Granularity.TenMinute],
  [15 * 60, Granularity.FifteenMinute],
  [30 * 60, Granularity.ThirtyMinute],
  [3600, Granularity.OneHour],
  [2 * 3600, Granularity.TwoHour],
  [6 * 3600, Granularity.SixHour],
  [12 * 3600, Granularity.TwelveHour],
  [24 * 3600, Granularity.OneDay],
  [2 * 24 * 3600, Granularity.TwoDay],
  [7 * 24 * 3600, Granularity.SevenDay],
];

export const convertMsToGranularityString = (ms: number): Granularity => {
  const granularitySizeSeconds = Math.ceil(ms / 1000);
  return (
    MS_GRANULARITY_STEPS.find(
      ([maxSeconds]) => granularitySizeSeconds <= maxSeconds,
    )?.[1] ?? Granularity.ThirtyDay
  );
};
