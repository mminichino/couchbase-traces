import { z } from 'zod';

export const UploadFormatSchema = z.enum([
  'csv',
  'ndjson',
  'json_array',
  'log',
]);
export type UploadFormat = z.infer<typeof UploadFormatSchema>;

export const FieldValueTypeSchema = z.enum([
  'string',
  'number',
  'boolean',
  'json',
]);
export type FieldValueType = z.infer<typeof FieldValueTypeSchema>;

export const TimestampFormatSchema = z.enum([
  'auto',
  'iso8601',
  'rfc2822',
  'clf',
  'syslog_bsd',
  'epoch_s',
  'epoch_ms',
  'epoch_us',
  'epoch_ns',
]);
export type TimestampFormat = z.infer<typeof TimestampFormatSchema>;

export const BuiltInLogPatternIdSchema = z.enum([
  'json_line',
  'rfc5424_syslog',
  'rfc3164_syslog',
  'clf_combined',
  'iso_level_log',
  'plain_timestamp_prefix',
  'raw_line',
  'custom',
]);
export type BuiltInLogPatternId = z.infer<typeof BuiltInLogPatternIdSchema>;

export const DetectedFieldSchema = z.object({
  name: z.string(),
  targetName: z.string(),
  inferredType: FieldValueTypeSchema,
  selectedType: FieldValueTypeSchema,
  nullable: z.boolean(),
  dropped: z.boolean().default(false),
  sampleValues: z.array(z.string()).max(5),
});
export type DetectedField = z.infer<typeof DetectedFieldSchema>;

export const UploadMappingSchema = z.object({
  format: UploadFormatSchema,
  delimiter: z.string().min(1).max(4).default(','),
  quoteChar: z.string().max(1).default('"'),
  hasHeader: z.boolean().default(true),
  emptyAsNull: z.boolean().default(true),
  logPatternId: BuiltInLogPatternIdSchema.optional(),
  customPattern: z.string().max(1024).optional(),
  multilineStartPattern: z.string().max(512).optional(),
  timestampField: z.string().max(256).optional(),
  timestampFormat: TimestampFormatSchema.default('auto'),
  timezone: z.string().max(64).default('UTC'),
  dropFields: z.array(z.string().max(256)).default([]),
  fieldRenames: z.record(z.string(), z.string().min(1).max(256)).default({}),
  fieldTypes: z.record(z.string(), FieldValueTypeSchema).default({}),
  mapToOtelLogs: z.boolean().default(false),
  bodyField: z.string().max(256).optional(),
  severityField: z.string().max(256).optional(),
  serviceNameField: z.string().max(256).optional(),
  staticAttributes: z.record(z.string(), z.string().max(512)).default({}),
});
export type UploadMapping = z.infer<typeof UploadMappingSchema>;

export const UploadRowErrorSchema = z.object({
  line: z.number().int().positive(),
  message: z.string(),
  raw: z.string().max(512).optional(),
});
export type UploadRowError = z.infer<typeof UploadRowErrorSchema>;

export const AnalysisResultSchema = z.object({
  format: UploadFormatSchema,
  gzipped: z.boolean(),
  detectedEncoding: z.enum(['utf-8', 'utf-8-bom']),
  lineCountSampled: z.number().int().nonnegative(),
  bytesSampled: z.number().int().nonnegative(),
  fields: z.array(DetectedFieldSchema),
  previewRows: z.array(z.record(z.string(), z.unknown())).max(100),
  rowErrors: z.array(UploadRowErrorSchema).max(50),
  suggestedMapping: UploadMappingSchema,
  detectedLogPatternLabel: z.string().optional(),
  warnings: z.array(z.string()),
});
export type AnalysisResult = z.infer<typeof AnalysisResultSchema>;

export const UploadJobStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type UploadJobStatus = z.infer<typeof UploadJobStatusSchema>;
