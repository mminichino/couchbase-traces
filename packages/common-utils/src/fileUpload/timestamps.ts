import { isPlainDecimalString } from './csvParser';
import type { TimestampFormat } from './types';

const MONTHS = new Map<string, number>([
  ['jan', 0],
  ['feb', 1],
  ['mar', 2],
  ['apr', 3],
  ['may', 4],
  ['jun', 5],
  ['jul', 6],
  ['aug', 7],
  ['sep', 8],
  ['oct', 9],
  ['nov', 10],
  ['dec', 11],
]);

const TIMESTAMP_NAME_SCORE: readonly [RegExp, number][] = [
  [/^(@timestamp|timestamp|event_time|time)$/i, 100],
  [/^(ts|datetime|created_at|createdat|logged_at|log_time|date)$/i, 80],
  [/(timestamp|time|_at)$/i, 50],
];

function parseFixedOffsetMinutes(tz: string): number | null {
  const trimmed = tz.trim();
  if (/^(utc|z|gmt)$/i.test(trimmed)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
  if (!m) return null;
  const sign = m.at(1) === '-' ? -1 : 1;
  return sign * (Number(m.at(2)) * 60 + Number(m.at(3)));
}

function ianaOffsetMinutesAt(utcGuessMs: number, timeZone: string): number {
  const fixed = parseFixedOffsetMinutes(timeZone);
  if (fixed !== null) return fixed;
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    const parts = dtf.formatToParts(new Date(utcGuessMs));
    const map = new Map<string, number>();
    for (const p of parts) {
      if (p.type !== 'literal') map.set(p.type, Number(p.value));
    }
    const asUtc = Date.UTC(
      map.get('year') ?? 1970,
      (map.get('month') ?? 1) - 1,
      map.get('day') ?? 1,
      map.get('hour') ?? 0,
      map.get('minute') ?? 0,
      map.get('second') ?? 0,
    );
    const baseSec = Math.floor(utcGuessMs / 1000) * 1000;
    return Math.round((asUtc - baseSec) / 60_000);
  } catch {
    return 0;
  }
}

function localPartsToUtcMs(
  year: number,
  monthIdx: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
  timeZone: string,
): number {
  const naiveUtc = Date.UTC(year, monthIdx, day, hour, minute, second, ms);
  const firstOffset = ianaOffsetMinutesAt(naiveUtc, timeZone);
  const firstPass = naiveUtc - firstOffset * 60_000;
  const secondOffset = ianaOffsetMinutesAt(firstPass, timeZone);
  return naiveUtc - secondOffset * 60_000;
}

function fracToMs(frac: string | undefined): number {
  if (!frac) return 0;
  return Number(frac.slice(0, 3).padEnd(3, '0'));
}

function tryParseIsoTimestamp(
  str: string,
  defaultTz: string,
): ParsedTimestamp | null {
  if (str.length < 19 || str.charAt(4) !== '-' || str.charAt(7) !== '-') {
    return null;
  }
  const sep = str.charAt(10);
  if (sep !== 'T' && sep !== 't' && sep !== ' ') return null;
  if (str.charAt(13) !== ':' || str.charAt(16) !== ':') return null;

  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(5, 7));
  const day = Number(str.slice(8, 10));
  const hour = Number(str.slice(11, 13));
  const minute = Number(str.slice(14, 16));
  const second = Number(str.slice(17, 19));
  if (
    [year, month, day, hour, minute, second].some(n => !Number.isInteger(n)) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  let rest = str.slice(19);
  let ms = 0;
  if (rest.startsWith('.') || rest.startsWith(',')) {
    let dEnd = 1;
    while (dEnd < rest.length && /^\d$/.test(rest.charAt(dEnd))) {
      dEnd++;
    }
    if (dEnd === 1 || dEnd > 10) return null;
    ms = fracToMs(rest.slice(1, dEnd));
    rest = rest.slice(dEnd);
  }

  if (rest === '') {
    const epochMs = localPartsToUtcMs(
      year,
      month - 1,
      day,
      hour,
      minute,
      second,
      ms,
      defaultTz,
    );
    return {
      isoUtc: new Date(epochMs).toISOString(),
      epochMs,
      detectedFormat: 'iso8601',
    };
  }

  const offsetMin = parseFixedOffsetMinutes(rest);
  if (offsetMin === null) return null;
  const epochMs =
    Date.UTC(year, month - 1, day, hour, minute, second, ms) -
    offsetMin * 60_000;
  return {
    isoUtc: new Date(epochMs).toISOString(),
    epochMs,
    detectedFormat: 'iso8601',
  };
}

