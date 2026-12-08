import type { Attributes, AttributeValue, Context } from '@opentelemetry/api';
import type {
  LogRecordProcessor,
  ReadWriteLogRecord,
} from '@opentelemetry/sdk-logs';
import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from '@opentelemetry/sdk-trace';

export type TelemetryUser = {
  id?: string | null;
  email?: string | null;
  name?: string | null;
  fullName?: string | null;
  roles?: string[] | null;
};

let userAttributes: Attributes = {};
let customAttributes: Attributes = {};

const hasValue = (value: unknown): value is string =>
  typeof value === 'string' && value !== '';

/** Sets `user.*` on everything emitted afterwards. `null` clears them. */
export function setUser(user: TelemetryUser | null): void {
  const next: Attributes = {};
  if (user) {
    if (hasValue(user.id)) next['user.id'] = user.id;
    if (hasValue(user.email)) next['user.email'] = user.email;
    if (hasValue(user.name)) next['user.name'] = user.name;
    if (hasValue(user.fullName)) next['user.full_name'] = user.fullName;
    const roles = user.roles?.filter(hasValue);
    if (roles?.length) next['user.roles'] = roles;
  }
  userAttributes = next;
}

/** Replaces the extra attributes added to everything emitted afterwards. */
export function setAttributes(attributes: Attributes | null): void {
  customAttributes = attributes ? { ...attributes } : {};
}

type Target = {
  attributes: Attributes | Record<string, unknown>;
  setAttribute(key: string, value: AttributeValue): unknown;
};

/** Adds our attributes without replacing any the SDK already set. */
function decorate(target: Target, sessionId: string): void {
  target.setAttribute('session.id', sessionId);
  for (const group of [userAttributes, customAttributes]) {
    for (const [key, value] of Object.entries(group)) {
      if (value !== undefined && target.attributes[key] === undefined) {
        target.setAttribute(key, value);
      }
    }
  }
}

export function createSpanDecorator(sessionId: () => string): SpanProcessor {
  return {
    onStart(span: Span, _context: Context) {
      decorate(
        {
          // The SDK span exposes its attributes at runtime; the API type omits them.
          attributes: Reflect.get(span, 'attributes') ?? {},
          setAttribute: (key, value) => span.setAttribute(key, value),
        },
        sessionId(),
      );
    },
    onEnd(_span: ReadableSpan) {},
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
}

export function createLogDecorator(
  sessionId: () => string,
  /** Extra attributes for a record, for example from a console argument. */
  extra?: (record: ReadWriteLogRecord) => Attributes | undefined,
): LogRecordProcessor {
  return {
    onEmit(record: ReadWriteLogRecord) {
      const target: Target = {
        attributes: record.attributes,
        setAttribute: (key: string, value: AttributeValue) =>
          record.setAttribute(key, value),
      };
      decorate(target, sessionId());
      const added = extra?.(record);
      if (added) {
        for (const [key, value] of Object.entries(added)) {
          if (value !== undefined) record.setAttribute(key, value);
        }
      }
    },
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
}
