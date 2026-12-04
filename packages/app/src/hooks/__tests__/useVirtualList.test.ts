import { getVirtualScrollPadding } from '@/hooks/useVirtualList';

describe('getVirtualScrollPadding', () => {
  it('returns zero padding when no virtual items are rendered', () => {
    expect(getVirtualScrollPadding([], 0, 1000)).toEqual([0, 0]);
  });

  it('computes top and bottom spacers accounting for scrollMargin', () => {
    const items = [
      { start: 140, end: 180 },
      { start: 180, end: 220 },
    ];
    expect(getVirtualScrollPadding(items, 40, 500)).toEqual([100, 280]);
  });

  it('clamps negative spacers to zero', () => {
    const items = [{ start: 10, end: 600 }];
    expect(getVirtualScrollPadding(items, 40, 500)).toEqual([0, 0]);
  });
});