function tryParseClfTimestamp(
  str: string,
  defaultTz: string,
): ParsedTimestamp | null {
  if (str.length < 20 || str.charAt(2) !== '/' || str.charAt(6) !== '/') {
    return null;
  }
  if (
    str.charAt(11) !== ':' ||
    str.charAt(14) !== ':' ||
    str.charAt(17) !== ':'
  ) {
    return null;
  }
  const day = Number(str.slice(0, 2));
  const mon = MONTHS.get(str.slice(3, 6).toLowerCase());
  const year = Number(str.slice(7, 11));
  const hour = Number(str.slice(12, 14));
  const minute = Number(str.slice(15, 17));
  const second = Number(str.slice(18, 20));
  if (
    mon === undefined ||
    [day, year, hour, minute, second].some(n => !Number.isInteger(n))
  ) {
    return null;
  }
  const rest = str.slice(20).trim();
  const zone = rest || defaultTz;
  if (rest && parseFixedOffsetMinutes(rest) === null) return null;
  const epochMs = localPartsToUtcMs(
    year,
    mon,
    day,
    hour,
    minute,
    second,
    0,
    zone,
  );
  return {
    isoUtc: new Date(epochMs).toISOString(),
    epochMs,
    detectedFormat: 'clf',
  };
}

function tryParseSyslogBsdTimestamp(
  str: string,
  defaultTz: string,
  refYear: number,
): ParsedTimestamp | null {
  const tokens = str.trim().split(/\s+/);
  if (tokens.length < 3 || tokens.length > 4) return null;
  const mon = MONTHS.get((tokens.at(0) ?? '').toLowerCase());
  const day = Number(tokens.at(1));
  if (mon === undefined || !Number.isInteger(day) || day < 1 || day > 31) {
    return null;
  }
  const timePart = tokens.at(2) ?? '';
  if (
    timePart.length < 8 ||
    timePart.charAt(2) !== ':' ||
    timePart.charAt(5) !== ':'
  ) {
    return null;
  }
  const hour = Number(timePart.slice(0, 2));
  const minute = Number(timePart.slice(3, 5));
  const second = Number(timePart.slice(6, 8));
  if ([hour, minute, second].some(n => !Number.isInteger(n))) return null;
  let ms = 0;
  if (timePart.length > 8) {
    if (timePart.charAt(8) !== '.') return null;
    const frac = timePart.slice(9);
    if (!/^\d{1,6}$/.test(frac)) return null;
    ms = fracToMs(frac);
  }
  let year = refYear;
  if (tokens.length === 4) {
    const yToken = tokens.at(3) ?? '';
    if (!/^\d{4}$/.test(yToken)) return null;
    year = Number(yToken);
  }
  const epochMs = localPartsToUtcMs(
    year,
    mon,
    day,
    hour,
    minute,
    second,
    ms,
    defaultTz,
  );
  return {
    isoUtc: new Date(epochMs).toISOString(),
    epochMs,
    detectedFormat: 'syslog_bsd',
  };
}

export type ParsedTimestamp = {
  isoUtc: string;
  epochMs: number;
  detectedFormat: Exclude<TimestampFormat, 'auto'>;
};

