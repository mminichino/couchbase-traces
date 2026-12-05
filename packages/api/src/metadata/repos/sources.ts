import {
  slugifySourceAlias,
  SOURCE_ALIAS_REGEX,
  SourceKind,
} from '@couchbase-traces/common-utils/dist/types';

import { ValidationError } from '@/metadata/errors';
import { type Id, isValidId, newId } from '@/metadata/ids';
import {
  getDoc,
  mutateDoc,
  parseRows,
  type RepoDeps,
} from '@/metadata/repos/docs';
import { iso, toDate } from '@/metadata/schemas/common';
import {
  SOURCE_FIELDS,
  type SourceDoc,
  SourceDocSchema,
  type SourceDocument,
  type SourceInput,
} from '@/metadata/schemas/source';
import { claimUnique, releaseUnique, resolveUnique } from '@/metadata/unique';

const MAX_QUERY_SETTINGS = 10;

function toSource(id: Id, d: SourceDoc): SourceDocument {
  // Stored bodies are shaped by sanitizeSource on write, so the passthrough
  // fields are the kind's own; the union cannot be proven from the envelope.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return {
    ...d,
    _id: id,
    id,
    createdAt: toDate(d.createdAt),
    updatedAt: toDate(d.updatedAt),
  } as SourceDocument;
}

function checkQuerySettings(value: unknown): void {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > MAX_QUERY_SETTINGS) {
    throw new ValidationError(
      `querySettings exceeds the limit of ${MAX_QUERY_SETTINGS}`,
    );
  }
  for (const entry of value) {
    const { setting, value: v } = entry ?? {};
    if (
      typeof setting !== 'string' ||
      !setting ||
      typeof v !== 'string' ||
      !v
    ) {
      throw new ValidationError('querySettings needs a setting and a value');
    }
  }
}

/**
 * The per-kind field whitelist Mongoose's discriminators enforced (strict
 * mode), plus the setters and validators of the old schema: `''` clears
 * `minAutoGranularity`, `querySettings` holds at most 10 pairs, and `team`
 * and `connection` must be ids.
 */
function sanitizeSource(team: Id, input: SourceInput): Record<string, unknown> {
  const kind = input.kind;
  const allowed = SOURCE_FIELDS[kind];
  if (!allowed) throw new ValidationError(`${kind} is not a valid SourceKind`);
  const body: Record<string, unknown> = Object.fromEntries(
    Object.entries(input).filter(
      ([field, value]) =>
        allowed.has(field) &&
        value !== undefined &&
        // '' clears minAutoGranularity (the old schema's setter).
        !(field === 'minAutoGranularity' && value === ''),
    ),
  );
  checkQuerySettings(body.querySettings);
  if (body.alias !== undefined) {
    if (body.alias === '') {
      delete body.alias;
    } else if (
      typeof body.alias !== 'string' ||
      !SOURCE_ALIAS_REGEX.test(body.alias)
    ) {
      throw new ValidationError(
        'Invalid source alias: must match /^[a-z0-9][a-z0-9._-]{0,127}$/',
      );
    }
  }
  const connection = body.connection;
  if (!isValidId(connection)) {
    throw new ValidationError(
      'Invalid source data: connection must be a valid id',
    );
  }
  // Mongoose gave array paths an empty default, and clients read them as such.
  const arrayDefaults: Record<string, unknown[]> = { querySettings: [] };
  if (kind === SourceKind.Log || kind === SourceKind.Trace) {
    arrayDefaults.highlightedTraceAttributeExpressions = [];
    arrayDefaults.highlightedRowAttributeExpressions = [];
  }
  return {
    disabled: false,
    ...arrayDefaults,
    ...body,
    kind,
    team,
    connection: connection.toLowerCase(),
  };
}

/**
 * `sources/<id>`, every kind in one collection. Replaces the Mongoose
 * discriminator models; `kind` is the discriminator and the kind-specific
 * fields ride along in the same document.
 */
