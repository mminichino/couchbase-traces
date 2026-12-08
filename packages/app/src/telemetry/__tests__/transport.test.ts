import { ReplayExporter } from '@/telemetry/replay/exporter';
import { type Destination, sendItems } from '@/telemetry/transport';

const destination: Destination = {
  url: 'https://c.example/v1/logs',
  headers: { authorization: 'key' },
  label: 'test',
};

let hidden = false;
const fetchMock = jest.fn();

beforeEach(() => {
  hidden = false;
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200 });
  (globalThis as { fetch: unknown }).fetch = fetchMock;
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  });
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('sendItems', () => {
  it('posts JSON with the destination headers and no keepalive while visible', async () => {
    await expect(
      sendItems(destination, [1, 2], i => JSON.stringify(i)),
    ).resolves.toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(destination.url);
    expect(init.method).toBe('POST');
    expect(init.keepalive).toBe(false);
    expect(init.headers.authorization).toBe('key');
    expect(init.headers['content-type']).toBe('application/json');
  });

  it('sends nothing for an empty batch', async () => {
    await expect(sendItems(destination, [], () => '')).resolves.toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses keepalive while the page is hidden', async () => {
    hidden = true;
    await sendItems(destination, [1], i => JSON.stringify(i));
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true);
  });

  it('halves a large hidden batch until the parts fit', async () => {
    hidden = true;
    const items = Array.from({ length: 8 }, (_, i) => i);
    // Pseudo-random text does not compress away.
    const noise = (n: number) =>
      Array.from({ length: n }, () => Math.random().toString(36).slice(2)).join(
        '',
      );
    const serialize = (part: number[]) => noise(part.length * 800);
    await sendItems(destination, items, serialize);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('warns once, never throws and reports failure', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 503 });
    await expect(sendItems(destination, [1], () => '{}')).resolves.toBe(false);
    await expect(sendItems(destination, [1], () => '{}')).resolves.toBe(false);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it('survives a network error', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    await expect(sendItems(destination, [1], () => '{}')).resolves.toBe(false);
  });
});

describe('ReplayExporter', () => {
  const record = (body: string) => ({
    time: 1,
    body,
    attributes: { 'session.id': 's' },
  });

  it('batches records into one request and flushes on demand', async () => {
    const exporter = new ReplayExporter(destination, () => ({
      'service.name': 'x',
    }));
    exporter.add(record('a'));
    exporter.add(record('b'));
    await exporter.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('a');
  });

  it('splits requests at about 4 MiB of body text', async () => {
    const exporter = new ReplayExporter(destination, () => ({}));
    const big = 'x'.repeat(3 * 1024 * 1024);
    exporter.add(record(big));
    exporter.add(record(big));
    await exporter.flush();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('does nothing when empty', async () => {
    await new ReplayExporter(destination, () => ({})).flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
