const STORAGE_KEY = 'cbt-session';
const MAX_AGE_MS = 4 * 60 * 60 * 1000;
const IDLE_MS = 15 * 60 * 1000;
// Activity is persisted at most this often, so a stream of mouse moves does
// not turn into a stream of storage writes.
const TOUCH_WRITE_MS = 1000;

export type SessionInfo = { id: string; started: number; lastActive: number };

type Listener = (
  current: SessionInfo,
  previous: SessionInfo | undefined,
) => void;

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function parse(raw: string | null): SessionInfo | undefined {
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null) return undefined;
    const id = Reflect.get(value, 'id');
    const started = Reflect.get(value, 'started');
    const lastActive = Reflect.get(value, 'lastActive');
    if (
      typeof id === 'string' &&
      typeof started === 'number' &&
      typeof lastActive === 'number'
    ) {
      return { id, started, lastActive };
    }
  } catch {
    // Treated as no session.
  }
  return undefined;
}

/**
 * The browser session: an id kept in localStorage so tabs share it. A session
 * ends four hours after it started or after 15 minutes without activity; the
 * next read then starts a new one.
 */
export class Sessions {
  #memory: SessionInfo | undefined;
  #lastWrite = 0;
  #seen: SessionInfo | undefined;
  #listeners = new Set<Listener>();

  constructor(
    private readonly storage: Storage | undefined = safeStorage(),
    private readonly now: () => number = Date.now,
  ) {}

  #load(): SessionInfo | undefined {
    try {
      return parse(this.storage?.getItem(STORAGE_KEY) ?? null) ?? this.#memory;
    } catch {
      return this.#memory;
    }
  }

  #save(session: SessionInfo): void {
    this.#memory = session;
    this.#lastWrite = this.now();
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Private mode or a full quota: the in-memory copy still serves this tab.
    }
  }

  #expired(session: SessionInfo): boolean {
    const now = this.now();
    return (
      now - session.started >= MAX_AGE_MS || now - session.lastActive >= IDLE_MS
    );
  }

  #notify(current: SessionInfo): void {
    const previous = this.#seen;
    if (previous?.id === current.id) return;
    this.#seen = current;
    for (const listener of this.#listeners) listener(current, previous);
  }

  /** The live session, starting one when there is none or it has ended. */
  current(): SessionInfo {
    let session = this.#load();
    if (!session || this.#expired(session)) {
      const now = this.now();
      session = { id: newId(), started: now, lastActive: now };
      this.#save(session);
    }
    this.#notify(session);
    return session;
  }

  id(): string {
    return this.current().id;
  }

  /** Records user activity, which keeps the session from going idle. */
  touch(): void {
    const session = this.current();
    const now = this.now();
    if (now - this.#lastWrite < TOUCH_WRITE_MS) return;
    this.#save({ ...session, lastActive: now });
  }

  /** Ends the current session and starts another. */
  startNew(): SessionInfo {
    const now = this.now();
    const session = { id: newId(), started: now, lastActive: now };
    this.#save(session);
    this.#notify(session);
    return session;
  }

  /** Called when a session starts, including the first one read. */
  onChange(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const ACTIVITY_EVENTS = [
  'pointerdown',
  'pointermove',
  'keydown',
  'wheel',
  'scroll',
  'touchstart',
  'input',
];

/** Counts user input as session activity. Returns the cleanup function. */
export function trackActivity(sessions: Sessions, target: Window): () => void {
  const onActivity = () => sessions.touch();
  for (const type of ACTIVITY_EVENTS) {
    target.addEventListener(type, onActivity, { capture: true, passive: true });
  }
  return () => {
    for (const type of ACTIVITY_EVENTS) {
      target.removeEventListener(type, onActivity, { capture: true });
    }
  };
}
