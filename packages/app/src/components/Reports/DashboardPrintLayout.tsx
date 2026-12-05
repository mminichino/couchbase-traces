import React, { useMemo } from 'react';
import type { DashboardContainer } from '@couchbase-traces/common-utils/dist/types';
import { Box, Paper, Stack, Text } from '@mantine/core';

export interface PrintableTileShape {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  containerId?: string;
  tabId?: string;
}

export function groupTilesIntoPrintRows<T extends PrintableTileShape>(
  tiles: readonly T[],
): T[][] {
  const sorted = [...tiles].sort((a, b) =>
    a.y !== b.y ? a.y - b.y : a.x - b.x,
  );
  const rows: T[][] = [];
  let currentRow: T[] = [];
  let currentCols = 0;
  let currentRowY: number | null = null;

  for (const tile of sorted) {
    const span = Math.min(24, Math.max(4, tile.w || 12));
    const sameVisualBand =
      currentRowY !== null && Math.abs(tile.y - currentRowY) <= 1;

    if (currentRow.length > 0 && (!sameVisualBand || currentCols + span > 24)) {
      rows.push(currentRow);
      currentRow = [];
      currentCols = 0;
      currentRowY = null;
    }

    if (currentRowY === null) {
      currentRowY = tile.y;
    }
    currentRow.push(tile);
    currentCols += span;
  }

  if (currentRow.length > 0) {
    rows.push(currentRow);
  }
  return rows;
}

function PrintTileRows<T extends PrintableTileShape>({
  tiles,
  renderTile,
}: {
  tiles: readonly T[];
  renderTile: (tile: T) => React.ReactNode;
}) {
  const rows = useMemo(() => groupTilesIntoPrintRows(tiles), [tiles]);

  return (
    <Stack gap="sm">
      {rows.map((row, rowIdx) => (
        <div
          key={row.map(t => t.id).join('-') || `row-${rowIdx}`}
          className="cbt-print-row"
          data-testid={`dashboard-print-row-${rowIdx}`}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(24, minmax(0, 1fr))',
            gap: '12px',
            breakInside: 'avoid',
            pageBreakInside: 'avoid',
          }}
        >
          {row.map(tile => {
            const span = Math.min(24, Math.max(4, tile.w || 12));
            const heightPx = Math.max(220, Math.min(640, (tile.h || 8) * 34));
            return (
              <div
                key={tile.id}
                className="cbt-print-tile"
                data-testid={`dashboard-print-tile-${tile.id}`}
                style={{
                  gridColumn: `span ${span}`,
                  height: `${heightPx}px`,
                  minWidth: 0,
                  breakInside: 'avoid',
                  pageBreakInside: 'avoid',
                  position: 'relative',
                }}
              >
                {renderTile(tile)}
              </div>
            );
          })}
        </div>
      ))}
    </Stack>
  );
}

export interface DashboardPrintLayoutProps<T extends PrintableTileShape> {
  ungroupedTiles: readonly T[];
  containers: readonly DashboardContainer[];
  tilesByContainerId: ReadonlyMap<string, T[]>;
  getActiveTabId: (container: DashboardContainer) => string | undefined;
  renderTile: (tile: T) => React.ReactNode;
}

export function DashboardPrintLayout<T extends PrintableTileShape>({
  ungroupedTiles,
  containers,
  tilesByContainerId,
  getActiveTabId,
  renderTile,
}: DashboardPrintLayoutProps<T>) {
  return (
    <Stack gap="md" data-testid="dashboard-print-layout">
      {ungroupedTiles.length > 0 && (
        <PrintTileRows tiles={ungroupedTiles} renderTile={renderTile} />
      )}

      {containers.map(container => {
        const allContainerTiles = tilesByContainerId.get(container.id) ?? [];
        const activeTabId = getActiveTabId(container);
        const visibleTiles =
          container.tabs && container.tabs.length > 0 && activeTabId
            ? allContainerTiles.filter(t => t.tabId === activeTabId)
            : allContainerTiles;
        if (visibleTiles.length === 0) return null;

        const activeTabTitle = container.tabs?.find(
          tab => tab.id === activeTabId,
        )?.title;

        return (
          <Box key={container.id} data-testid={`print-section-${container.id}`}>
            <Paper
              px="sm"
              py={6}
              mb="xs"
              withBorder
              style={{ breakAfter: 'avoid', pageBreakAfter: 'avoid' }}
            >
              <Text size="sm" fw={600}>
                {container.title}
                {activeTabTitle ? ` — ${activeTabTitle}` : ''}
              </Text>
            </Paper>
            <PrintTileRows tiles={visibleTiles} renderTile={renderTile} />
          </Box>
        );
      })}
    </Stack>
  );
}
