import { isRecord } from '@couchbase-traces/common-utils/dist/couchbase/cluster';
import { LookupInSpec, MutateInSpec, StoreSemantics } from 'couchbase';

type StoredEntry = {
  body: Record<string, unknown>;
  xattrs: Record<string, unknown>;
  casCounter: number;
};

/**
 * Deterministic in-memory stand-in for Couchbase KV Collection + Cluster SQL++
 * so the wire-contract corpus can run in unit tests without external services.
 */
export function createMemoryCouchbaseCollection() {
  const docs = new Map<string, StoredEntry>();
  let globalCas = 1000;

  const makeNotFound = () =>
    Object.assign(new Error('document not found'), {
      name: 'DocumentNotFoundError',
    });
  const makeExists = () =>
    Object.assign(new Error('document exists'), {
      name: 'DocumentExistsError',
    });
  const makeCasMismatch = () =>
    Object.assign(new Error('cas mismatch'), {
      name: 'CasMismatchError',
    });

  const collection = {
    docs,
    async lookupIn(id: string, specs: ReturnType<typeof LookupInSpec.get>[]) {
      const entry = docs.get(id);
      if (!entry) throw makeNotFound();
      const content = specs.map(spec => {
        const pathVal = isRecord(spec) ? Reflect.get(spec, '_path') : '';
        if (pathVal === 'cbt.v') {
          if (!('cbt.v' in entry.xattrs)) {
            return { error: new Error('PathNotFound'), value: undefined };
          }
          return { error: null, value: entry.xattrs['cbt.v'] };
        }
        return { error: null, value: structuredClone(entry.body) };
      });
      return {
        cas: String(entry.casCounter),
        content,
      };
    },

    async mutateIn(
      id: string,
      specs: ReturnType<typeof MutateInSpec.upsert>[],
      options?: {
        storeSemantics?: StoreSemantics;
        cas?: unknown;
      },
    ) {
      const existing = docs.get(id);
      const sem = options?.storeSemantics ?? StoreSemantics.Replace;
      if (sem === StoreSemantics.Insert && existing) {
        throw makeExists();
      }
      if (sem === StoreSemantics.Replace && !existing) {
        throw makeNotFound();
      }
      if (
        options?.cas !== undefined &&
        existing &&
        String(existing.casCounter) !== String(options.cas)
      ) {
        throw makeCasMismatch();
      }

      const nextXattrs = structuredClone(existing?.xattrs ?? {});
      let nextBody = structuredClone(existing?.body ?? {});
      const results: unknown[] = [];

      for (const spec of specs) {
        const pathVal = isRecord(spec) ? Reflect.get(spec, '_path') : '';
        const rawSpecData = isRecord(spec)
          ? Reflect.get(spec, '_data')
          : undefined;
        const parsedData: unknown =
          typeof rawSpecData === 'string'
            ? (JSON.parse(rawSpecData) as unknown)
            : rawSpecData;
        if (pathVal === 'cbt.v') {
          const prevVal = nextXattrs['cbt.v'];
          const prev = typeof prevVal === 'number' ? prevVal : 0;
          if (sem === StoreSemantics.Insert) {
            nextXattrs['cbt.v'] = 1;
          } else if (typeof parsedData === 'number' && parsedData > 1) {
            nextXattrs['cbt.v'] = parsedData;
          } else {
            nextXattrs['cbt.v'] = prev + 1;
          }
          results.push(nextXattrs['cbt.v']);
        } else if (pathVal === '') {
          nextBody = structuredClone(isRecord(parsedData) ? parsedData : {});
          results.push(undefined);
        }
      }

      const nextCas = ++globalCas;
      docs.set(id, {
        body: nextBody,
        xattrs: nextXattrs,
        casCounter: nextCas,
      });
      const content = results.map(value => ({ value }));
      return {
        cas: String(nextCas),
        content,
      };
    },

    async remove(id: string, options?: { cas?: unknown }) {
      const existing = docs.get(id);
      if (!existing) throw makeNotFound();
      if (
        options?.cas !== undefined &&
        String(existing.casCounter) !== String(options.cas)
      ) {
        throw makeCasMismatch();
      }
      docs.delete(id);
      return { cas: String(++globalCas) };
    },
  };

  const createdCollections: string[] = [];

  const matchesDocFilters = (
    docBody: Record<string, unknown>,
    sql: string,
    params: Record<string, unknown>,
  ): boolean => {
    for (const [k, v] of Object.entries(params)) {
      if (k.startsWith('__')) continue;
      if (typeof v === 'string') {
        if (!Object.values(docBody).includes(v)) return false;
      }
    }
    const literalMatch =
      /`ServiceName`\s*=\s*'([^']+)'/.exec(sql) ??
      /\bServiceName\s*=\s*'([^']+)'/.exec(sql);
    if (literalMatch && docBody.ServiceName !== literalMatch[1]) {
      return false;
    }
    return true;
  };

  /** Scan consistency of every id-paging query, in call order (H4). */
  const pageScanConsistency: unknown[] = [];

  const cluster = {
    createdCollections,
    pageScanConsistency,
    async query(
      sql: string,
      opts?: {
        parameters?: Record<string, unknown>;
        scanConsistency?: unknown;
      },
    ) {
      const params = opts?.parameters ?? {};
      // Catalog reads used by upload provisioning. Created collections are
      // visible immediately and every index is online with no primary index.
      if (sql.includes('FROM system:keyspaces')) {
        const visible = createdCollections.some(
          entry => entry.split('.', 2)[1] === params.collection,
        );
        return { rows: [visible ? 1 : 0] };
      }
      if (sql.includes('FROM system:indexes')) {
        return { rows: [sql.includes('is_primary') ? 0 : 'online'] };
      }
      if (sql.startsWith('CREATE ') || sql.startsWith('DROP ')) {
        return { rows: [] };
      }
      if (sql.startsWith('SELECT RAW COUNT(1)')) {
        const hasWhere = sql.includes(' WHERE ');
        if (
          !hasWhere ||
          (sql.includes('WHERE (TRUE)') && !sql.includes('AND'))
        ) {
          return { rows: [docs.size] };
        }
        let n = 0;
        for (const entry of docs.values()) {
          if (matchesDocFilters(entry.body, sql, params)) n++;
        }
        return { rows: [n] };
      }
      if (sql.includes('USE KEYS $__rls_keys')) {
        const candidateKeys = Array.isArray(params.__rls_keys)
          ? params.__rls_keys.filter((x): x is string => typeof x === 'string')
          : [];
        const allowed = candidateKeys.filter(k => {
          const entry = docs.get(k);
          return entry ? matchesDocFilters(entry.body, sql, params) : false;
        });
        return { rows: allowed };
      }
      if (sql.startsWith('SELECT RAW META')) {
        pageScanConsistency.push(opts?.scanConsistency);
        const afterId = String(params.__after_id ?? '');
        const limit = Number(params.__batch_limit ?? 500);
        const keys = Array.from(docs.keys())
          .filter(k => k > afterId)
          .sort()
          .filter(k => {
            const d = docs.get(k)?.body ?? {};
            return matchesDocFilters(d, sql, params);
          });
        return { rows: keys.slice(0, limit) };
      }
      return { rows: [] };
    },
    bucket: () => ({
      collections: () => ({
        async createCollection(spec: { name: string; scopeName: string }) {
          createdCollections.push(`${spec.scopeName}.${spec.name}`);
        },
        async getAllScopes() {
          const extra = createdCollections.map(entry => {
            const [, name] = entry.split('.', 2);
            return { name: name ?? entry };
          });
          return [
            {
              name: 'default',
              collections: [
                { name: 'otel_logs' },
                { name: 'otel_traces' },
                ...extra,
              ],
            },
          ];
        },
      }),
      scope: () => ({
        collection: () => collection,
      }),
    }),
  };

  return { collection, cluster };
}
