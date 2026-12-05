import type { BuiltInLogPatternId, UploadRowError } from './types';

export type LogPatternSpec = {
  id: Exclude<BuiltInLogPatternId, 'json_line' | 'raw_line' | 'custom'>;
  label: string;
  defaultMultilineStart?: string;
  match: (text: string) => Record<string, string> | null;
};

function stripSyslogPriority(
  text: string,
): { pri?: string; rest: string } | null {
  if (!text.startsWith('<')) return { rest: text };
  const endPri = text.indexOf('>');
  if (endPri < 2 || endPri > 4) return null;
  const p = text.slice(1, endPri);
  if (!/^\d{1,3}$/.test(p)) return null;
  return { pri: p, rest: text.slice(endPri + 1) };
}

function matchRfc5424(text: string): Record<string, string> | null {
  const priStripped = stripSyslogPriority(text);
  if (!priStripped) return null;
  const { pri, rest } = priStripped;
  const headMatch = /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+/.exec(
    rest,
  );
  if (!headMatch) return null;
  const version = headMatch.at(1) ?? '';
  const timestamp = headMatch.at(2) ?? '';
  if (
    timestamp !== '-' &&
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(timestamp)
  ) {
    return null;
  }
  let tail = rest.slice(headMatch[0].length);
  let structured = '-';
  if (tail.startsWith('-')) {
    tail = tail.slice(1).trimStart();
  } else if (tail.startsWith('[')) {
    let depth = 0;
    let i = 0;
    while (i < tail.length) {
      const ch = tail.charAt(i);
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (
          depth === 0 &&
          (i + 1 >= tail.length || tail.charAt(i + 1) !== '[')
        ) {
          i++;
          break;
        }
      }
      i++;
    }
    structured = tail.slice(0, i);
    tail = tail.slice(i).trimStart();
  } else {
    return null;
  }
  const out = new Map<string, string>();
  if (pri) out.set('pri', pri);
  out.set('version', version);
  if (timestamp !== '-') out.set('timestamp', timestamp);
  out.set('host', headMatch.at(3) ?? '');
  out.set('app', headMatch.at(4) ?? '');
  if (headMatch.at(5) !== '-') out.set('procid', headMatch.at(5) ?? '');
  if (headMatch.at(6) !== '-') out.set('msgid', headMatch.at(6) ?? '');
  if (structured !== '-') out.set('structured', structured);
  out.set('message', tail);
  return Object.fromEntries(out);
}

