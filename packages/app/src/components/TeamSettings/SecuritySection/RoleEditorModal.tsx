import { useMemo, useRef, useState } from 'react';
import {
  buildFeaturesMap,
  type CreateRoleBody,
  FEATURE_KEYS,
  type FeatureKey,
  type FeatureLevel,
  FeatureLevelSchema,
  type FeaturesMap,
  getFeatureLevel,
  type RoleApiResponse,
  type SourceGrant,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  ScrollArea,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { IconEye, IconPlus } from '@tabler/icons-react';

import { useSources } from '@/source';

import {
  createEmptyGrantDraft,
  draftToSourceGrant,
  type GrantDraft,
  sourceGrantToDraft,
  validateGrantDraft,
} from './grantDraft';
import { RolePreviewDrawer } from './RolePreviewDrawer';
import { SourceGrantRowEditor } from './SourceGrantRowEditor';

const FEATURE_LABELS: Readonly<Record<FeatureKey, string>> = {
  search: 'Search & saved searches',
  charts: 'Chart explorer',
  dashboards: 'Dashboards',
  traces: 'Traces & service map',
  sessions: 'Client sessions',
  presetViews: 'Preset views',
  alerts: 'Alerts',
  webhooks: 'Webhooks',
  sources: 'Data sources & connections',
  apiKeys: 'Organization API keys',
  ai: 'AI assistant',
  mcp: 'MCP server',
  clusterMonitor: 'Cluster monitor',
  iac: 'Terraform / IaC export',
  fileUpload: 'File upload',
  rawQuery: 'Raw SQL++ statements and unvalidated filters',
};

const LEVEL_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'read', label: 'Read' },
  { value: 'all', label: 'All' },
];

function setFeatureOnMap(
  prev: FeaturesMap,
  key: FeatureKey,
  level: FeatureLevel,
): FeaturesMap {
  return { ...prev, [key]: level };
}

export type RoleModalState =
  | { mode: 'closed' }
  | { mode: 'create'; seed?: RoleApiResponse }
  | { mode: 'edit'; role: RoleApiResponse }
  | { mode: 'view'; role: RoleApiResponse };

type OpenRoleModalState = Exclude<RoleModalState, { mode: 'closed' }>;

