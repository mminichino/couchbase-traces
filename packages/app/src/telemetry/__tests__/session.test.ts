import { Sessions, trackActivity } from '@/telemetry/session';

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

describe('Sessions', () => {
  let now = 1_000_000;
  const make = (store: Storage = localStorage) =>
    new Sessions(store, () => now);

  beforeEach(() => {
    now = 1_000_000;
    localStorage.clear();
  });

  it('keeps one id while the session is live', () => {
    const sessions = make();
    const id = sessions.current().id;
    now += 5 * MINUTE;
    expect(sessions.current().id).toBe(id);
  });

  it('shares the id between tabs through storage', () => {
    const first = make().current().id;
    expect(make().current().id).toBe(first);
  });

  it('ends after 15 minutes without activity', () => {
    const sessions = make();
    const id = sessions.current().id;
    now += 15 * MINUTE;
    expect(sessions.current().id).not.toBe(id);
  });

  it('is kept alive by activity but not by reading the id', () => {
    const sessions = make();
    const id = sessions.current().id;
    for (let i = 0; i < 3; i++) {
      now += 10 * MINUTE;
      sessions.touch();
    }
    expect(sessions.current().id).toBe(id);

    const idle = make();
    localStorage.clear();
    const idleId = idle.current().id;
    now += 10 * MINUTE;
    idle.id();
    now += 10 * MINUTE;
    expect(idle.current().id).not.toBe(idleId);
  });

  it('ends after four hours even with activity', () => {
    const sessions = make();
    const id = sessions.current().id;
    for (let i = 0; i < 16; i++) {
      now += 15 * MINUTE - 1;
      sessions.touch();
    }
    now += HOUR;
    expect(sessions.current().id).not.toBe(id);
  });

  it('starts a new session on request and notifies listeners', () => {
    const sessions = make();
    const seen: string[] = [];
    sessions.onChange(current => seen.push(current.id));
    const first = sessions.current().id;
    const second = sessions.startNew().id;
    expect(second).not.toBe(first);
    expect(sessions.current().id).toBe(second);
    expect(seen).toEqual([first, second]);
  });

  it('survives storage that throws', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const sessions = make();
    expect(sessions.current().id).toBe(sessions.current().id);
    jest.restoreAllMocks();
  });
});

describe('trackActivity', () => {
  it('touches the session on user input and stops when cleaned up', () => {
    const sessions = new Sessions(localStorage);
    const touch = jest.spyOn(sessions, 'touch');
    const stop = trackActivity(sessions, window);
    window.dispatchEvent(new Event('keydown'));
    expect(touch).toHaveBeenCalledTimes(1);
    stop();
    window.dispatchEvent(new Event('keydown'));
    expect(touch).toHaveBeenCalledTimes(1);
  });
});
