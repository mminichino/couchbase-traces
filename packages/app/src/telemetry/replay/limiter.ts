import {
  attributeMutations,
  type Mirror,
  type RrwebEvent,
} from '@/telemetry/replay/rrweb';

const BURST = 100;
const REFILL_PER_SECOND = 10;
const PRUNE_AT = 5000;

type Bucket = { tokens: number; updated: number };

/**
 * Stops one noisy node (an animated style, a progress bar) from flooding the
 * recording. Each node may change attributes in a burst of 100 and then ten a
 * second. Nodes inside an `svg` share the svg's budget, because an animation
 * there touches many children at once.
 */
export class MutationLimiter {
  #buckets = new Map<number, Bucket>();

  constructor(
    private readonly mirror: Mirror,
    /** Called after attribute changes were dropped from an event. */
    private readonly onDrop: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  #budgetKey(id: number): number | undefined {
    const node = this.mirror.getNode(id);
    // A node rrweb no longer tracks cannot be tied to a budget; keep it.
    if (!node) return undefined;
    const svg = node instanceof Element ? node.closest('svg') : null;
    if (svg) {
      const svgId = this.mirror.getId(svg);
      if (svgId >= 0) return svgId;
    }
    return id;
  }

  #take(key: number): boolean {
    const now = this.now();
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      if (this.#buckets.size >= PRUNE_AT) this.#prune(now);
      bucket = { tokens: BURST, updated: now };
      this.#buckets.set(key, bucket);
    }
    const earned = ((now - bucket.updated) / 1000) * REFILL_PER_SECOND;
    bucket.tokens = Math.min(BURST, bucket.tokens + earned);
    bucket.updated = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  #prune(now: number): void {
    for (const [key, bucket] of this.#buckets) {
      const full =
        bucket.tokens + ((now - bucket.updated) / 1000) * REFILL_PER_SECOND;
      if (full >= BURST) this.#buckets.delete(key);
    }
  }

  /** Returns the event to record, with over-budget attribute changes removed. */
  limit(event: RrwebEvent): RrwebEvent {
    const changes = attributeMutations(event);
    if (!changes) return event;
    const kept = changes.filter(change => {
      const key = this.#budgetKey(change.id);
      return key === undefined || this.#take(key);
    });
    if (kept.length === changes.length) return event;
    this.onDrop();
    return {
      ...event,
      data: {
        ...(typeof event.data === 'object' ? event.data : {}),
        attributes: kept,
      },
    };
  }
}
