import { context } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';

/** What a hidden page may keep in flight with `keepalive`, per the Fetch spec. */
const KEEPALIVE_BYTES = 64 * 1024;
const KEEPALIVE_REQUESTS = 9;
/** Above this a hidden-page batch is sent in halves so each part can ride keepalive. */
export const HIDDEN_PART_BYTES = 16 * 1024;

let keepaliveBytes = 0;
let keepaliveRequests = 0;

const warned = new Set<string>();

function warnOnce(label: string, message: string): void {
  if (warned.has(label)) return;
  warned.add(label);
  console.warn(`[telemetry] ${label}: ${message}`);
}

export const pageHidden = (): boolean =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

async function gzip(
  text: string,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (typeof CompressionStream === 'undefined') return undefined;
  try {
    const stream = new Blob([text])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return undefined;
  }
}

export type Destination = {
  url: string;
  headers: Record<string, string>;
  /** Names the exporter in its one warning. */
  label: string;
};

async function post(
  destination: Destination,
  body: Uint8Array<ArrayBuffer> | string,
  compressed: boolean,
  keepalive: boolean,
): Promise<void> {
  const size = typeof body === 'string' ? body.length : body.byteLength;
  if (keepalive) {
    keepaliveBytes += size;
    keepaliveRequests++;
  }
  try {
    // Telemetry about telemetry would feed itself.
    const response = await context.with(suppressTracing(context.active()), () =>
      fetch(destination.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(compressed ? { 'content-encoding': 'gzip' } : {}),
          ...destination.headers,
        },
        body,
        keepalive,
        credentials: 'omit',
      }),
    );
    if (!response.ok) {
      warnOnce(destination.label, `the collector answered ${response.status}`);
      throw new Error(`HTTP ${response.status}`);
    }
  } finally {
    if (keepalive) {
      keepaliveBytes -= size;
      keepaliveRequests--;
    }
  }
}

/**
 * Sends `items` as one OTLP/JSON request, gzipped where the browser can. On a
 * hidden page the request uses `keepalive` so it survives the page closing,
 * which caps its size: a bigger batch is cut in half until the parts fit.
 * Never throws, never retries; a failure warns once per destination.
 */
export async function sendItems<T>(
  destination: Destination,
  items: T[],
  serialize: (items: T[]) => string,
  partLimit: number = HIDDEN_PART_BYTES,
): Promise<boolean> {
  if (items.length === 0) return true;
  const text = serialize(items);
  const hidden = pageHidden();
  const packed = await gzip(text);
  const size = packed?.byteLength ?? text.length;

  if (hidden && size > partLimit && items.length > 1) {
    const middle = Math.ceil(items.length / 2);
    const results = await Promise.all([
      sendItems(destination, items.slice(0, middle), serialize, partLimit),
      sendItems(destination, items.slice(middle), serialize, partLimit),
    ]);
    return results.every(Boolean);
  }

  const keepalive =
    hidden &&
    size <= KEEPALIVE_BYTES / 2 &&
    keepaliveBytes + size <= KEEPALIVE_BYTES &&
    keepaliveRequests < KEEPALIVE_REQUESTS;
  try {
    await post(destination, packed ?? text, packed !== undefined, keepalive);
    return true;
  } catch (err) {
    warnOnce(
      destination.label,
      `export failed and will not be retried (${String(err)})`,
    );
    return false;
  }
}
