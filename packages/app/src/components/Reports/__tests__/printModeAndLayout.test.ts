import { groupTilesIntoPrintRows } from '@/components/Reports/DashboardPrintLayout';
import { parsePrintModeSearch } from '@/components/Reports/printMode';

describe('Dashboard print mode parser and 24-column print row layout', () => {
  it('parses inactive mode when print=1 is absent', () => {
    const state = parsePrintModeSearch('?from=100&to=200');
    expect(state.isPrintMode).toBe(false);
    expect(state.renderToken).toBeUndefined();
  });

  it('forces light theme on print layout and respects explicit theme on preserve layout', () => {
    const printState = parsePrintModeSearch(
      '?print=1&layout=print&paper=Letter&landscape=1&theme=dark&renderToken=tok_123',
    );
    expect(printState).toEqual({
      isPrintMode: true,
      layout: 'print',
      paperFormat: 'Letter',
      landscape: true,
      theme: 'light',
      renderToken: 'tok_123',
    });

    const preserveDark = parsePrintModeSearch(
      '?print=1&layout=preserve&theme=dark',
    );
    expect(preserveDark.isPrintMode).toBe(true);
    expect(preserveDark.layout).toBe('preserve');
    expect(preserveDark.theme).toBe('dark');
  });

  it('packs tiles into 24-column print rows without overflowing or splitting rows', () => {
    const tiles = [
      { id: 't1', x: 0, y: 0, w: 12, h: 8 },
      { id: 't2', x: 12, y: 0, w: 12, h: 8 },
      { id: 't3', x: 0, y: 8, w: 16, h: 10 },
      { id: 't4', x: 16, y: 8, w: 12, h: 10 }, // 16 + 12 > 24 -> wraps to next row
    ];

    const rows = groupTilesIntoPrintRows(tiles);
    expect(rows.map(r => r.map(t => t.id))).toEqual([
      ['t1', 't2'],
      ['t3'],
      ['t4'],
    ]);
  });
});
