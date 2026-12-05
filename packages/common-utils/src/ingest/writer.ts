import type { CollectionName } from '@/couchbase/otelSchema';

export type Logger = {
  debug: (obj: unknown, msg?: string) => void;
  info: (obj: unknown, msg?: string) => void;
  warn: (obj: unknown, msg?: string) => void;
  error: (obj: unknown, msg?: string) => void;
};

export type WriterDoc<C extends string = CollectionName> = {
  collection: C;
  key: string;
  value: Record<string, unknown>;
  eventTimeMs: number;
};

export type WriteOutcome = {
  written: number;
  expired: number;
  rejected: {
    key: string;
    reason: 'doc_too_large' | 'value_too_large' | 'invalid_key';
  }[];
  retriable: boolean;
  error?: string;
};

export type KvCollection = {
  upsert(
    key: string,
    value: Record<string, unknown>,
    options?: { expiry?: Date; timeout?: number },
  ): Promise<unknown>;
};

export type KvScope = {
  collection(name: string): KvCollection;
};

const RETRIABLE = new Set([
  'TimeoutError',
  'AmbiguousTimeoutError',
  'UnambiguousTimeoutError',
  'TemporaryFailureError',
  'ServiceNotAvailableError',
  'RequestCanceledError',
]);

const FATAL = new Set([
  'AuthenticationFailureError',
  'CollectionNotFoundError',
]);

export type KvWriteFailure =
  | { kind: 'retriable'; message: string; fatal: boolean }
  | { kind: 'rejected'; reason: 'value_too_large' | 'invalid_key' };

export function isInvalidKvKey(key: string): boolean {
  return (
    key.length === 0 || key.includes('\u0000') || Buffer.byteLength(key) > 250
  );
}

export function classifyKvWriteError(err: unknown): KvWriteFailure {
  const name = err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : 'upsert failed';
  if (name === 'ValueTooLargeError') {
    return { kind: 'rejected', reason: 'value_too_large' };
  }
  if (name === 'InvalidArgumentError') {
    return { kind: 'rejected', reason: 'invalid_key' };
  }
  if (FATAL.has(name) || RETRIABLE.has(name)) {
    return { kind: 'retriable', message, fatal: FATAL.has(name) };
  }
  return { kind: 'retriable', message, fatal: true };
}

/**
 * Bounded concurrency semaphore with optional per-key FIFO serialization so
 * distinct keys run in parallel while mutations targeting the same key execute
 * deterministically in submission order.
 */
export class ConcurrencyPool {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  private readonly keyTails = new Map<string, Promise<void>>();

  constructor(private readonly maxConcurrency: number) {}

  async run<T>(fn: () => Promise<T>, serializeKey?: string): Promise<T> {
    if (serializeKey !== undefined) {
      const prev = this.keyTails.get(serializeKey) ?? Promise.resolve();
      let releaseKey!: () => void;
      const tail = new Promise<void>(resolve => {
        releaseKey = resolve;
      });
      const chained = prev.then(() => tail);
      this.keyTails.set(serializeKey, chained);
      await prev;
      try {
        return await this.runWithSlot(fn);
      } finally {
        releaseKey();
        if (this.keyTails.get(serializeKey) === chained) {
          this.keyTails.delete(serializeKey);
        }
      }
    }
    return this.runWithSlot(fn);
  }

  private async runWithSlot<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  async acquire(): Promise<void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return;
    }
    await new Promise<void>(resolve => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }
    this.active -= 1;
  }
}

export class Writer<C extends string = CollectionName> {
  private readonly pool: ConcurrencyPool;

  constructor(
    private readonly opts: {
      scope: KvScope;
      concurrency: number;
      timeoutMs: number;
      maxDocBytes: number;
      ttl: Record<C, number>;
      logger: Logger;
      now?: () => number;
    },
  ) {
    this.pool = new ConcurrencyPool(opts.concurrency);
  }

  async write(docs: WriterDoc<C>[]): Promise<WriteOutcome> {
    const outcome: WriteOutcome = {
      written: 0,
      expired: 0,
      rejected: [],
      retriable: false,
    };
    await Promise.all(docs.map(doc => this.writeOne(doc, outcome)));
    return outcome;
  }

  private async writeOne(
    doc: WriterDoc<C>,
    outcome: WriteOutcome,
  ): Promise<void> {
    if (isInvalidKvKey(doc.key)) {
      outcome.rejected.push({ key: doc.key, reason: 'invalid_key' });
      return;
    }
    const bytes = Buffer.byteLength(JSON.stringify(doc.value));
    if (bytes > this.opts.maxDocBytes) {
      outcome.rejected.push({ key: doc.key, reason: 'doc_too_large' });
      return;
    }
    const ttlMs = this.opts.ttl[doc.collection];
    const expiryMs = doc.eventTimeMs + ttlMs;
    const now = this.opts.now?.() ?? Date.now();
    if (expiryMs <= now) {
      outcome.expired += 1;
      return;
    }
    await this.pool.run(async () => {
      try {
        await this.upsert(doc, new Date(expiryMs));
        outcome.written += 1;
      } catch (err) {
        const failure = classifyKvWriteError(err);
        if (failure.kind === 'rejected') {
          outcome.rejected.push({ key: doc.key, reason: failure.reason });
          return;
        }
        outcome.retriable = true;
        outcome.error = failure.message;
        if (failure.fatal) {
          this.opts.logger.error(
            { err, key: doc.key, collection: doc.collection },
            failure.message,
          );
        }
      }
    });
  }

  private async upsert(doc: WriterDoc<C>, expiry: Date): Promise<void> {
    const collection = this.opts.scope.collection(doc.collection);
    const op = collection.upsert(doc.key, doc.value, {
      expiry,
      timeout: this.opts.timeoutMs,
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        op,
        new Promise((_, rejectPromise) => {
          timer = setTimeout(() => {
            const error = new Error(
              `upsert timed out after ${this.opts.timeoutMs} ms`,
            );
            error.name = 'TimeoutError';
            rejectPromise(error);
          }, this.opts.timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