function matchRfc3164(text: string): Record<string, string> | null {
  const priStripped = stripSyslogPriority(text);
  if (!priStripped) return null;
  const { pri, rest } = priStripped;
  const monMatch = /^([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{2}:\d{2}:\d{2})\s+/.exec(
    rest,
  );
  if (!monMatch) return null;
  let ts = `${monMatch.at(1)} ${monMatch.at(2)} ${monMatch.at(3)}`;
  let afterTs = rest.slice(monMatch[0].length);
  const yearPrefix = /^(\d{4})\s+/.exec(afterTs);
  if (yearPrefix) {
    ts += ` ${yearPrefix.at(1)}`;
    afterTs = afterTs.slice(yearPrefix[0].length);
  }
  const spIdx = afterTs.indexOf(' ');
  const colonIdx = afterTs.indexOf(':');
  if (spIdx <= 0 || colonIdx <= spIdx) return null;
  const host = afterTs.slice(0, spIdx);
  const tagRaw = afterTs.slice(spIdx + 1, colonIdx).trim();
  if (!tagRaw || tagRaw.includes(' ')) return null;
  const message = afterTs.slice(colonIdx + 1).trimStart();

  let app = tagRaw;
  let pid: string | undefined;
  if (tagRaw.endsWith(']')) {
    const lb = tagRaw.indexOf('[');
    if (lb > 0) {
      const pidCandidate = tagRaw.slice(lb + 1, -1);
      if (/^\d+$/.test(pidCandidate)) {
        app = tagRaw.slice(0, lb);
        pid = pidCandidate;
      }
    }
  }
  const out = new Map<string, string>([
    ['timestamp', ts],
    ['host', host],
    ['app', app],
    ['message', message],
  ]);
  if (pri) out.set('pri', pri);
  if (pid) out.set('pid', pid);
  return Object.fromEntries(out);
}

function matchClfCombined(text: string): Record<string, string> | null {
  const lb = text.indexOf('[');
  const rb = lb > 0 ? text.indexOf(']', lb + 1) : -1;
  if (lb <= 0 || rb <= lb) return null;
  const preTokens = text.slice(0, lb).trim().split(/\s+/);
  if (preTokens.length !== 3) return null;
  const timestamp = text.slice(lb + 1, rb);
  const afterTs = text.slice(rb + 1).trimStart();
  if (!afterTs.startsWith('"')) return null;
  const endReq = afterTs.indexOf('"', 1);
  if (endReq < 2) return null;
  const reqParts = afterTs.slice(1, endReq).split(' ');
  if (reqParts.length < 2) return null;
  const afterReq = afterTs.slice(endReq + 1).trimStart();
  const statusMatch = /^(\d{3})\s+(\d+|-)/.exec(afterReq);
  if (!statusMatch) return null;

  const out = new Map<string, string>([
    ['client_ip', preTokens.at(0) ?? ''],
    ['timestamp', timestamp],
    ['method', reqParts.at(0) ?? ''],
    ['path', reqParts.at(1) ?? ''],
    ['status', statusMatch.at(1) ?? ''],
  ]);
  if (preTokens.at(1) && preTokens.at(1) !== '-') {
    out.set('ident', preTokens.at(1)!);
  }
  if (preTokens.at(2) && preTokens.at(2) !== '-') {
    out.set('auth_user', preTokens.at(2)!);
  }
  if (reqParts.at(2)) out.set('protocol', reqParts.at(2)!);
  if (statusMatch.at(2) && statusMatch.at(2) !== '-') {
    out.set('bytes', statusMatch.at(2)!);
  }
  const tail = afterReq.slice(statusMatch[0].length).trimStart();
  if (tail.startsWith('"')) {
    const rEnd = tail.indexOf('"', 1);
    if (rEnd >= 1) {
      const referer = tail.slice(1, rEnd);
      if (referer && referer !== '-') out.set('referer', referer);
      const uaTail = tail.slice(rEnd + 1).trimStart();
      if (uaTail.startsWith('"')) {
        const uEnd = uaTail.indexOf('"', 1);
        if (uEnd >= 1) {
          const ua = uaTail.slice(1, uEnd);
          if (ua && ua !== '-') out.set('user_agent', ua);
        }
      }
    }
  }
  out.set('message', text);
  return Object.fromEntries(out);
}

function extractLeadingIsoTimestamp(
  text: string,
): { timestamp: string; rest: string } | null {
  let s = text;
  if (s.startsWith('[')) s = s.slice(1);
  if (s.length < 19 || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(s)) {
    return null;
  }
  let end = 19;
  if (s.charAt(end) === '.' || s.charAt(end) === ',') {
    end++;
    while (end < s.length && /^\d$/.test(s.charAt(end))) end++;
  }
  if (s.charAt(end) === 'Z' || s.charAt(end) === 'z') {
    end++;
  } else if (s.charAt(end) === '+' || s.charAt(end) === '-') {
    const tzPart = s.slice(end);
    const tzMatch = /^[+-]\d{2}:?\d{2}/.exec(tzPart);
    if (tzMatch) end += tzMatch[0].length;
  }
  const timestamp = s.slice(0, end);
  let rest = s.slice(end);
  if (rest.startsWith(']')) rest = rest.slice(1);
  if (rest.length > 0 && !/^\s/.test(rest)) return null;
  return { timestamp, rest: rest.trimStart() };
}

function matchIsoLevelLog(text: string): Record<string, string> | null {
  const lead = extractLeadingIsoTimestamp(text);
  if (!lead) return null;
  let rest = lead.rest;
  const sevMatch =
    /^\[?(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|SEVERE)\]?\s+/i.exec(
      rest,
    );
  if (!sevMatch) return null;
  const severity = sevMatch.at(1) ?? 'INFO';
  rest = rest.slice(sevMatch[0].length);

  let thread: string | undefined;
  if (rest.startsWith('[')) {
    const rb = rest.indexOf(']');
    if (rb > 1) {
      thread = rest.slice(1, rb);
      rest = rest.slice(rb + 1).trimStart();
    }
  }

  let logger: string | undefined;
  const loggerMatch = /^([A-Za-z0-9_.$]+)\s*[-:]\s+/.exec(rest);
  if (loggerMatch) {
    logger = loggerMatch.at(1);
    rest = rest.slice(loggerMatch[0].length);
  }

  const out = new Map<string, string>([
    ['timestamp', lead.timestamp],
    ['severity', severity],
    ['message', rest],
  ]);
  if (thread) out.set('thread', thread);
  if (logger) out.set('logger', logger);
  return Object.fromEntries(out);
}

function matchPlainTimestampPrefix(
  text: string,
): Record<string, string> | null {
  const lead = extractLeadingIsoTimestamp(text);
  if (!lead || !lead.rest) return null;
  return {
    timestamp: lead.timestamp,
    message: lead.rest,
  };
}

export const BUILT_IN_LOG_PATTERNS: readonly LogPatternSpec[] = [
  {
    id: 'rfc5424_syslog',
    label: 'RFC 5424 Syslog',
    defaultMultilineStart: '^<\\d{1,3}>\\d+\\s+\\d{4}-\\d{2}-\\d{2}T',
    match: matchRfc5424,
  },
  {
    id: 'rfc3164_syslog',
    label: 'RFC 3164 BSD Syslog',
    defaultMultilineStart:
      '^(?:<\\d{1,3}>)?[A-Z][a-z]{2}\\s+\\d{1,2}\\s+\\d{2}:\\d{2}:\\d{2}',
    match: matchRfc3164,
  },
  {
    id: 'clf_combined',
    label: 'Web Access Log (Common / Combined)',
    defaultMultilineStart: '^\\S+\\s+\\S+\\s+\\S+\\s+\\[',
    match: matchClfCombined,
  },
  {
    id: 'iso_level_log',
    label: 'ISO 8601 + Severity + Logger / Thread',
    defaultMultilineStart: '^\\[?\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}',
    match: matchIsoLevelLog,
  },
  {
    id: 'plain_timestamp_prefix',
    label: 'Timestamp Prefix + Message',
    defaultMultilineStart: '^\\[?\\d{4}-\\d{2}-\\d{2}[T ]\\d{2}:\\d{2}:\\d{2}',
    match: matchPlainTimestampPrefix,
  },
];

const SEVERITY_TOKEN_RE =
  /\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|SEVERE)\b/i;

