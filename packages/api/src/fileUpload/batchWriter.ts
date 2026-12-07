import {
  type ParsedRecordItem,
  sanitizeHeaderNames,
  StreamingCsvParser,
  StreamingJsonArrayParser,
  StreamingLogParser,
  StreamingNdjsonParser,
  type UploadMapping,
  type UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { ConcurrencyPool } from '@couchbase-traces/common-utils/dist/ingest/writer';
import { MutateInSpec, StoreSemantics } from 'couchbase';

import {
  leaseSourceCollection,
  refreshKeyspaceIfRequested,
} from '@/dataApi/targetLeases';
import { prepareDocumentForWrite } from '@/dataApi/timestampAndRls';
import type { SourceDocument } from '@/metadata/schemas/source';
import type { UploadJobDocument } from '@/metadata/schemas/uploadJob';

import { getUploadConfig } from './config';

export type PreparedUploadDoc = {
  id: string;
  doc: Record<string, unknown>;
  eventTimeMs: number;
  line: number;
};

export type BatchWriteFailure = {
  line: number;
  message: string;
};

export type UploadBatchWriter = {
  writeBatch(docs: PreparedUploadDoc[]): Promise<BatchWriteFailure[]>;
  close(): Promise<void>;
};

export type UploadWriterFactory = (opts: {
  source: SourceDocument;
  job: UploadJobDocument;
}) => Promise<UploadBatchWriter>;

let customWriterFactory: UploadWriterFactory | null = null;

export function setUploadWriterFactoryForTests(
  factory: UploadWriterFactory | null,
): void {
  customWriterFactory = factory;
}

export async function createDefaultA5BatchWriter(opts: {
  source: SourceDocument;
  job: UploadJobDocument;
}): Promise<UploadBatchWriter> {
  if (customWriterFactory) return customWriterFactory(opts);

  const cfg = getUploadConfig();
  const { lease, collection } = await leaseSourceCollection(opts.source);
  const pool = new ConcurrencyPool(cfg.writerConcurrency);
  const alias = opts.job.targetSourceAlias;

  return {
    async writeBatch(docs: PreparedUploadDoc[]): Promise<BatchWriteFailure[]> {
      const failures: BatchWriteFailure[] = [];
      const nowMs = Date.now();
      await Promise.all(
        docs.map(item =>
          pool.run(async () => {
            try {
              const prepared = prepareDocumentForWrite(
                item.doc,
                opts.source,
                alias,
                nowMs,
                true,
              );
              const expiry = opts.job.ttlSeconds
                ? new Date(nowMs + opts.job.ttlSeconds * 1000)
                : prepared.expiry;
              await collection.mutateIn(
                item.id,
                [
                  MutateInSpec.increment('cbt.v', 1, {
                    createPath: true,
                    xattr: true,
                  }),
                  MutateInSpec.replace('', prepared.doc),
                ],
                {
                  storeSemantics: StoreSemantics.Upsert,
                  ...(expiry ? { expiry } : {}),
                  timeout: cfg.kvTimeoutMs,
                },
              );
            } catch (err) {
              failures.push({
                line: item.line,
                message: err instanceof Error ? err.message : 'KV write failed',
              });
            }
          }),
        ),
      );
      return failures;
    },
    async close(): Promise<void> {
      try {
        await refreshKeyspaceIfRequested(opts.source, 'wait_for');
      } catch {
        // Best-effort GSI catch-up
      } finally {
        lease.release();
      }
    },
  };
}

export class IncrementalRecordExtractor {
  private readonly csvParser?: StreamingCsvParser;
  private readonly ndjsonParser?: StreamingNdjsonParser;
  private readonly jsonArrayParser?: StreamingJsonArrayParser;
  private readonly logParser?: StreamingLogParser;
  private readonly hasHeader: boolean;
  private headers: string[] | null = null;

  constructor(mapping: UploadMapping, opts?: { maxLineBytes?: number }) {
    this.hasHeader = mapping.hasHeader;
    if (mapping.format === 'csv') {
      this.csvParser = new StreamingCsvParser({
        delimiter: mapping.delimiter,
        quoteChar: mapping.quoteChar,
      });
    } else if (mapping.format === 'ndjson') {
      this.ndjsonParser = new StreamingNdjsonParser({
        maxLineBytes: opts?.maxLineBytes,
      });
    } else if (mapping.format === 'json_array') {
      this.jsonArrayParser = new StreamingJsonArrayParser();
    } else {
      this.logParser = new StreamingLogParser({
        patternId: mapping.logPatternId ?? 'raw_line',
        customPattern: mapping.customPattern,
        multilineStartPattern: mapping.multilineStartPattern,
      });
    }
  }

  push(chunk: string): { items: ParsedRecordItem[]; errors: UploadRowError[] } {
    if (this.csvParser) {
      const { rows, errors } = this.csvParser.push(chunk);
      return { items: this.convertCsvRows(rows), errors };
    }
    if (this.ndjsonParser) return this.ndjsonParser.push(chunk);
    if (this.jsonArrayParser) return this.jsonArrayParser.push(chunk);
    return this.logParser!.push(chunk);
  }

  finish(): { items: ParsedRecordItem[]; errors: UploadRowError[] } {
    if (this.csvParser) {
      const { rows, errors } = this.csvParser.finish();
      return { items: this.convertCsvRows(rows), errors };
    }
    if (this.ndjsonParser) return this.ndjsonParser.finish();
    if (this.jsonArrayParser) return this.jsonArrayParser.finish();
    return this.logParser!.finish();
  }

  private convertCsvRows(
    rows: { line: number; values: string[] }[],
  ): ParsedRecordItem[] {
    const out: ParsedRecordItem[] = [];
    for (const row of rows) {
      if (!this.headers) {
        if (this.hasHeader) {
          this.headers = sanitizeHeaderNames(row.values);
          continue;
        }
        this.headers = sanitizeHeaderNames(
          Array.from(
            { length: row.values.length },
            (_, i) => `column_${i + 1}`,
          ),
        );
      }
      const hdrs = this.headers;
      const entries = hdrs.map((h, i) => [h, row.values.at(i) ?? ''] as const);
      out.push({ line: row.line, record: Object.fromEntries(entries) });
    }
    return out;
  }
}