function RoleEditorForm({
  state,
  isSaving,
  onClose,
  onSave,
}: {
  state: OpenRoleModalState;
  isSaving: boolean;
  onClose: () => void;
  onSave: (body: CreateRoleBody, existingId?: string) => void;
}) {
  const readOnly = state.mode === 'view';
  const source = state.mode === 'create' ? state.seed : state.role;
  const nextGrantCounterRef = useRef(source ? source.sourceGrants.length : 1);
  const { data: sourcesData } = useSources();
  const sources = sourcesData ?? [];

  const [name, setName] = useState(() =>
    source
      ? state.mode === 'create'
        ? `${source.name} copy`
        : source.name
      : '',
  );
  const [description, setDescription] = useState(
    () => source?.description ?? '',
  );
  const [features, setFeatures] = useState<FeaturesMap>(() =>
    source ? { ...source.features } : buildFeaturesMap('none'),
  );
  const [searchExportData, setSearchExportData] = useState(
    () => source?.subFeatures.searchExportData ?? false,
  );
  const [dashboardsExportData, setDashboardsExportData] = useState(
    () => source?.subFeatures.dashboardsExportData ?? false,
  );
  const [dashboardsExportPdf, setDashboardsExportPdf] = useState(
    () => source?.subFeatures.dashboardsExportPdf ?? false,
  );
  const [manageTeam, setManageTeam] = useState(
    () => source?.teamAdmin.manageTeam ?? false,
  );
  const [manageSecurity, setManageSecurity] = useState(
    () => source?.teamAdmin.manageSecurity ?? false,
  );
  const [systemKeyspaces, setSystemKeyspaces] = useState(
    () => source?.systemKeyspaces ?? false,
  );
  const [grants, setGrants] = useState<GrantDraft[]>(() =>
    source
      ? source.sourceGrants.map((g, idx) =>
          sourceGrantToDraft(g, `grant-${idx}`),
        )
      : [createEmptyGrantDraft('grant-0')],
  );
  const [previewState, setPreviewState] = useState<{
    opened: boolean;
    sourceId?: string;
  }>({ opened: false });

  const builtGrants = useMemo(
    () =>
      grants
        .map(draftToSourceGrant)
        .filter((g): g is SourceGrant => g !== null),
    [grants],
  );

  const hasInvalidGrants = useMemo(
    () => grants.some(g => validateGrantDraft(g) !== null),
    [grants],
  );

  const handleSubmit = () => {
    if (hasInvalidGrants) return;
    onSave(
      {
        name: name.trim(),
        description: description.trim(),
        features,
        subFeatures: {
          searchExportData,
          dashboardsExportData,
          dashboardsExportPdf,
        },
        teamAdmin: {
          manageTeam,
          manageSecurity,
        },
        sourceGrants: builtGrants,
        systemKeyspaces,
      },
      state.mode === 'edit' ? state.role.id : undefined,
    );
  };

  return (
    <>
      <Stack gap="md">
        <TextInput
          data-testid="role-name-input"
          label="Role name"
          value={name}
          maxLength={64}
          disabled={readOnly}
          onChange={e => setName(e.currentTarget.value)}
        />
        <Textarea
          label="Description"
          value={description}
          maxLength={512}
          rows={2}
          disabled={readOnly}
          onChange={e => setDescription(e.currentTarget.value)}
        />

        <Divider label="Administration & exports" labelPosition="left" />
        <Group gap="lg">
          <Checkbox
            label="Manage team settings"
            checked={manageTeam}
            disabled={readOnly}
            onChange={e => setManageTeam(e.currentTarget.checked)}
          />
          <Checkbox
            label="Manage security"
            checked={manageSecurity}
            disabled={readOnly}
            onChange={e => setManageSecurity(e.currentTarget.checked)}
          />
          <Switch
            label="System keyspaces"
            checked={systemKeyspaces}
            disabled={readOnly}
            onChange={e => setSystemKeyspaces(e.currentTarget.checked)}
          />
        </Group>
        <Group gap="lg">
          <Checkbox
            label="Export search data"
            checked={searchExportData}
            disabled={readOnly}
            onChange={e => setSearchExportData(e.currentTarget.checked)}
          />
          <Checkbox
            label="Export dashboard data"
            checked={dashboardsExportData}
            disabled={readOnly}
            onChange={e => setDashboardsExportData(e.currentTarget.checked)}
          />
          <Checkbox
            label="Export dashboard PDF"
            checked={dashboardsExportPdf}
            disabled={readOnly}
            onChange={e => setDashboardsExportPdf(e.currentTarget.checked)}
          />
        </Group>

        <Divider label="Feature privileges" labelPosition="left" />
        <Stack gap="xs">
          {FEATURE_KEYS.map(key => (
            <Group key={key} justify="space-between" wrap="nowrap">
              <Text size="sm">{FEATURE_LABELS[key]}</Text>
              <SegmentedControl
                size="xs"
                data={LEVEL_OPTIONS}
                disabled={readOnly}
                value={getFeatureLevel(features, key)}
                onChange={v =>
                  setFeatures(prev =>
                    setFeatureOnMap(prev, key, FeatureLevelSchema.parse(v)),
                  )
                }
              />
            </Group>
          ))}
        </Stack>

        <Divider label="Data source grants" labelPosition="left" />
        <Stack gap="xs">
          {grants.map(grant => (
            <SourceGrantRowEditor
              key={grant.keyId}
              draft={grant}
              readOnly={readOnly}
              sources={sources}
              onChange={next =>
                setGrants(prev =>
                  prev.map(item => (item.keyId === grant.keyId ? next : item)),
                )
              }
              onRemove={() =>
                setGrants(prev =>
                  prev.filter(item => item.keyId !== grant.keyId),
                )
              }
              onOpenPreview={sourceId =>
                setPreviewState({ opened: true, sourceId })
              }
            />
          ))}
          <Group justify="space-between">
            {!readOnly ? (
              <Button
                size="compact-xs"
                variant="secondary"
                leftSection={<IconPlus size={14} />}
                onClick={() => {
                  const nextId = `grant-${nextGrantCounterRef.current}`;
                  nextGrantCounterRef.current += 1;
                  setGrants(prev => [...prev, createEmptyGrantDraft(nextId)]);
                }}
              >
                Add data grant
              </Button>
            ) : (
              <span />
            )}
            {sources.length > 0 && builtGrants.length > 0 && (
              <Button
                data-testid="open-role-preview-button"
                size="compact-xs"
                variant="subtle"
                leftSection={<IconEye size={14} />}
                onClick={() => setPreviewState({ opened: true })}
              >
                Preview effective role access
              </Button>
            )}
          </Group>
        </Stack>

        <Group justify="flex-end">
          <Button variant="secondary" onClick={onClose}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && (
            <Button
              data-testid="role-save-button"
              variant="primary"
              disabled={!name.trim() || hasInvalidGrants}
              loading={isSaving}
              onClick={handleSubmit}
            >
              Save role
            </Button>
          )}
        </Group>
      </Stack>

      <RolePreviewDrawer
        opened={previewState.opened}
        initialSourceId={previewState.sourceId}
        sourceGrants={builtGrants}
        sources={sources}
        onClose={() => setPreviewState({ opened: false })}
      />
    </>
  );
}

export function RoleEditorModal({
  state,
  isSaving,
  onClose,
  onSave,
}: {
  state: RoleModalState;
  isSaving: boolean;
  onClose: () => void;
  onSave: (body: CreateRoleBody, existingId?: string) => void;
}) {
  const opened = state.mode !== 'closed';
  const modalTitle =
    state.mode === 'view'
      ? `View role — ${state.role.name}`
      : state.mode === 'edit'
        ? `Edit role — ${state.role.name}`
        : 'Create custom role';

  const formKey =
    state.mode === 'closed'
      ? 'closed'
      : state.mode === 'create'
        ? `create-${state.seed?.id ?? 'blank'}`
        : `${state.mode}-${state.role.id}`;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={modalTitle}
      size="lg"
      centered
      scrollAreaComponent={ScrollArea.Autosize}
    >
      {state.mode !== 'closed' && (
        <RoleEditorForm
          key={formKey}
          state={state}
          isSaving={isSaving}
          onClose={onClose}
          onSave={onSave}
        />
      )}
    </Modal>
  );
}