export function parseTimestampValue(
  raw: unknown,
  opts?: {
    format?: TimestampFormat;
    timezone?: string;
    referenceYear?: number;
  },
): ParsedTimestamp | null {
  if (raw === null || raw === undefined) return null;
  const format = opts?.format ?? 'auto';
  const tz = opts?.timezone || 'UTC';
  const refYear = opts?.referenceYear ?? new Date().getUTCFullYear();

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return parseEpochNumber(raw, format);
  }

  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) return null;

  if (
    format === 'epoch_s' ||
    format === 'epoch_ms' ||
    format === 'epoch_us' ||
    format === 'epoch_ns'
  ) {
    if (!isPlainDecimalString(str)) return null;
    return parseEpochNumber(Number(str), format);
  }

  if (format === 'auto' && isPlainDecimalString(str)) {
    const n = Number(str);
    if (Number.isFinite(n) && Math.abs(n) >= 946684800) {
      return parseEpochNumber(n, 'auto');
    }
  }

  if (format === 'auto' || format === 'iso8601') {
    const iso = tryParseIsoTimestamp(str, tz);
    if (iso) return iso;
  }

  if (format === 'auto' || format === 'clf') {
    const clf = tryParseClfTimestamp(str, tz);
    if (clf) return clf;
  }

  if (format === 'auto' || format === 'syslog_bsd') {
    const bsd = tryParseSyslogBsdTimestamp(str, tz, refYear);
    if (bsd) return bsd;
  }

  if (format === 'auto' || format === 'rfc2822') {
    if (/[A-Za-z]{3}/.test(str) && /\d{4}/.test(str)) {
      const ms = Date.parse(str);
      if (!Number.isNaN(ms)) {
        return {
          isoUtc: new Date(ms).toISOString(),
          epochMs: ms,
          detectedFormat: 'rfc2822',
        };
      }
    }
  }

  return null;
}

function parseEpochNumber(
  num: number,
  format: TimestampFormat,
): ParsedTimestamp | null {
  let epochMs: number;
  let detected: Exclude<TimestampFormat, 'auto'>;
  if (format === 'epoch_s') {
    epochMs = Math.round(num * 1000);
    detected = 'epoch_s';
  } else if (format === 'epoch_ms') {
    epochMs = Math.round(num);
    detected = 'epoch_ms';
  } else if (format === 'epoch_us') {
    epochMs = Math.round(num / 1000);
    detected = 'epoch_us';
  } else if (format === 'epoch_ns') {
    epochMs = Math.round(num / 1_000_000);
    detected = 'epoch_ns';
  } else {
    const abs = Math.abs(num);
    if (abs >= 1e17) {
      epochMs = Math.round(num / 1_000_000);
      detected = 'epoch_ns';
    } else if (abs >= 1e14) {
      epochMs = Math.round(num / 1000);
      detected = 'epoch_us';
    } else if (abs >= 1e11) {
      epochMs = Math.round(num);
      detected = 'epoch_ms';
    } else {
      epochMs = Math.round(num * 1000);
      detected = 'epoch_s';
    }
  }
  if (epochMs < 0 || epochMs > 4102444800000) return null;
  return {
    isoUtc: new Date(epochMs).toISOString(),
    epochMs,
    detectedFormat: detected,
  };
}

export function detectTimestampFieldAndFormat(
  rows: readonly Record<string, unknown>[],
  fieldNames: readonly string[],
): { field: string | undefined; format: TimestampFormat } {
  let bestField: string | undefined;
  let bestFormat: TimestampFormat = 'auto';
  let bestScore = -1;

  const sampleMaps = rows.slice(0, 50).map(r => new Map(Object.entries(r)));

  for (const name of fieldNames) {
    let valid = 0;
    let nonEmpty = 0;
    const formatCounts = new Map<Exclude<TimestampFormat, 'auto'>, number>();

    for (const rowMap of sampleMaps) {
      const val = rowMap.get(name);
      if (val === null || val === undefined || val === '') continue;
      nonEmpty++;
      const parsed = parseTimestampValue(val);
      if (parsed) {
        valid++;
        formatCounts.set(
          parsed.detectedFormat,
          (formatCounts.get(parsed.detectedFormat) ?? 0) + 1,
        );
      }
    }
    if (nonEmpty === 0 || valid / nonEmpty < 0.8) continue;

    let nameBonus = 0;
    for (const [re, bonus] of TIMESTAMP_NAME_SCORE) {
      if (re.test(name)) {
        nameBonus = bonus;
        break;
      }
    }
    if (nameBonus === 0 && formatCounts.has('epoch_s')) continue;

    const score = (valid / nonEmpty) * 100 + nameBonus;
    if (score > bestScore) {
      bestScore = score;
      bestField = name;
      let topFmt: Exclude<TimestampFormat, 'auto'> = 'iso8601';
      let topCnt = 0;
      for (const [fmt, cnt] of formatCounts.entries()) {
        if (cnt > topCnt) {
          topFmt = fmt;
          topCnt = cnt;
        }
      }
      bestFormat = topFmt;
    }
  }

  return { field: bestField, format: bestFormat };
}
