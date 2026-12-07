import { useEffect, useMemo, useState } from 'react';
import type {
  DetectedField,
  UploadMapping,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  Alert,
  Button,
  Card,
  Code,
  Group,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
} from '@mantine/core';

import { useConnections } from '@/connection';
import {
  extractApiErrorMessage,
  type UploadJobSummary,
  type UploadTargetPayload,
  type UploadTargetValidationResponse,
  useStartUploadImport,
  validateUploadTarget,
} from '@/fileUploadApi';
import { useSources } from '@/source';
import { usePrivileges } from '@/usePrivileges';

const TTL_OPTIONS = [
  { value: '604800', label: '7 days' },
  { value: '2592000', label: '30 days' },
  { value: '7776000', label: '90 days' },
  { value: 'none', label: 'No expiry' },
];

function slugifyAlias(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/\.[a-z0-9]+(\.gz)?$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  if (!cleaned) return 'uploaded-data';
  return /^[a-z0-9]/.test(cleaned) ? cleaned : `u-${cleaned}`;
}

export interface TargetSourceStepProps {
  sessionId: string;
  fileName: string;
  fields: DetectedField[];
  mapping: UploadMapping;
  onChangeMapping: (next: UploadMapping) => void;
  onBack: () => void;
  onStarted: (job: UploadJobSummary) => void;
  /** False when the API has no credential that can create collections. */
  canProvisionSources?: boolean;
}

