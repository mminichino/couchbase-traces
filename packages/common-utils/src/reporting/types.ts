import { z } from 'zod';

export const REPORT_TYPES = ['csv', 'ndjson', 'zip', 'pdf', 'png'] as const;
export const ReportTypeSchema = z.enum(['csv', 'ndjson', 'zip', 'pdf', 'png']);
export type ReportType = z.infer<typeof ReportTypeSchema>;

export const DATA_EXPORT_FORMATS = ['csv', 'ndjson'] as const;
export const DataExportFormatSchema = z.enum(['csv', 'ndjson']);
export type DataExportFormat = z.infer<typeof DataExportFormatSchema>;

export const REPORT_STATUSES = [
  'queued',
  'running',
  'completed',
  'failed',
  'expired',
] as const;
export const ReportStatusSchema = z.enum([
  'queued',
  'running',
  'completed',
  'failed',
  'expired',
]);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

export const ReportFilterItemSchema = z.object({
  type: z.enum(['lucene', 'sql']),
  condition: z.string(),
});
export type ReportFilterItem = z.infer<typeof ReportFilterItemSchema>;

export const SearchReportSourceSchema = z.object({
  kind: z.literal('search'),
  savedSearchId: z.string().optional(),
  savedSearchName: z.string().optional(),
  sourceId: z.string().min(1),
  select: z.string().default(''),
  where: z.string().default(''),
  whereLanguage: z.enum(['lucene', 'sql']).default('lucene'),
  orderBy: z.string().default(''),
  filters: z.array(ReportFilterItemSchema).default([]),
  dateRange: z.tuple([z.string(), z.string()]),
  columns: z.array(z.string()).optional(),
});
export type SearchReportSource = z.infer<typeof SearchReportSourceSchema>;

export const DashboardTileReportSourceSchema = z.object({
  kind: z.literal('dashboard_tile'),
  dashboardId: z.string().min(1),
  dashboardName: z.string().optional(),
  tileId: z.string().min(1),
  tileName: z.string().optional(),
  tileConfig: z.record(z.string(), z.unknown()).optional(),
  filters: z.array(ReportFilterItemSchema).default([]),
  dateRange: z.tuple([z.string(), z.string()]),
  granularity: z.string().optional(),
});
export type DashboardTileReportSource = z.infer<
  typeof DashboardTileReportSourceSchema
>;

export const DashboardReportSourceSchema = z.object({
  kind: z.literal('dashboard'),
  dashboardId: z.string().min(1),
  dashboardName: z.string().optional(),
  tileFormat: DataExportFormatSchema.default('csv'),
  filters: z.array(ReportFilterItemSchema).default([]),
  dashboardFilters: z.record(z.string(), z.unknown()).optional(),
  dateRange: z.tuple([z.string(), z.string()]),
  granularity: z.string().optional(),
  layout: z.enum(['print', 'preserve']).default('print'),
  paperFormat: z.enum(['A4', 'Letter']).default('A4'),
  landscape: z.boolean().default(false),
  theme: z.enum(['light', 'dark']).optional(),
});
export type DashboardReportSource = z.infer<typeof DashboardReportSourceSchema>;

export const ReportSourceObjectSchema = z.discriminatedUnion('kind', [
  SearchReportSourceSchema,
  DashboardTileReportSourceSchema,
  DashboardReportSourceSchema,
]);
export type ReportSourceObject = z.infer<typeof ReportSourceObjectSchema>;

export const ReportOptionsSchema = z.object({
  includeBom: z.boolean().default(false),
  maxRows: z.number().int().positive().max(1_000_000).optional(),
});
export type ReportOptions = z.infer<typeof ReportOptionsSchema>;

export const CreateReportRequestSchema = z.object({
  type: ReportTypeSchema,
  sourceObject: ReportSourceObjectSchema,
  options: ReportOptionsSchema.optional(),
});
export type CreateReportRequest = z.infer<typeof CreateReportRequestSchema>;

export const ReportProgressSchema = z.object({
  rowsExported: z.number().int().nonnegative().default(0),
  bytesWritten: z.number().int().nonnegative().default(0),
  tilesCompleted: z.number().int().nonnegative().optional(),
  tilesTotal: z.number().int().nonnegative().optional(),
});
export type ReportProgress = z.infer<typeof ReportProgressSchema>;

export const ReportJobSummarySchema = z.object({
  id: z.string(),
  team: z.string(),
  ownerId: z.string(),
  ownerEmail: z.string().optional(),
  ownerName: z.string().optional(),
  type: ReportTypeSchema,
  sourceObject: ReportSourceObjectSchema,
  options: ReportOptionsSchema,
  status: ReportStatusSchema,
  progress: ReportProgressSchema,
  fileName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  rowCount: z.number().int().nonnegative(),
  truncated: z.boolean(),
  chunkCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  expiresAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  downloadUrl: z.string().optional(),
});
export type ReportJobSummary = z.infer<typeof ReportJobSummarySchema>;

export const EXPORT_TRUNCATED_HEADER = 'X-CBT-Export-Truncated';

export const ReporterClaimRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
});
export type ReporterClaimRequest = z.infer<typeof ReporterClaimRequestSchema>;

export const ClaimedRenderJobSchema = z.object({
  job: ReportJobSummarySchema,
  renderToken: z.string().min(16),
  renderExpiresAt: z.string(),
  ownerDisplay: z.string(),
});
export type ClaimedRenderJob = z.infer<typeof ClaimedRenderJobSchema>;

export const ReporterHeartbeatRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  progress: ReportProgressSchema.partial().optional(),
});
export type ReporterHeartbeatRequest = z.infer<
  typeof ReporterHeartbeatRequestSchema
>;

export const ReporterCompleteRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  chunkCount: z.number().int().positive(),
  sizeBytes: z.number().int().positive(),
});
export type ReporterCompleteRequest = z.infer<
  typeof ReporterCompleteRequestSchema
>;

export const ReporterFailRequestSchema = z.object({
  workerId: z.string().min(1).max(128),
  error: z.string().min(1).max(2_000),
  retryable: z.boolean().default(false),
});
export type ReporterFailRequest = z.infer<typeof ReporterFailRequestSchema>;
