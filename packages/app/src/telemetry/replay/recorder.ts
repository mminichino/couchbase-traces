import { record } from '@rrweb/record';

import { MutationLimiter } from '@/telemetry/replay/limiter';
import type { ReplayRecord } from '@/telemetry/replay/otlp';
import { splitIntoChunks } from '@/telemetry/replay/otlp';
import {
  isFromBlockedFrame,
  isUserInput,
  type Mirror,
  type RrwebEvent,
} from '@/telemetry/replay/rrweb';
import type { Sessions } from '@/telemetry/session';

const MAX_SESSION_AGE_MS = 4 * 60 * 60 * 1000;
const SNAPSHOT_AFTER_DROP_MS = 1000;

const mirror: Mirror = record.mirror;
let lastOffset = 0;

/** Strictly increasing across records and across page loads of one session. */
function nextOffset(now: number): number {
  lastOffset = Math.max(lastOffset + 1, now * 1000);
  return lastOffset;
}

export type RecorderOptions = {
  sessions: Sessions;
  sink: { add(record: ReplayRecord): void };
  maskAllText: boolean;
  maskAllInputs: boolean;
  now?: () => number;
};

/**
 * Records the page with rrweb into the sink. rrweb runs from the start so it
 * knows the page, but nothing is kept for a session until the tab is visible
 * and the user has done something; a full snapshot then opens the recording.
 */
export class Recorder {
  #stopRrweb: (() => void) | undefined;
  #sessionId: string | undefined;
  #recording = false;
  #eventNumber = 0;
  #snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #limiter: MutationLimiter;

  readonly #now: () => number;

  constructor(private readonly options: RecorderOptions) {
    this.#now = options.now ?? Date.now;
    this.#limiter = new MutationLimiter(mirror, () => this.#scheduleSnapshot());
  }

  start(): void {
    if (this.#stopRrweb) return;
    this.#stopRrweb =
      record({
        emit: event => this.#onEvent(event),
        maskAllInputs: this.options.maskAllInputs,
        ...(this.options.maskAllText ? { maskTextSelector: '*' } : {}),
      }) ?? undefined;
  }

  stop(): void {
    this.#stopRrweb?.();
    this.#stopRrweb = undefined;
    clearTimeout(this.#snapshotTimer);
    this.#snapshotTimer = undefined;
    this.#recording = false;
  }

  #scheduleSnapshot(): void {
    if (this.#snapshotTimer !== undefined) return;
    this.#snapshotTimer = setTimeout(() => {
      this.#snapshotTimer = undefined;
      if (this.#recording) record.takeFullSnapshot(true);
    }, SNAPSHOT_AFTER_DROP_MS);
  }

  #onEvent(event: RrwebEvent): void {
    const session = this.options.sessions.current();
    if (session.id !== this.#sessionId) {
      this.#sessionId = session.id;
      this.#recording = false;
      this.#eventNumber = Math.floor(Math.random() * 0x7fffffff);
    }
    if (this.#now() - session.started >= MAX_SESSION_AGE_MS) {
      this.#recording = false;
      return;
    }

    if (!this.#recording) {
      if (document.visibilityState === 'hidden' || !isUserInput(event)) return;
      this.#recording = true;
      // Emits the page's meta and full snapshot through this same callback.
      record.takeFullSnapshot(true);
      return;
    }

    if (isFromBlockedFrame(event, mirror)) return;
    this.#send(this.#limiter.limit(event), session.id);
  }

  #send(event: RrwebEvent, sessionId: string): void {
    const chunks = splitIntoChunks(JSON.stringify(event));
    const eventNumber = this.#eventNumber++;
    chunks.forEach((body, index) => {
      this.options.sink.add({
        time: event.timestamp,
        body,
        attributes: {
          'session.id': sessionId,
          'rr-web.event': eventNumber,
          'rr-web.chunk': index + 1,
          'rr-web.total-chunks': chunks.length,
          'rr-web.offset': nextOffset(this.#now()),
        },
      });
    });
  }
}
