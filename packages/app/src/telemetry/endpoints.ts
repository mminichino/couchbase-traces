export type Signal = 'traces' | 'logs';

const SIGNAL_SUFFIX = /\/v1\/(traces|logs)\/*$/;

/**
 * Turns a configured URL into an absolute http(s) URL without a fragment.
 * Relative values resolve against the page, so a collector proxied under a
 * path of the app works. Returns undefined for anything unusable.
 */
export function resolveUrl(
  value: string | undefined,
  base: string = typeof location === 'undefined' ? '' : location.href,
): string | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  try {
    const url = new URL(value.trim(), base || undefined);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    url.hash = '';
    return url.href;
  } catch {
    return undefined;
  }
}

/** True when the URL already ends in `/v1/traces` or `/v1/logs`. */
export function hasSignalPath(url: string): boolean {
  try {
    return SIGNAL_SUFFIX.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** `<endpoint>/v1/<signal>`, replacing a signal path the endpoint already has. */
export function signalUrl(endpoint: string, signal: Signal): string {
  const url = new URL(endpoint);
  url.pathname = `${url.pathname.replace(SIGNAL_SUFFIX, '').replace(/\/+$/, '')}/v1/${signal}`;
  url.hash = '';
  return url.href;
}

export type EndpointOptions = {
  endpoint?: string;
  tracesEndpoint?: string;
  logsEndpoint?: string;
};

/** Per-signal URLs win over the base endpoint. */
export function resolveEndpoints(options: EndpointOptions): {
  traces?: string;
  logs?: string;
} {
  const base = resolveUrl(options.endpoint);
  const pick = (explicit: string | undefined, signal: Signal) =>
    resolveUrl(explicit) ?? (base ? signalUrl(base, signal) : undefined);
  return {
    traces: pick(options.tracesEndpoint, 'traces'),
    logs: pick(options.logsEndpoint, 'logs'),
  };
}