export function normalizeSeverityToken(raw: string | undefined): string {
  if (!raw) return 'INFO';
  const upper = raw.trim().toUpperCase();
  if (upper === 'WARNING') return 'WARN';
  if (upper === 'CRITICAL' || upper === 'SEVERE') return 'FATAL';
  return upper;
}

function hasNestedQuantifiers(pattern: string): boolean {
  let groupHasQuantifier = false;
  let inGroup = false;
  let escaped = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '(') {
      inGroup = true;
      groupHasQuantifier = false;
    } else if (ch === ')') {
      const next = pattern.charAt(i + 1);
      if (inGroup && groupHasQuantifier && (next === '+' || next === '*')) {
        return true;
      }
      inGroup = false;
    } else if (inGroup && (ch === '+' || ch === '*')) {
      groupHasQuantifier = true;
    }
  }
  return false;
}

export function compileSafeUserRegex(pattern: string, label: string): RegExp {
  if (pattern.length > 1024) {
    throw new Error(`${label} exceeds maximum length of 1024 characters`);
  }
  if (hasNestedQuantifiers(pattern)) {
    throw new Error(
      `${label} contains nested quantifiers that risk catastrophic backtracking`,
    );
  }
  try {
    // Validated user-supplied regex bounded to 1024 chars and checked against nested quantifiers.
    return new RegExp(pattern);
  } catch (err) {
    throw new Error(
      `Invalid ${label}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function isLikelyContinuationLine(line: string): boolean {
  if (line.startsWith('\t') || line.startsWith('  ')) return true;
  if (line.startsWith('Caused by:') || line.startsWith('Traceback'))
    return true;
  return false;
}

export function detectLogPattern(lines: readonly string[]): {
  patternId: BuiltInLogPatternId;
  label: string;
  multilineStartPattern?: string;
} {
  const nonEmpty = lines.filter(l => l.trim().length > 0).slice(0, 100);
  if (nonEmpty.length === 0) {
    return { patternId: 'raw_line', label: 'Plain text lines' };
  }

  let jsonMatches = 0;
  for (const line of nonEmpty) {
    const t = line.trim();
    if (t.startsWith('{') && t.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(t);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          jsonMatches++;
        }
      } catch {
        // ignore
      }
    }
  }
  if (jsonMatches / nonEmpty.length >= 0.7) {
    return { patternId: 'json_line', label: 'JSON per line' };
  }

  const indentedOrStackCount = nonEmpty.filter(isLikelyContinuationLine).length;
  const candidateLines =
    indentedOrStackCount > 0
      ? nonEmpty.filter(l => !isLikelyContinuationLine(l))
      : nonEmpty;
  const evalSet = candidateLines.length > 0 ? candidateLines : nonEmpty;

  let bestSpec: LogPatternSpec | undefined;
  let bestRatio = 0;

  for (const spec of BUILT_IN_LOG_PATTERNS) {
    let matches = 0;
    for (const line of evalSet) {
      if (spec.match(line) !== null) matches++;
    }
    const ratio = matches / evalSet.length;
    if (ratio >= 0.6 && ratio > bestRatio) {
      bestRatio = ratio;
      bestSpec = spec;
    }
  }

  if (bestSpec) {
    return {
      patternId: bestSpec.id,
      label: bestSpec.label,
      multilineStartPattern:
        indentedOrStackCount > 0 ? bestSpec.defaultMultilineStart : undefined,
    };
  }

  return { patternId: 'raw_line', label: 'Plain text lines' };
}

export class StreamingLogParser {
  private readonly patternId: BuiltInLogPatternId;
  private readonly customRegex: RegExp | null;
  private readonly builtInSpec: LogPatternSpec | null;
  private readonly multilineStartRegex: RegExp | null;
  private lineBuffer: string;
  private currentLine: number;
  private pendingEntry: { startLine: number; text: string } | null;
  private sawFirstChunk: boolean;

  constructor(opts: {
    patternId: BuiltInLogPatternId;
    customPattern?: string;
    multilineStartPattern?: string;
  }) {
    this.patternId = opts.patternId;
    this.customRegex =
      opts.patternId === 'custom' && opts.customPattern
        ? compileSafeUserRegex(opts.customPattern, 'custom log pattern')
        : null;
    this.builtInSpec =
      BUILT_IN_LOG_PATTERNS.find(p => p.id === opts.patternId) ?? null;
    this.multilineStartRegex = opts.multilineStartPattern
      ? compileSafeUserRegex(
          opts.multilineStartPattern,
          'multiline start regex',
        )
      : null;
    this.lineBuffer = '';
    this.currentLine = 1;
    this.pendingEntry = null;
    this.sawFirstChunk = false;
  }

  push(chunk: string): {
    items: { line: number; record: Record<string, unknown> }[];
    errors: UploadRowError[];
  } {
    let text = chunk;
    if (!this.sawFirstChunk) {
      this.sawFirstChunk = true;
      if (text.startsWith('\uFEFF')) text = text.slice(1);
    }
    this.lineBuffer += text;

    const items: { line: number; record: Record<string, unknown> }[] = [];
    const errors: UploadRowError[] = [];

    let idx = this.lineBuffer.indexOf('\n');
    while (idx !== -1) {
      const rawLine = this.lineBuffer.slice(0, idx).replace(/\r$/, '');
      this.lineBuffer = this.lineBuffer.slice(idx + 1);
      const lineNum = this.currentLine++;
      this.consumeLine(rawLine, lineNum, items, errors);
      idx = this.lineBuffer.indexOf('\n');
    }

    return { items, errors };
  }

  finish(): {
    items: { line: number; record: Record<string, unknown> }[];
    errors: UploadRowError[];
  } {
    const items: { line: number; record: Record<string, unknown> }[] = [];
    const errors: UploadRowError[] = [];
    const trailing = this.lineBuffer.replace(/\r$/, '');
    this.lineBuffer = '';
    if (trailing.length > 0) {
      this.consumeLine(trailing, this.currentLine++, items, errors);
    }
    if (this.pendingEntry) {
      this.parseEvent(
        this.pendingEntry.text,
        this.pendingEntry.startLine,
        items,
        errors,
      );
      this.pendingEntry = null;
    }
    return { items, errors };
  }

  private consumeLine(
    rawLine: string,
    lineNum: number,
    items: { line: number; record: Record<string, unknown> }[],
    errors: UploadRowError[],
  ): void {
    if (!this.multilineStartRegex) {
      if (rawLine.trim().length === 0) return;
      this.parseEvent(rawLine, lineNum, items, errors);
      return;
    }

    if (this.multilineStartRegex.test(rawLine)) {
      if (this.pendingEntry) {
        this.parseEvent(
          this.pendingEntry.text,
          this.pendingEntry.startLine,
          items,
          errors,
        );
      }
      this.pendingEntry = { startLine: lineNum, text: rawLine };
    } else if (this.pendingEntry) {
      this.pendingEntry.text += `\n${rawLine}`;
    } else if (rawLine.trim().length > 0) {
      this.pendingEntry = { startLine: lineNum, text: rawLine };
    }
  }

  private parseEvent(
    eventText: string,
    lineNum: number,
    items: { line: number; record: Record<string, unknown> }[],
    errors: UploadRowError[],
  ): void {
    if (this.patternId === 'json_line') {
      try {
        const parsed: unknown = JSON.parse(eventText.trim());
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          items.push({
            line: lineNum,
            record: Object.fromEntries(Object.entries(parsed)),
          });
          return;
        }
      } catch (err) {
        errors.push({
          line: lineNum,
          message:
            err instanceof Error ? err.message : 'Invalid JSON log event',
          raw: eventText.slice(0, 512),
        });
        return;
      }
    }

    if (this.customRegex) {
      const m = this.customRegex.exec(eventText);
      if (!m) {
        errors.push({
          line: lineNum,
          message: 'Line did not match custom pattern',
          raw: eventText.slice(0, 512),
        });
        return;
      }
      const groupMap = new Map<string, unknown>();
      if (m.groups) {
        for (const [k, v] of Object.entries(m.groups)) {
          if (v !== undefined && v !== '-') {
            groupMap.set(k, v);
          }
        }
      }
      finalizeLogFields(groupMap, eventText);
      items.push({ line: lineNum, record: Object.fromEntries(groupMap) });
      return;
    }

    if (this.builtInSpec) {
      const matched = this.builtInSpec.match(eventText);
      if (!matched) {
        items.push({ line: lineNum, record: fallbackLogRecord(eventText) });
        return;
      }
      const groupMap = new Map<string, unknown>(Object.entries(matched));
      finalizeLogFields(groupMap, eventText);
      items.push({ line: lineNum, record: Object.fromEntries(groupMap) });
      return;
    }

    items.push({ line: lineNum, record: fallbackLogRecord(eventText) });
  }
}

function finalizeLogFields(
  groupMap: Map<string, unknown>,
  eventText: string,
): void {
  const sevRaw = groupMap.get('severity');
  const msgRaw = groupMap.get('message');
  if (!sevRaw && typeof msgRaw === 'string') {
    const sev = SEVERITY_TOKEN_RE.exec(msgRaw);
    if (sev) groupMap.set('severity', normalizeSeverityToken(sev.at(1)));
  } else if (typeof sevRaw === 'string') {
    groupMap.set('severity', normalizeSeverityToken(sevRaw));
  }
  if (!groupMap.get('message')) {
    groupMap.set('message', eventText);
  }
}

function fallbackLogRecord(eventText: string): Record<string, unknown> {
  const sev = SEVERITY_TOKEN_RE.exec(eventText);
  return {
    message: eventText,
    ...(sev ? { severity: normalizeSeverityToken(sev.at(1)) } : {}),
  };
}
