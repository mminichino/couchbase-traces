import type {
  DetectedField,
  FieldValueType,
  UploadRowError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  Alert,
  Checkbox,
  Code,
  ScrollArea,
  Select,
  Stack,
  Table,
  Text,
  TextInput,
} from '@mantine/core';

const FIELD_TYPE_OPTIONS: Array<{ value: FieldValueType; label: string }> = [
  { value: 'string', label: 'String' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'json', label: 'JSON' },
];

function isFieldValueType(v: string | null): v is FieldValueType {
  return v === 'string' || v === 'number' || v === 'boolean' || v === 'json';
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

export interface PreviewDataTableProps {
  fields: DetectedField[];
  fieldRenames: Record<string, string>;
  fieldTypes: Record<string, FieldValueType>;
  droppedSet: Set<string>;
  previewRows: Array<Record<string, unknown>>;
  rowErrors: UploadRowError[];
  onRenameField: (sourceField: string, targetName: string) => void;
  onChangeFieldType: (sourceField: string, nextType: FieldValueType) => void;
  onToggleDropField: (sourceField: string, dropped: boolean) => void;
}

export function PreviewDataTable({
  fields,
  fieldRenames,
  fieldTypes,
  droppedSet,
  previewRows,
  rowErrors,
  onRenameField,
  onChangeFieldType,
  onToggleDropField,
}: PreviewDataTableProps) {
  const previewColumns =
    previewRows.length > 0
      ? Array.from(new Set(previewRows.flatMap(row => Object.keys(row))))
      : fields.filter(f => !droppedSet.has(f.name)).map(f => f.targetName);

  const seenRowSignatures = new Map<string, number>();
  const keyedPreviewRows = previewRows.map(row => {
    const sig = JSON.stringify(row);
    const count = (seenRowSignatures.get(sig) ?? 0) + 1;
    seenRowSignatures.set(sig, count);
    return { key: `${sig}#${count}`, row };
  });

  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Text size="sm" fw={600}>
          Detected fields and overrides
        </Text>
        <ScrollArea>
          <Table
            striped
            highlightOnHover
            withTableBorder
            data-testid="upload-fields-table"
          >
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Source field</Table.Th>
                <Table.Th>Target field name</Table.Th>
                <Table.Th>Type</Table.Th>
                <Table.Th>Sample values</Table.Th>
                <Table.Th>Drop</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {fields.map(field => {
                const isDropped = droppedSet.has(field.name);
                const currentRename = Object.prototype.hasOwnProperty.call(
                  fieldRenames,
                  field.name,
                )
                  ? fieldRenames[field.name]
                  : field.targetName;
                const currentType =
                  (Object.prototype.hasOwnProperty.call(fieldTypes, field.name)
                    ? fieldTypes[field.name]
                    : undefined) ?? field.selectedType;

                return (
                  <Table.Tr key={field.name}>
                    <Table.Td>
                      <Code>{field.name}</Code>
                    </Table.Td>
                    <Table.Td>
                      <TextInput
                        size="xs"
                        disabled={isDropped}
                        value={currentRename ?? field.name}
                        onChange={e =>
                          onRenameField(field.name, e.currentTarget.value)
                        }
                        aria-label={`Target field name for ${field.name}`}
                      />
                    </Table.Td>
                    <Table.Td>
                      <Select
                        size="xs"
                        w={130}
                        disabled={isDropped}
                        data={FIELD_TYPE_OPTIONS}
                        value={currentType}
                        onChange={val => {
                          if (isFieldValueType(val)) {
                            onChangeFieldType(field.name, val);
                          }
                        }}
                        aria-label={`Field type for ${field.name}`}
                        data-testid={`field-type-select-${field.name}`}
                      />
                    </Table.Td>
                    <Table.Td>
                      <Text
                        size="xs"
                        lineClamp={1}
                        maw={280}
                        style={{ color: 'var(--color-text-muted)' }}
                      >
                        {field.sampleValues.join(', ') || '—'}
                      </Text>
                    </Table.Td>
                    <Table.Td>
                      <Checkbox
                        size="xs"
                        checked={isDropped}
                        onChange={e =>
                          onToggleDropField(field.name, e.currentTarget.checked)
                        }
                        aria-label={`Drop field ${field.name}`}
                      />
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      </Stack>

      {rowErrors.length > 0 && (
        <Alert
          variant="warning"
          title={`${rowErrors.length} sample row issue(s) detected`}
        >
          <Stack gap={4}>
            {rowErrors.slice(0, 5).map(err => (
              <Text key={`${err.line}-${err.message}`} size="xs">
                Line {err.line}: {err.message}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}

      <Stack gap="xs">
        <Text size="sm" fw={600}>
          Preview ({previewRows.length} rows)
        </Text>
        <ScrollArea h={280}>
          <Table
            striped
            withTableBorder
            withColumnBorders
            data-testid="upload-preview-rows-table"
          >
            <Table.Thead>
              <Table.Tr>
                {previewColumns.map(col => (
                  <Table.Th key={col}>{col}</Table.Th>
                ))}
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {keyedPreviewRows.map(({ key, row }) => (
                <Table.Tr key={key}>
                  {previewColumns.map(col => (
                    <Table.Td key={col}>
                      <Text size="xs" lineClamp={2} maw={240}>
                        {formatCellValue(row[col])}
                      </Text>
                    </Table.Td>
                  ))}
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </ScrollArea>
      </Stack>
    </Stack>
  );
}
