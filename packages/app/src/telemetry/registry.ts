import type { Sessions } from '@/telemetry/session';

let sessions: Sessions | undefined;

export function getSessions(): Sessions | undefined {
  return sessions;
}

export function setSessions(next: Sessions): void {
  sessions = next;
}
