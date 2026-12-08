import { MutationLimiter } from '@/telemetry/replay/limiter';
import {
  MAX_CHUNK_BYTES,
  splitIntoChunks,
  toOtlpJson,
} from '@/telemetry/replay/otlp';
import {
  isFromBlockedFrame,
  isUserInput,
  type Mirror,
  type RrwebEvent,
} from '@/telemetry/replay/rrweb';

const utf8 = (s: string) => new TextEncoder().encode(s).byteLength;
const incremental = (data: object): RrwebEvent => ({
  type: 3,
  timestamp: 1,
  data,
});

describe('splitIntoChunks', () => {
  it('keeps a small event whole', () => {
    expect(splitIntoChunks('{"a":1}')).toEqual(['{"a":1}']);
  });

  it('cuts between code points and round-trips', () => {
    const json = 'a€😀'.repeat(50);
    const chunks = splitIntoChunks(json, 16);
    expect(chunks.join('')).toBe(json);
    for (const chunk of chunks) {
      expect(utf8(chunk)).toBeLessThanOrEqual(16);
      expect(chunk).not.toContain('\uFFFD');
    }
  });

  it('uses 972,800 bytes by default', () => {
    expect(MAX_CHUNK_BYTES).toBe(972_800);
    const chunks = splitIntoChunks('x'.repeat(MAX_CHUNK_BYTES + 1));
    expect(chunks.map(utf8)).toEqual([MAX_CHUNK_BYTES, 1]);
  });
});

describe('toOtlpJson', () => {
  it('writes one record per chunk in the rum.rr-web scope', () => {
    const body = JSON.parse(
      toOtlpJson({ 'service.name': 's' }, [
        {
          time: 1500,
          body: 'chunk',
          attributes: { 'session.id': 'x', 'rr-web.chunk': 1 },
        },
      ]),
    );
    const scope = body.resourceLogs[0].scopeLogs[0];
    expect(scope.scope.name).toBe('rum.rr-web');
    expect(scope.logRecords[0].body).toEqual({ stringValue: 'chunk' });
    expect(scope.logRecords[0].timeUnixNano).toBe('1500000000');
    expect(scope.logRecords[0].attributes).toEqual([
      { key: 'session.id', value: { stringValue: 'x' } },
      { key: 'rr-web.chunk', value: { intValue: '1' } },
    ]);
    expect(body.resourceLogs[0].resource.attributes[0].key).toBe(
      'service.name',
    );
  });
});

describe('isUserInput', () => {
  it.each([
    [{ source: 1 }, true],
    [{ source: 3 }, true],
    [{ source: 6 }, true],
    [{ source: 12 }, true],
    [{ source: 2, type: 2 }, true],
    [{ source: 2, type: 5 }, false],
    [{ source: 2, type: 6 }, false],
    [{ source: 5, userTriggered: true }, true],
    [{ source: 5, userTriggered: false }, false],
    [{ source: 0 }, false],
  ])('%j -> %s', (data, expected) => {
    expect(isUserInput(incremental(data))).toBe(expected);
  });

  it('ignores non-incremental events', () => {
    expect(isUserInput({ type: 2, timestamp: 1 })).toBe(false);
  });
});

describe('MutationLimiter', () => {
  let now = 0;
  const nodes = new Map<number, Node>();
  const mirror: Mirror = {
    getNode: id => nodes.get(id) ?? null,
    getId: node =>
      [...nodes].find(([, candidate]) => candidate === node)?.[0] ?? -1,
    getMeta: () => null,
  };
  const attrEvent = (ids: number[]) =>
    incremental({ source: 0, attributes: ids.map(id => ({ id })) });
  const field = (event: RrwebEvent, name: string): unknown[] =>
    Reflect.get(Object(event.data), name);
  const count = (event: RrwebEvent) => field(event, 'attributes').length;

  beforeEach(() => {
    now = 0;
    nodes.clear();
  });

  it('allows a burst of 100 and then 10 a second, and asks for a snapshot', () => {
    nodes.set(1, document.createElement('div'));
    const onDrop = jest.fn();
    const limiter = new MutationLimiter(mirror, onDrop, () => now);
    const burst = limiter.limit(attrEvent(Array(100).fill(1)));
    expect(count(burst)).toBe(100);
    expect(onDrop).not.toHaveBeenCalled();

    const dropped = limiter.limit(attrEvent([1, 1]));
    expect(count(dropped)).toBe(0);
    expect(onDrop).toHaveBeenCalledTimes(1);

    now += 1000;
    expect(count(limiter.limit(attrEvent(Array(15).fill(1))))).toBe(10);
  });

  it('keeps the rest of an event whose attribute changes were dropped', () => {
    nodes.set(1, document.createElement('div'));
    const limiter = new MutationLimiter(mirror, jest.fn(), () => now);
    limiter.limit(attrEvent(Array(100).fill(1)));
    const event = incremental({
      source: 0,
      attributes: [{ id: 1 }],
      texts: [{ id: 2 }],
    });
    const result = limiter.limit(event);
    expect(field(result, 'texts')).toHaveLength(1);
    expect(count(result)).toBe(0);
  });

  it('shares one budget between the children of an svg', () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const b = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    svg.append(a, b);
    nodes.set(1, svg);
    nodes.set(2, a);
    nodes.set(3, b);
    const limiter = new MutationLimiter(mirror, jest.fn(), () => now);
    limiter.limit(attrEvent(Array(100).fill(2)));
    expect(count(limiter.limit(attrEvent([3])))).toBe(0);
  });

  it('passes other events and unknown nodes through', () => {
    const limiter = new MutationLimiter(mirror, jest.fn(), () => now);
    const scroll = incremental({ source: 3 });
    expect(limiter.limit(scroll)).toBe(scroll);
    expect(count(limiter.limit(attrEvent(Array(500).fill(99))))).toBe(500);
  });
});

describe('isFromBlockedFrame', () => {
  it('detects events inside a blocked iframe placeholder', () => {
    const blocked = document.createElement('iframe');
    const mirror: Mirror = {
      getNode: id => (id === 7 ? blocked : null),
      getId: () => -1,
      getMeta: node =>
        node === blocked ? { attributes: { rr_width: '10px' } } : null,
    };
    expect(isFromBlockedFrame(incremental({ source: 5, id: 7 }), mirror)).toBe(
      true,
    );
    expect(isFromBlockedFrame(incremental({ source: 5, id: 8 }), mirror)).toBe(
      false,
    );
    expect(isFromBlockedFrame({ type: 2, timestamp: 1 }, mirror)).toBe(false);
  });
});
