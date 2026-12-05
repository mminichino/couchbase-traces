import { useState } from 'react';
import {
  type AnalysisResult,
  BuiltInLogPatternIdSchema,
  type FieldValueType,
  TimestampFormatSchema,
  UploadFormatSchema,
  type UploadMapping,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  Alert,
  Button,
  Card,
  Group,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import {
  analyzeUploadSession,
  extractApiErrorMessage,
  formatByteSize,
} from '@/fileUploadApi';

import { PreviewDataTable } from './PreviewDataTable';

const FORMAT_OPTIONS = [
  { value: 'csv', label: 'CSV / TSV' },
  { value: 'ndjson', label: 'NDJSON / JSONL' },
  { value: 'json_array', label: 'JSON array' },
  { value: 'log', label: 'Log lines' },
];

const DELIMITER_OPTIONS = [
  { value: ',', label: 'Comma (,)' },
  { value: '\t', label: 'Tab (\\t)' },
  { value: ';', label: 'Semicolon (;)' },
  { value: '|', label: 'Pipe (|)' },
];

const LOG_PATTERN_OPTIONS = [
  { value: 'iso_level_log', label: 'ISO 8601 + severity + logger' },
  { value: 'rfc5424_syslog', label: 'RFC 5424 syslog' },
  { value: 'rfc3164_syslog', label: 'RFC 3164 BSD syslog' },
  { value: 'clf_combined', label: 'Web access log (common / combined)' },
  { value: 'plain_timestamp_prefix', label: 'Timestamp prefix + message' },
  { value: 'json_line', label: 'JSON per line' },
  { value: 'raw_line', label: 'Raw line' },
  { value: 'custom', label: 'Custom regex (named captures)' },
];

const TIMESTAMP_FORMAT_OPTIONS = [
  { value: 'auto', label: 'Auto-detect' },
  { value: 'iso8601', label: 'ISO 8601' },
  { value: 'rfc2822', label: 'RFC 2822' },
  { value: 'clf', label: 'Web access log (CLF)' },
  { value: 'syslog_bsd', label: 'BSD syslog' },
  { value: 'epoch_s', label: 'Epoch seconds' },
  { value: 'epoch_ms', label: 'Epoch milliseconds' },
  { value: 'epoch_us', label: 'Epoch microseconds' },
  { value: 'epoch_ns', label: 'Epoch nanoseconds' },
];

const TIMEZONE_OPTIONS = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export interface AnalyzePreviewStepProps {
  sessionId: string;
  fileName: string;
  analysis: AnalysisResult;
  mapping: UploadMapping;
  onChangeMapping: (next: UploadMapping) => void;
  onReanalyzed: (
    nextAnalysis: AnalysisResult,
    nextMapping: UploadMapping,
  ) => void;
  onBack: () => void;
  onNext: () => void;
}

export function AnalyzePreviewStep({
  sessionId,
  fileName,
  analysis,
  mapping,
  onChangeMapping,
  onReanalyzed,
  onBack,
  onNext,
}: AnalyzePreviewStepProps) {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const droppedSet = new Set(mapping.dropFields);
  const fieldNameOptions = [
    { value: '', label: 'None (use ingest time)' },
    ...analysis.fields.map(f => ({ value: f.name, label: f.name })),
  ];

  const handleRefreshPreview = async (override: UploadMapping = mapping) => {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      const next = await analyzeUploadSession(sessionId, override);
      onReanalyzed(next, next.suggestedMapping);
    } catch (err) {
      setRefreshError(await extractApiErrorMessage(err));
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <Card withBorder p="lg" radius="sm" data-testid="upload-preview-step">
      <Stack gap="md">
        <Group justify="space-between" wrap="wrap">
          <Group gap="xs">
            <Text fw={600} size="sm">
              {fileName}
            </Text>
            <Badge
              size="sm"
              state="info"
              text={analysis.format.toUpperCase()}
            />
            {analysis.gzipped && (
              <Badge size="sm" state="neutral" text="GZIP" />
            )}
            <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
              Sampled {analysis.lineCountSampled} rows (
              {formatByteSize(analysis.bytesSampled)})
            </Text>
          </Group>
          <Button
            variant="secondary"
            size="xs"
            loading={isRefreshing}
            leftSection={<IconRefresh size={14} />}
            onClick={() => {
              void handleRefreshPreview();
            }}
            data-testid="upload-refresh-preview-btn"
          >
            Refresh preview
          </Button>
        </Group>

        {refreshError && (
          <Alert variant="danger" title="Preview failed">
            {refreshError}
          </Alert>
        )}

        {analysis.warnings.map(w => (
          <Alert key={w} variant="warning">
            {w}
          </Alert>
        ))}

        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
          <Select
            label="File format"
            size="xs"
            data={FORMAT_OPTIONS}
            value={mapping.format}
            onChange={val => {
              const parsed = UploadFormatSchema.safeParse(val);
              if (parsed.success) {
                const next = { ...mapping, format: parsed.data };
                onChangeMapping(next);
                void handleRefreshPreview(next);
              }
            }}
          />

          <Select
            label="Timestamp field"
            size="xs"
            data={fieldNameOptions}
            value={mapping.timestampField ?? ''}
            onChange={val =>
              onChangeMapping({
                ...mapping,
                timestampField: val ? val : undefined,
              })
            }
          />

          <Select
            label="Timestamp format"
            size="xs"
            data={TIMESTAMP_FORMAT_OPTIONS}
            value={mapping.timestampFormat}
            onChange={val => {
              const parsed = TimestampFormatSchema.safeParse(val);
              if (parsed.success) {
                onChangeMapping({ ...mapping, timestampFormat: parsed.data });
              }
            }}
          />
        </SimpleGrid>

        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
          <Select
            label="Timezone override"
            size="xs"
            searchable
            data={TIMEZONE_OPTIONS}
            value={mapping.timezone}
            onChange={val => {
              if (val) onChangeMapping({ ...mapping, timezone: val });
            }}
          />

          {mapping.format === 'csv' && (
            <>
              <Select
                label="Delimiter"
                size="xs"
                data={DELIMITER_OPTIONS}
                value={mapping.delimiter}
                onChange={val => {
                  if (val) onChangeMapping({ ...mapping, delimiter: val });
                }}
              />
              <Group mt="lg" gap="md">
                <Switch
                  size="xs"
                  label="Header row"
                  checked={mapping.hasHeader}
                  onChange={e =>
                    onChangeMapping({
                      ...mapping,
                      hasHeader: e.currentTarget.checked,
                    })
                  }
                />
                <Switch
                  size="xs"
                  label="Empty as null"
                  checked={mapping.emptyAsNull}
                  onChange={e =>
                    onChangeMapping({
                      ...mapping,
                      emptyAsNull: e.currentTarget.checked,
                    })
                  }
                />
              </Group>
            </>
          )}

          {mapping.format === 'log' && (
            <>
              <Select
                label="Log pattern"
                size="xs"
                data={LOG_PATTERN_OPTIONS}
                value={mapping.logPatternId ?? 'raw_line'}
                onChange={val => {
                  const parsed = BuiltInLogPatternIdSchema.safeParse(val);
                  if (parsed.success) {
                    onChangeMapping({ ...mapping, logPatternId: parsed.data });
                  }
                }}
              />
              <TextInput
                label="Multiline start regex"
                size="xs"
                placeholder="^\d{4}-\d{2}-\d{2}"
                value={mapping.multilineStartPattern ?? ''}
                onChange={e =>
                  onChangeMapping({
                    ...mapping,
                    multilineStartPattern:
                      e.currentTarget.value.trim() || undefined,
                  })
                }
              />
            </>
          )}
        </SimpleGrid>

        {mapping.format === 'log' && mapping.logPatternId === 'custom' && (
          <TextInput
            label="Custom log regex with named capture groups"
            size="xs"
            placeholder="^(?<timestamp>\S+)\s+(?<severity>\w+)\s+(?<message>.*)$"
            value={mapping.customPattern ?? ''}
            onChange={e =>
              onChangeMapping({
                ...mapping,
                customPattern: e.currentTarget.value,
              })
            }
          />
        )}

        <PreviewDataTable
          fields={analysis.fields}
          fieldRenames={mapping.fieldRenames}
          fieldTypes={mapping.fieldTypes}
          droppedSet={droppedSet}
          previewRows={analysis.previewRows}
          rowErrors={analysis.rowErrors}
          onRenameField={(sourceField, targetName) => {
            const nextRenames = { ...mapping.fieldRenames };
            if (!targetName.trim() || targetName.trim() === sourceField) {
              delete nextRenames[sourceField];
            } else {
              nextRenames[sourceField] = targetName.trim();
            }
            onChangeMapping({ ...mapping, fieldRenames: nextRenames });
          }}
          onChangeFieldType={(
            sourceField: string,
            nextType: FieldValueType,
          ) => {
            onChangeMapping({
              ...mapping,
              fieldTypes: { ...mapping.fieldTypes, [sourceField]: nextType },
            });
          }}
          onToggleDropField={(sourceField, dropped) => {
            const nextDrops = new Set(mapping.dropFields);
            if (dropped) nextDrops.add(sourceField);
            else nextDrops.delete(sourceField);
            onChangeMapping({ ...mapping, dropFields: [...nextDrops] });
          }}
        />

        <Group justify="space-between" pt="xs">
          <Button variant="secondary" size="xs" onClick={onBack}>
            Back
          </Button>
          <Button
            variant="primary"
            size="xs"
            onClick={onNext}
            data-testid="upload-preview-next-btn"
          >
            Choose target
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
