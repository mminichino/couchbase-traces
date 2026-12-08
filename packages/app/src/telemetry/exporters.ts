import { type ExportResult, ExportResultCode } from '@opentelemetry/core';
import {
  JsonLogsSerializer,
  JsonTraceSerializer,
} from '@opentelemetry/otlp-transformer';
import type {
  LogRecordExporter,
  ReadableLogRecord,
} from '@opentelemetry/sdk-logs';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';

import { type Destination, sendItems } from '@/telemetry/transport';

const decoder = new TextDecoder();

type Serializer<T> = { serializeRequest(items: T): Uint8Array | undefined };

function toText<T>(serializer: Serializer<T[]>) {
  return (items: T[]): string => {
    const bytes = serializer.serializeRequest(items);
    return bytes ? decoder.decode(bytes) : '{}';
  };
}

async function exportThrough<T>(
  destination: Destination,
  items: T[],
  serialize: (items: T[]) => string,
  done: (result: ExportResult) => void,
): Promise<void> {
  const ok = await sendItems(destination, items, serialize);
  done({ code: ok ? ExportResultCode.SUCCESS : ExportResultCode.FAILED });
}

export class JsonSpanExporter implements SpanExporter {
  readonly #serialize = toText<ReadableSpan>(JsonTraceSerializer);
  constructor(private readonly destination: Destination) {}

  export(spans: ReadableSpan[], done: (result: ExportResult) => void): void {
    void exportThrough(this.destination, spans, this.#serialize, done);
  }
  shutdown = () => Promise.resolve();
  forceFlush = () => Promise.resolve();
}

export class JsonLogExporter implements LogRecordExporter {
  readonly #serialize = toText<ReadableLogRecord>(JsonLogsSerializer);
  constructor(private readonly destination: Destination) {}

  export(
    logs: ReadableLogRecord[],
    done: (result: ExportResult) => void,
  ): void {
    void exportThrough(this.destination, logs, this.#serialize, done);
  }
  shutdown = () => Promise.resolve();
  forceFlush = () => Promise.resolve();
}