export function TargetSourceStep({
  sessionId,
  fileName,
  fields,
  mapping,
  onChangeMapping,
  onBack,
  onStarted,
  canProvisionSources = true,
}: TargetSourceStepProps) {
  const { can } = usePrivileges();
  const canCreateSources = can('sources', 'all') && canProvisionSources;
  const { data: sources } = useSources();
  const { data: connections } = useConnections();
  const startImport = useStartUploadImport();

  const [modeOverride, setModeOverride] = useState<'existing' | 'new' | null>(
    null,
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [newName, setNewName] = useState(() =>
    fileName.replace(/\.[a-z0-9]+(\.gz)?$/i, ''),
  );
  const [newAlias, setNewAlias] = useState(() => slugifyAlias(fileName));
  const [aliasTouched, setAliasTouched] = useState(false);
  const [connectionId, setConnectionId] = useState<string>('');
  const [ttlOption, setTtlOption] = useState<string>('2592000');
  const [validationState, setValidationState] = useState<{
    payloadKey: string;
    result: UploadTargetValidationResponse | null;
  } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const mode: 'existing' | 'new' =
    modeOverride ??
    (sources && sources.length === 0 && canCreateSources ? 'new' : 'existing');
  const effectiveSourceId = selectedSourceId || (sources?.[0]?.id ?? '');
  const effectiveConnectionId = connectionId || (connections?.[0]?.id ?? '');

  const targetPayload: UploadTargetPayload | null = useMemo(() => {
    if (mode === 'existing') {
      if (!effectiveSourceId) return null;
      return { mode: 'existing', sourceId: effectiveSourceId };
    }
    if (!newName.trim() || !newAlias.trim()) return null;
    const ttlSeconds = ttlOption === 'none' ? undefined : Number(ttlOption);
    const effectiveTsField = mapping.timestampField
      ? Object.prototype.hasOwnProperty.call(
          mapping.fieldRenames,
          mapping.timestampField,
        )
        ? mapping.fieldRenames[mapping.timestampField]
        : mapping.timestampField
      : undefined;
    return {
      mode: 'new',
      name: newName.trim(),
      alias: newAlias.trim(),
      ...(effectiveConnectionId ? { connectionId: effectiveConnectionId } : {}),
      ...(ttlSeconds ? { ttlSeconds } : {}),
      ...(effectiveTsField ? { timestampField: effectiveTsField } : {}),
      ...(mapping.mapToOtelLogs ? { otelLogShape: true } : {}),
    };
  }, [
    mode,
    effectiveSourceId,
    newName,
    newAlias,
    effectiveConnectionId,
    ttlOption,
    mapping.timestampField,
    mapping.fieldRenames,
    mapping.mapToOtelLogs,
  ]);

  const payloadKey = useMemo(
    () => (targetPayload ? JSON.stringify(targetPayload) : ''),
    [targetPayload],
  );

  useEffect(() => {
    if (!targetPayload || !payloadKey) {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void validateUploadTarget(targetPayload)
        .then(res => {
          if (!cancelled) {
            setValidationState({ payloadKey, result: res });
          }
        })
        .catch(() => {
          if (!cancelled) {
            setValidationState({ payloadKey, result: null });
          }
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [targetPayload, payloadKey]);

  const validation =
    payloadKey && validationState?.payloadKey === payloadKey
      ? validationState.result
      : null;

  const fieldOptions = [
    { value: '', label: 'Auto' },
    ...fields.map(f => ({ value: f.name, label: f.name })),
  ];

  const handleStart = async () => {
    if (!targetPayload) return;
    setSubmitError(null);
    try {
      const res = await startImport.mutateAsync({
        sessionId,
        mapping,
        target: targetPayload,
      });
      onStarted(res.job);
    } catch (err) {
      setSubmitError(await extractApiErrorMessage(err));
    }
  };

  return (
    <Card withBorder p="lg" radius="sm" data-testid="upload-target-step">
      <Stack gap="md">
        <SegmentedControl
          size="xs"
          value={mode}
          onChange={val => {
            if (val === 'existing' || val === 'new') setModeOverride(val);
          }}
          data={[
            { label: 'Existing source', value: 'existing' },
            ...(canProvisionSources
              ? [
                  {
                    label: 'New source',
                    value: 'new',
                    disabled: !canCreateSources,
                  },
                ]
              : []),
          ]}
          data-testid="upload-target-mode-control"
        />

        {mode === 'existing' ? (
          <Stack gap="sm">
            <Select
              label="Target source"
              size="xs"
              placeholder="Select a source"
              data={
                sources?.map(s => ({
                  value: s.id,
                  label: s.name,
                })) ?? []
              }
              value={effectiveSourceId}
              onChange={val => setSelectedSourceId(val ?? '')}
              data-testid="upload-existing-source-select"
            />

            <Switch
              size="xs"
              label="Map rows to OpenTelemetry log format (Timestamp, Body, SeverityText, LogAttributes)"
              checked={
                Boolean(validation?.isOtelLogSource) || mapping.mapToOtelLogs
              }
              disabled={Boolean(validation?.isOtelLogSource)}
              onChange={e =>
                onChangeMapping({
                  ...mapping,
                  mapToOtelLogs: e.currentTarget.checked,
                })
              }
            />

            {(Boolean(validation?.isOtelLogSource) ||
              mapping.mapToOtelLogs) && (
              <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
                <Select
                  label="Body field"
                  size="xs"
                  data={fieldOptions}
                  value={mapping.bodyField ?? ''}
                  onChange={val =>
                    onChangeMapping({
                      ...mapping,
                      bodyField: val || undefined,
                    })
                  }
                />
                <Select
                  label="Severity field"
                  size="xs"
                  data={fieldOptions}
                  value={mapping.severityField ?? ''}
                  onChange={val =>
                    onChangeMapping({
                      ...mapping,
                      severityField: val || undefined,
                    })
                  }
                />
                <Select
                  label="Service name field"
                  size="xs"
                  data={fieldOptions}
                  value={mapping.serviceNameField ?? ''}
                  onChange={val =>
                    onChangeMapping({
                      ...mapping,
                      serviceNameField: val || undefined,
                    })
                  }
                />
              </SimpleGrid>
            )}
          </Stack>
        ) : (
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <TextInput
              label="Source name"
              size="xs"
              value={newName}
              onChange={e => {
                const v = e.currentTarget.value;
                setNewName(v);
                if (!aliasTouched) setNewAlias(slugifyAlias(v));
              }}
              data-testid="upload-new-source-name-input"
            />
            <TextInput
              label="Source alias"
              size="xs"
              value={newAlias}
              onChange={e => {
                setAliasTouched(true);
                setNewAlias(e.currentTarget.value);
              }}
              data-testid="upload-new-source-alias-input"
            />
            <Select
              label="Connection"
              size="xs"
              data={
                connections?.map(c => ({ value: c.id, label: c.name })) ?? []
              }
              value={effectiveConnectionId}
              onChange={val => setConnectionId(val ?? '')}
            />
            <Select
              label="Retention TTL"
              size="xs"
              data={TTL_OPTIONS}
              value={ttlOption}
              onChange={val => {
                if (val) setTtlOption(val);
              }}
            />
          </SimpleGrid>
        )}

        {validation?.targetCollection && (
          <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
            Target collection: <Code>{validation.targetCollection}</Code>
          </Text>
        )}

        {validation?.warnings?.map(w => (
          <Alert key={w} variant="warning">
            {w}
          </Alert>
        ))}

        {validation && !validation.compatible && (
          <Alert
            variant="danger"
            title="Target source is incompatible"
            data-testid="upload-target-issues"
          >
            <Stack gap={4}>
              {validation.issues.map(issue => (
                <Text key={issue} size="xs">
                  {issue}
                </Text>
              ))}
            </Stack>
          </Alert>
        )}

        {submitError && (
          <Alert variant="danger" title="Could not start import">
            {submitError}
          </Alert>
        )}

        <Group justify="space-between" pt="xs">
          <Button variant="secondary" size="xs" onClick={onBack}>
            Back
          </Button>
          <Button
            variant="primary"
            size="xs"
            loading={startImport.isPending}
            disabled={
              !targetPayload || (validation !== null && !validation.compatible)
            }
            onClick={() => {
              void handleStart();
            }}
            data-testid="upload-start-import-btn"
          >
            Start import
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
