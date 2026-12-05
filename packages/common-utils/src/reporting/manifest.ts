import { z } from 'zod';

import { DataExportFormatSchema, ReportFilterItemSchema } from './types';

export const ManifestTileEntrySchema = z.object({
  tileId: z.string(),
  tileName: z.string(),
  displayType: z.string(),
  exportable: z.boolean(),
  fileName: z.string().nullable(),
  rowCount: z.number().int().nonnegative(),
  byteLength: z.number().int().nonnegative(),
  truncated: z.boolean(),
  skippedReason: z.string().optional(),
  error: z.string().optional(),
});
export type ManifestTileEntry = z.infer<typeof ManifestTileEntrySchema>;

export const DashboardExportManifestSchema = z.object({
  version: z.literal(1),
  dashboard: z.object({
    id: z.string(),
    name: z.string(),
  }),
  dateRange: z.tuple([z.string(), z.string()]),
  filters: z.array(ReportFilterItemSchema),
  format: DataExportFormatSchema,
  generatedAt: z.string(),
  generatedBy: z.object({
    id: z.string(),
    email: z.string().optional(),
    name: z.string().optional(),
  }),
  truncated: z.boolean(),
  totalRows: z.number().int().nonnegative(),
  tiles: z.array(ManifestTileEntrySchema),
});
export type DashboardExportManifest = z.infer<
  typeof DashboardExportManifestSchema
>;

export function sanitizeExportFileStem(
  rawName: string,
  fallback = 'export',
): string {
  const cleaned = rawName
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

export function buildTileArchiveFileName(args: {
  index: number;
  tileName: string;
  tileId: string;
  extension: 'csv' | 'ndjson';
}): string {
  const ord = String(args.index + 1).padStart(2, '0');
  const stem = sanitizeExportFileStem(args.tileName, `tile_${args.tileId}`);
  return `${ord}_${stem}_${args.tileId.slice(0, 8)}.${args.extension}`;
}

export function buildDashboardExportManifest(input: {
  dashboard: { id: string; name: string };
  dateRange: [string, string];
  filters: { type: 'lucene' | 'sql'; condition: string }[];
  format: 'csv' | 'ndjson';
  generatedAt: string;
  generatedBy: { id: string; email?: string; name?: string };
  tiles: ManifestTileEntry[];
}): DashboardExportManifest {
  const truncated = input.tiles.some(t => t.truncated);
  const totalRows = input.tiles.reduce((acc, t) => acc + t.rowCount, 0);
  return DashboardExportManifestSchema.parse({
    version: 1,
    dashboard: input.dashboard,
    dateRange: input.dateRange,
    filters: input.filters,
    format: input.format,
    generatedAt: input.generatedAt,
    generatedBy: input.generatedBy,
    truncated,
    totalRows,
    tiles: input.tiles,
  });
}
