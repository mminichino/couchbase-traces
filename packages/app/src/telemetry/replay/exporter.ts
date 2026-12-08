import type { Attributes } from '@opentelemetry/api';

import { type ReplayRecord, toOtlpJson } from '@/telemetry/replay/otlp';
import { type Destination, pageHidden, sendItems } from '@/telemetry/transport';

/** Body text per request; one request carries several chunks. */
const MAX_REQUEST_CHARS = 4 * 1024 * 1024;
const FLUSH_INTERVAL_MS = 5000;
/** A hidden page halves requests until each part is this small, compressed. */
const HIDDEN_REPLAY_PART_BYTES = 32 * 1024;

/** Batches replay log records and posts them to the logs endpoint. */
export class ReplayExporter {
  #queue: ReplayRecord[] = [];
  #queuedChars = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inFlight = Promise.resolve();

  constructor(
    private readonly destination: Destination,
    private readonly resource: () => Attributes,
  ) {}

  start(): void {
    this.#timer ??= setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  add(record: ReplayRecord): void {
    this.#queue.push(record);
    this.#queuedChars += record.body.length;
    if (this.#queuedChars >= MAX_REQUEST_CHARS) void this.flush();
  }

  /** Sends everything queued, in requests of about 4 MiB each. */
  flush(): Promise<void> {
    const queued = this.#queue;
    this.#queue = [];
    this.#queuedChars = 0;
    const groups: ReplayRecord[][] = [];
    let size = 0;
    for (const record of queued) {
      if (
        groups.length === 0 ||
        size + record.body.length > MAX_REQUEST_CHARS
      ) {
        groups.push([]);
        size = 0;
      }
      groups[groups.length - 1].push(record);
      size += record.body.length;
    }
    const resource = this.resource();
    const send = (group: ReplayRecord[]) =>
      sendItems(
        this.destination,
        group,
        items => toOtlpJson(resource, items),
        pageHidden() ? HIDDEN_REPLAY_PART_BYTES : undefined,
      );
    this.#inFlight = this.#inFlight.then(async () => {
      for (const group of groups) await send(group);
    });
    return this.#inFlight;
  }
}
