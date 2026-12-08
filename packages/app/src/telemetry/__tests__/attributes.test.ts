import { ROOT_CONTEXT } from '@opentelemetry/api';
import type { Span } from '@opentelemetry/sdk-trace';

import {
  createSpanDecorator,
  setAttributes,
  setUser,
} from '@/telemetry/attributes';

function fakeSpan(initial: Record<string, unknown> = {}) {
  const attributes: Record<string, unknown> = { ...initial };
  const span: Span = Object.assign(Object.create(null), {
    attributes,
    setAttribute: (k: string, v: unknown) => {
      attributes[k] = v;
    },
  });
  return { span, attributes };
}

describe('attribute decoration', () => {
  afterEach(() => {
    setUser(null);
    setAttributes(null);
  });

  const decorate = (span: Span) =>
    createSpanDecorator(() => 'sess-1').onStart(span, ROOT_CONTEXT);

  it('adds the session id, user and extra attributes', () => {
    setUser({
      id: 'u1',
      email: 'a@b.c',
      name: '',
      fullName: 'A B',
      roles: ['x', ''],
    });
    setAttributes({ team: 'core' });
    const { span, attributes } = fakeSpan();
    decorate(span);
    expect(attributes).toEqual({
      'session.id': 'sess-1',
      'user.id': 'u1',
      'user.email': 'a@b.c',
      'user.full_name': 'A B',
      'user.roles': ['x'],
      team: 'core',
    });
  });

  it('does not replace attributes already set', () => {
    setUser({ id: 'u1' });
    setAttributes({ 'user.id': 'other', k: 'v' });
    const { span, attributes } = fakeSpan({ k: 'sdk' });
    decorate(span);
    expect(attributes['user.id']).toBe('u1');
    expect(attributes.k).toBe('sdk');
  });

  it('clears user and replaces extra attributes', () => {
    setUser({ id: 'u1' });
    setAttributes({ a: 1 });
    setAttributes({ b: 2 });
    setUser(null);
    const { span, attributes } = fakeSpan();
    decorate(span);
    expect(attributes).toEqual({ 'session.id': 'sess-1', b: 2 });
  });
});
