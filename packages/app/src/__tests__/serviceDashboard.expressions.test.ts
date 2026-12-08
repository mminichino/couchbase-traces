import { makeTraceSource } from '@/llm/__fixtures__/sources';
import { getExpressions } from '@/serviceDashboard';

const source = makeTraceSource();

describe('getExpressions endpoint filter', () => {
  it('uses SQL++, which has no empty()', () => {
    const { isEndpointNonEmpty } = getExpressions(source, [], []);
    expect(isEndpointNonEmpty).toBe("IFMISSINGORNULL(SpanName, '') != ''");
    expect(isEndpointNonEmpty).not.toMatch(/\bempty\(/);
  });
});
