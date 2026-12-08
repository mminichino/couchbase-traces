import { record } from '@rrweb/record';

import { Recorder } from '@/telemetry/replay/recorder';
import { Sessions } from '@/telemetry/session';

type Emit = (event: unknown) => void;
let emit: Emit = () => undefined;
const stop = jest.fn();

jest.mock('@rrweb/record', () => ({
  record: Object.assign(
    jest.fn((options: { emit: Emit }) => {
      emit = options.emit;
      return stop;
    }),
    {
      takeFullSnapshot: jest.fn(),
      mirror: { getNode: () => null, getId: () => -1, getMeta: () => null },
    },
  ),
}));

const recordMock = jest.mocked(record);
const takeFullSnapshot = jest.mocked(record.takeFullSnapshot);

const scroll = { type: 3, timestamp: 10, data: { source: 3 } };
const mutation = { type: 3, timestamp: 11, data: { source: 0, adds: [] } };
const snapshot = { type: 2, timestamp: 12, data: { node: {} } };

describe('Recorder', () => {
  let now = 1_000_000;
  let sessions: Sessions;
  let records: { body: string; attributes: Record<string, unknown> }[];
  let recorder: Recorder;

  beforeEach(() => {
    jest.useFakeTimers();
    now = Date.now();
    jest.setSystemTime(now);
    takeFullSnapshot.mockReset();
    // rrweb emits the snapshot synchronously through the same callback.
    takeFullSnapshot.mockImplementation(() => emit(snapshot));
    recordMock.mockClear();
    localStorage.clear();
    sessions = new Sessions(localStorage, () => Date.now());
    records = [];
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    recorder = new Recorder({
      sessions,
      sink: { add: r => records.push(r) },
      maskAllText: true,
      maskAllInputs: true,
    });
    recorder.start();
  });

  afterEach(() => {
    recorder.stop();
    jest.useRealTimers();
  });

  it('masks text and inputs by default', () => {
    expect(recordMock.mock.calls[0][0]).toMatchObject({
      maskAllInputs: true,
      maskTextSelector: '*',
    });
  });

  it('keeps nothing until the user does something, then opens with a snapshot', () => {
    emit(mutation);
    expect(records).toHaveLength(0);
    emit(scroll);
    expect(takeFullSnapshot).toHaveBeenCalledWith(true);
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0].body)).toEqual(snapshot);
    emit(mutation);
    expect(records).toHaveLength(2);
  });

  it('does not start on a hidden page', () => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    emit(scroll);
    expect(takeFullSnapshot).not.toHaveBeenCalled();
    expect(records).toHaveLength(0);
  });

  it('labels chunks with the session, an event counter and a rising offset', () => {
    emit(scroll);
    emit(mutation);
    const [first, second] = records.map(r => r.attributes);
    expect(first['session.id']).toBe(sessions.current().id);
    expect(first['rr-web.chunk']).toBe(1);
    expect(first['rr-web.total-chunks']).toBe(1);
    expect(second['rr-web.event']).toBe(Number(first['rr-web.event']) + 1);
    expect(second['rr-web.offset']).toBeGreaterThan(
      Number(first['rr-web.offset']),
    );
  });

  it('waits for new input after the session changes', () => {
    emit(scroll);
    const before = records.length;
    sessions.startNew();
    emit(mutation);
    expect(records).toHaveLength(before);
    emit(scroll);
    expect(records.length).toBeGreaterThan(before);
    expect(records[records.length - 1].attributes['session.id']).toBe(
      sessions.current().id,
    );
  });

  it('stops recording a session at four hours, even while the user is active', () => {
    emit(scroll);
    const before = records.length;
    const first = sessions.current().id;
    for (let i = 1; i <= 25; i++) {
      jest.setSystemTime(now + i * 10 * 60 * 1000);
      sessions.touch();
    }
    expect(sessions.current().id).not.toBe(first);
    emit(mutation);
    expect(records).toHaveLength(before);
  });

  it('stops rrweb on stop', () => {
    recorder.stop();
    expect(stop).toHaveBeenCalled();
  });
});
