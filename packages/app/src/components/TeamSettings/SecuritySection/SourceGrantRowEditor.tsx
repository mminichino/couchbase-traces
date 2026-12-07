import { useEffect, useMemo, useState } from 'react';
import { tcFromSource } from '@couchbase-traces/common-utils/dist/core/metadata';
import {
  DATA_PRIVILEGES,
  DataPrivilegeSchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { TSource } from '@couchbase-traces/common-utils/dist/types';
import {
  ActionIcon,
  Button,
  Code,
  Collapse,
  Group,
  MultiSelect,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  TagsInput,
  Text,
  Textarea,
} from '@mantine/core';
import {
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconTrash,
} from '@tabler/icons-react';

import { Badge } from '@/components/Badge/Badge';
import { useAllFields } from '@/hooks/useMetadata';
import { usePreviewRole } from '@/usePrivileges';

import {
  draftToSourceGrant,
  findPreviewSourceForGrant,
  type GrantDraft,
  RESTRICTED_ALLOWED_PRIVILEGES,
  validateGrantDraft,
  validateRowFilterTemplates,
} from './grantDraft';

const TEMPLATE_SNIPPETS = [
  '{{user.email}}',
  '{{user.name}}',
  '{{user.teams}}',
  '{{team.id}}',
  '{{user.attributes.dept}}',
] as const;

// `{{user.teams}}` and `{{team.id}}` expand to immutable team ids, never names.
const TEMPLATE_HELP =
  'Team placeholders expand to team IDs, not names, so renaming a team never changes which rows match. Compare them with fields that hold team IDs.';

const DEFAULT_WILDCARD_FIELDS = [
  'Body',
  'ServiceName',
  'SeverityText',
  'SpanName',
  'StatusCode',
  'LogAttributes.*',
  'ResourceAttributes.*',
  'SpanAttributes.*',
];

export function SourceGrantRowEditor({
  draft,
  readOnly,
  sources,
  onChange,
  onRemove,
  onOpenPreview,
}: {
  draft: GrantDraft;
  readOnly: boolean;
  sources: readonly TSource[];
  onChange: (next: GrantDraft) => void;
  onRemove: () => void;
  onOpenPreview: (sourceId?: string) => void;
}) {
  const isRestricted = draft.rowFilterEnabled || draft.fieldGrantEnabled;
  const [expanded, setExpanded] = useState(() => isRestricted);

  const previewSource = useMemo(
    () => findPreviewSourceForGrant(draft, sources),
    [draft, sources],
  );
  const tableConn = useMemo(
    () => (previewSource ? tcFromSource(previewSource) : undefined),
    [previewSource],
  );
  const { data: discoveredFields } = useAllFields(tableConn, {
    enabled: Boolean(expanded && previewSource),
  });

  const fieldSuggestions = useMemo(() => {
    const set = new Set<string>(DEFAULT_WILDCARD_FIELDS);
    for (const field of discoveredFields ?? []) {
      const joined = field.path.filter(Boolean).join('.');
      if (joined) set.add(joined);
      if (field.path.length > 1 && field.path[0]) {
        set.add(`${field.path[0]}.*`);
      }
    }
    return [...set].sort();
  }, [discoveredFields]);

  const sourceSuggestions = useMemo(() => {
    const set = new Set<string>(['*']);
    for (const s of sources) {
      if (s.name) set.add(s.name);
      if (s.id) set.add(s.id);
    }
    return [...set];
  }, [sources]);

  const privilegeOptions = useMemo(
    () =>
      DATA_PRIVILEGES.map(p => ({
        value: p,
        label: p,
        disabled: isRestricted && !RESTRICTED_ALLOWED_PRIVILEGES.has(p),
      })),
    [isRestricted],
  );

  const previewMutation = usePreviewRole();
  const { mutate: runDryPreview, reset: resetDryPreview } = previewMutation;
  const localTemplateError = draft.rowFilterEnabled
    ? validateRowFilterTemplates(draft.rowFilterExpression)
    : null;
  const draftValidationError = validateGrantDraft(draft);

  useEffect(() => {
    if (
      readOnly ||
      !expanded ||
      !draft.rowFilterEnabled ||
      !draft.rowFilterExpression.trim() ||
      Boolean(localTemplateError) ||
      !previewSource
    ) {
      resetDryPreview();
      return;
    }
    const builtGrant = draftToSourceGrant(draft);
    if (!builtGrant) return;

    const timer = setTimeout(() => {
      runDryPreview({
        sourceId: previewSource.id,
        sourceGrants: [builtGrant],
        dryRun: true,
        limit: 1,
      });
    }, 500);
    return () => clearTimeout(timer);
  }, [
    draft,
    expanded,
    localTemplateError,
    previewSource,
    readOnly,
    resetDryPreview,
    runDryPreview,
  ]);

  const updateWithRestrictionGuard = (patch: Partial<GrantDraft>) => {
    const next = { ...draft, ...patch };
    const nextRestricted = next.rowFilterEnabled || next.fieldGrantEnabled;
    if (nextRestricted) {
      const filteredPrivs = next.privileges.filter(p =>
        RESTRICTED_ALLOWED_PRIVILEGES.has(p),
      );
      next.privileges = filteredPrivs.length > 0 ? filteredPrivs : ['read'];
    }
    onChange(next);
  };

  return (
    <Paper
      withBorder
      p="sm"
      radius="sm"
      data-testid={`grant-editor-${draft.keyId}`}
    >
      <Stack gap="xs">
        <Group align="flex-end" gap="xs" wrap="nowrap">
          <TagsInput
            style={{ flex: 1 }}
            label="Source patterns"
            placeholder="*, logs-*"
            splitChars={[',']}
            data={sourceSuggestions}
            value={draft.patterns}
            disabled={readOnly}
            onChange={vals => onChange({ ...draft, patterns: vals })}
          />
          <MultiSelect
            style={{ flex: 1 }}
            label="Privileges"
            data={privilegeOptions}
            value={draft.privileges}
            disabled={readOnly}
            onChange={vals =>
              onChange({
                ...draft,
                privileges: vals.map(v => DataPrivilegeSchema.parse(v)),
              })
            }
          />
          {!readOnly && (
            <ActionIcon
              variant="danger"
              aria-label="Remove grant"
              onClick={onRemove}
            >
              <IconTrash size={15} />
            </ActionIcon>
          )}
        </Group>

        <Group justify="space-between" align="center">
          <Group gap="xs">
            <Button
              data-testid={`toggle-restrictions-${draft.keyId}`}
              size="compact-xs"
              variant="subtle"
              leftSection={
                expanded ? (
                  <IconChevronDown size={14} />
                ) : (
                  <IconChevronRight size={14} />
                )
              }
              onClick={() => setExpanded(v => !v)}
            >
              Row & field security
            </Button>
            {draft.rowFilterEnabled && (
              <Badge size="sm" state="info" text="Row filter" />
            )}
            {draft.fieldGrantEnabled && (
              <Badge size="sm" state="info" text="Field grant" />
            )}
          </Group>
          {sources.length > 0 && (
            <Button
              data-testid={`preview-grant-${draft.keyId}`}
              size="compact-xs"
              variant="secondary"
              leftSection={<IconEye size={14} />}
              onClick={() => onOpenPreview(previewSource?.id)}
            >
              Preview access
            </Button>
          )}
        </Group>

        <Collapse expanded={expanded}>
          <Stack gap="sm" pt="xs">
            {isRestricted && (
              <Text size="xs" c="dimmed">
                Restricted grants automatically limit data privileges to{' '}
                <Code>read</Code> and <Code>createDoc</Code>.
              </Text>
            )}

            <Stack gap="xs">
              <Group justify="space-between" align="center">
                <Switch
                  data-testid={`enable-row-filter-${draft.keyId}`}
                  label="Filter rows"
                  checked={draft.rowFilterEnabled}
                  disabled={readOnly}
                  onChange={e =>
                    updateWithRestrictionGuard({
                      rowFilterEnabled: e.currentTarget.checked,
                    })
                  }
                />
                {draft.rowFilterEnabled && (
                  <SegmentedControl
                    size="xs"
                    disabled={readOnly}
                    value={draft.rowFilterLanguage}
                    data={[
                      { value: 'lucene', label: 'Lucene' },
                      { value: 'sqlpp', label: 'SQL++' },
                    ]}
                    onChange={val =>
                      onChange({
                        ...draft,
                        rowFilterLanguage: val === 'sqlpp' ? 'sqlpp' : 'lucene',
                      })
                    }
                  />
                )}
              </Group>

              {draft.rowFilterEnabled && (
                <>
                  <Textarea
                    data-testid={`row-filter-expression-${draft.keyId}`}
                    placeholder={
                      draft.rowFilterLanguage === 'lucene'
                        ? 'ServiceName:"checkout" AND ResourceAttributes.env:{{user.attributes.env}}'
                        : "ServiceName = 'checkout' AND ResourceAttributes.`team_id` IN {{user.teams}}"
                    }
                    rows={2}
                    disabled={readOnly}
                    value={draft.rowFilterExpression}
                    onChange={e =>
                      onChange({
                        ...draft,
                        rowFilterExpression: e.currentTarget.value,
                      })
                    }
                  />
                  {!readOnly && (
                    <Group gap={6} align="center">
                      <Text size="xs" c="dimmed">
                        Insert placeholder:
                      </Text>
                      {TEMPLATE_SNIPPETS.map(tpl => (
                        <Button
                          key={tpl}
                          size="compact-xs"
                          variant="subtle"
                          onClick={() =>
                            onChange({
                              ...draft,
                              rowFilterExpression: draft.rowFilterExpression
                                ? `${draft.rowFilterExpression} ${tpl}`
                                : tpl,
                            })
                          }
                        >
                          <Code>{tpl}</Code>
                        </Button>
                      ))}
                    </Group>
                  )}
                  <Text size="xs" c="dimmed" data-testid="row-filter-team-help">
                    {TEMPLATE_HELP}
                  </Text>
                  {/\{\{\s*user\.teams\s*\}\}/.test(
                    draft.rowFilterExpression,
                  ) && (
                    <Text
                      size="xs"
                      variant="danger"
                      data-testid="row-filter-user-teams-warning"
                    >
                      This filter uses {'{{user.teams}}'}, which now expands to
                      team IDs only. Before v1.2.1 it also matched team names.
                      Confirm the compared field holds team IDs.
                    </Text>
                  )}
                  {localTemplateError ? (
                    <Text size="xs" variant="danger">
                      {localTemplateError}
                    </Text>
                  ) : previewMutation.data?.data ? (
                    previewMutation.data.data.valid ? (
                      <Text size="xs" variant="success">
                        Filter verified against{' '}
                        {previewSource?.name ?? 'source'}
                      </Text>
                    ) : (
                      <Text size="xs" variant="danger">
                        {previewMutation.data.data.error ??
                          'Invalid row filter'}
                      </Text>
                    )
                  ) : null}
                </>
              )}
            </Stack>

            <Stack gap="xs">
              <Switch
                data-testid={`enable-field-grant-${draft.keyId}`}
                label="Restrict fields"
                checked={draft.fieldGrantEnabled}
                disabled={readOnly}
                onChange={e =>
                  updateWithRestrictionGuard({
                    fieldGrantEnabled: e.currentTarget.checked,
                  })
                }
              />
              {draft.fieldGrantEnabled && (
                <>
                  <TagsInput
                    data-testid={`field-allow-input-${draft.keyId}`}
                    label="Allowed fields"
                    description="Columns or map prefixes to expose (for example ServiceName or LogAttributes.http.*)"
                    placeholder="Select or type field paths"
                    splitChars={[',']}
                    data={fieldSuggestions}
                    value={draft.fieldAllow}
                    disabled={readOnly}
                    onChange={vals => onChange({ ...draft, fieldAllow: vals })}
                  />
                  <TagsInput
                    data-testid={`field-except-input-${draft.keyId}`}
                    label="Excluded fields (optional)"
                    description="Overrides allowed fields (for example LogAttributes.http.authorization)"
                    placeholder="Select or type excluded paths"
                    splitChars={[',']}
                    data={fieldSuggestions}
                    value={draft.fieldExcept}
                    disabled={readOnly}
                    onChange={vals => onChange({ ...draft, fieldExcept: vals })}
                  />
                  <Text size="xs" c="dimmed">
                    Structural correlation columns (<Code>Timestamp</Code>,{' '}
                    <Code>TraceId</Code>, <Code>SpanId</Code>) stay visible when
                    a row is readable.
                  </Text>
                </>
              )}
            </Stack>

            {draftValidationError && !localTemplateError && (
              <Text size="xs" variant="danger">
                {draftValidationError}
              </Text>
            )}
          </Stack>
        </Collapse>
      </Stack>
    </Paper>
  );
}