export class SourceRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  async create(team: Id, input: SourceInput): Promise<SourceDocument> {
    const id = newId(this.now());
    const at = iso(this.now());
    const sanitized = sanitizeSource(team, input);
    const alias =
      typeof sanitized.alias === 'string' ? sanitized.alias : undefined;
    const doc = SourceDocSchema.parse({
      ...sanitized,
      createdAt: at,
      updatedAt: at,
    });
    if (alias) {
      await claimUnique(this.kv, 'source_alias', [team, alias], id, {
        now: this.now,
        ownerExists: async owner =>
          (await this.kv.get('sources', owner)) !== null,
      });
    }
    try {
      await this.kv.insert('sources', id, doc);
    } catch (err) {
      if (alias) {
        await releaseUnique(this.kv, 'source_alias', [team, alias], id);
      }
      throw err;
    }
    return toSource(id, doc);
  }

  /** Null for a malformed id, a missing source, or another team's source. */
  async get(team: Id, rawId: Id): Promise<SourceDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    const doc = await getDoc(this.kv, SourceDocSchema, 'sources', id);
    return doc?.team === team ? toSource(id, doc) : null;
  }

  async getByAlias(team: Id, alias: string): Promise<SourceDocument | null> {
    const normalized = alias.trim().toLowerCase();
    if (!SOURCE_ALIAS_REGEX.test(normalized)) return null;
    const ownerId = await resolveUnique(this.kv, 'source_alias', [
      team,
      normalized,
    ]);
    if (ownerId) {
      const found = await this.get(team, ownerId);
      if (
        found &&
        (found.alias ?? slugifySourceAlias(found.name)) === normalized
      ) {
        return found;
      }
    }
    const all = await this.list(team);
    const exactAlias = all.find(s => s.alias === normalized);
    if (exactAlias) return exactAlias;
    const slugMatches = all.filter(
      s => !s.alias && slugifySourceAlias(s.name) === normalized,
    );
    return slugMatches.length === 1 ? slugMatches[0]! : null;
  }

  async list(team: Id): Promise<SourceDocument[]> {
    const rows = await this.deps.find.find<unknown>('sources', {
      where: { team },
    });
    return parseRows(SourceDocSchema, 'sources', rows, toSource).sort((a, b) =>
      a._id < b._id ? -1 : 1,
    );
  }

  async count(team: Id): Promise<number> {
    return this.deps.find.count('sources', { where: { team } });
  }

  async listByConnection(
    team: Id,
    connectionId: Id,
  ): Promise<SourceDocument[]> {
    const rows = await this.deps.find.find<unknown>('sources', {
      where: { team, connection: connectionId.toLowerCase() },
    });
    return parseRows(SourceDocSchema, 'sources', rows, toSource).sort((a, b) =>
      a._id < b._id ? -1 : 1,
    );
  }

  /**
   * Swaps the whole document, kind included (`findOneAndReplace`), keeping
   * `_id`, `team`, and `createdAt`. Null when absent or another team's.
   */
  async replace(
    team: Id,
    rawId: Id,
    input: SourceInput,
  ): Promise<SourceDocument | null> {
    if (!isValidId(rawId)) return null;
    const id = rawId.toLowerCase();
    // Validate before the CAS loop so a bad input never costs a read.
    const sanitized = sanitizeSource(team, input);
    const nextAlias =
      typeof sanitized.alias === 'string' ? sanitized.alias : undefined;
    const existing = await this.get(team, id);
    if (!existing) return null;
    const prevAlias = existing.alias;
    if (nextAlias && nextAlias !== prevAlias) {
      await claimUnique(this.kv, 'source_alias', [team, nextAlias], id, {
        now: this.now,
        ownerExists: async owner =>
          (await this.kv.get('sources', owner)) !== null,
      });
    }
    const result = await mutateDoc(
      this.kv,
      SourceDocSchema,
      'sources',
      id,
      cur => {
        if (cur.team !== team) return null;
        return SourceDocSchema.parse({
          ...sanitized,
          createdAt: cur.createdAt,
          updatedAt: iso(this.now()),
        });
      },
    );
    if (prevAlias && prevAlias !== nextAlias) {
      await releaseUnique(this.kv, 'source_alias', [team, prevAlias], id);
    }
    // `after === before` is mutateDoc's "skipped" answer: another team's.
    return result && result.after !== result.before
      ? toSource(id, result.after)
      : null;
  }

  /** The deleted source, or null when it is absent or another team's. */
  async delete(team: Id, id: Id): Promise<SourceDocument | null> {
    const cur = await this.get(team, id);
    if (!cur) return null;
    const removed = await this.kv.remove('sources', cur._id);
    if (removed && cur.alias) {
      await releaseUnique(this.kv, 'source_alias', [team, cur.alias], cur._id);
    }
    return removed ? cur : null;
  }
}
