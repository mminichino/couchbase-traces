import { useRef, useState } from 'react';
import {
  buildFeaturesMap,
  type CreateRoleBody,
  DATA_PRIVILEGES,
  type DataPrivilege,
  DataPrivilegeSchema,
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
  ActionIcon,
  Button,
  Checkbox,
  Divider,
  Group,
  Modal,
  MultiSelect,
  ScrollArea,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';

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
  rawQuery: 'Raw SQL++ queries',
};

const LEVEL_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'read', label: 'Read' },
  { value: 'all', label: 'All' },
];

const PRIVILEGE_OPTIONS = DATA_PRIVILEGES.map(p => ({ value: p, label: p }));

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

interface GrantDraft {
  keyId: string;
  patternsText: string;
  privileges: DataPrivilege[];
}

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
      ? source.sourceGrants.map((g, idx) => ({
          keyId: `grant-${idx}`,
          patternsText: g.sourcePatterns.join(', '),
          privileges: [...g.privileges],
        }))
      : [{ keyId: 'grant-0', patternsText: '*', privileges: ['read'] }],
  );

  const handleSubmit = () => {
    const sourceGrants: SourceGrant[] = grants
      .map(g => ({
        sourcePatterns: g.patternsText
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
        privileges: g.privileges,
      }))
      .filter(g => g.sourcePatterns.length > 0 && g.privileges.length > 0);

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
        sourceGrants,
        systemKeyspaces,
      },
      state.mode === 'edit' ? state.role.id : undefined,
    );
  };

  return (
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
        {grants.map((grant, idx) => (
          <Group key={grant.keyId} align="flex-end" gap="xs" wrap="nowrap">
            <TextInput
              style={{ flex: 1 }}
              label={
                idx === 0 ? 'Source patterns (comma-separated)' : undefined
              }
              placeholder="*, logs-*"
              value={grant.patternsText}
              disabled={readOnly}
              onChange={e => {
                const val = e.currentTarget.value;
                setGrants(prev =>
                  prev.map(item =>
                    item.keyId === grant.keyId
                      ? { ...item, patternsText: val }
                      : item,
                  ),
                );
              }}
            />
            <MultiSelect
              style={{ flex: 1 }}
              label={idx === 0 ? 'Privileges' : undefined}
              data={PRIVILEGE_OPTIONS}
              value={grant.privileges}
              disabled={readOnly}
              onChange={vals => {
                const parsed = vals.map(v => DataPrivilegeSchema.parse(v));
                setGrants(prev =>
                  prev.map(item =>
                    item.keyId === grant.keyId
                      ? { ...item, privileges: parsed }
                      : item,
                  ),
                );
              }}
            />
            {!readOnly && (
              <ActionIcon
                variant="danger"
                aria-label="Remove grant"
                onClick={() =>
                  setGrants(prev =>
                    prev.filter(item => item.keyId !== grant.keyId),
                  )
                }
              >
                <IconTrash size={15} />
              </ActionIcon>
            )}
          </Group>
        ))}
        {!readOnly && (
          <Group>
            <Button
              size="compact-xs"
              variant="secondary"
              leftSection={<IconPlus size={14} />}
              onClick={() => {
                const nextId = `grant-${nextGrantCounterRef.current}`;
                nextGrantCounterRef.current += 1;
                setGrants(prev => [
                  ...prev,
                  { keyId: nextId, patternsText: '*', privileges: ['read'] },
                ]);
              }}
            >
              Add data grant
            </Button>
          </Group>
        )}
      </Stack>

      <Group justify="flex-end">
        <Button variant="secondary" onClick={onClose}>
          {readOnly ? 'Close' : 'Cancel'}
        </Button>
        {!readOnly && (
          <Button
            data-testid="role-save-button"
            variant="primary"
            disabled={!name.trim()}
            loading={isSaving}
            onClick={handleSubmit}
          >
            Save role
          </Button>
        )}
      </Group>
    </Stack>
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
