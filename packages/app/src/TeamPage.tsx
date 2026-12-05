import { ReactNode, useCallback, useEffect, useState } from 'react';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { SubmitHandler, useForm } from 'react-hook-form';
import {
  Box,
  Button,
  Center,
  Container,
  Group,
  Loader,
  Stack,
  Tabs,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
  IconAdjustmentsHorizontal,
  IconApi,
  IconDatabase,
  IconPencil,
  IconPlug,
  IconShieldLock,
  IconUsers,
} from '@tabler/icons-react';

import { PageHeader } from './components/PageHeader';
import ApiKeysSection from './components/TeamSettings/ApiKeysSection';
import ConnectionsSection from './components/TeamSettings/ConnectionsSection';
import IacMigrationSection from './components/TeamSettings/IacMigrationSection';
import IntegrationsSection from './components/TeamSettings/IntegrationsSection';
import McpServerSection from './components/TeamSettings/McpServerSection';
import OrgApiKeysSection from './components/TeamSettings/OrgApiKeysSection';
import SecurityPoliciesSection from './components/TeamSettings/SecurityPoliciesSection';
import SecuritySection from './components/TeamSettings/SecuritySection/SecuritySection';
import SourcesSection from './components/TeamSettings/SourcesSection';
import TeamMembersSection from './components/TeamSettings/TeamMembersSection';
import TeamQueryConfigSection from './components/TeamSettings/TeamQueryConfigSection';
import api from './api';
import { usePageTitle } from './brand';
import { IS_IAC_EXPORT_ENABLED, IS_LOCAL_MODE } from './config';
import { APP_CONTENT_SCROLL_CONTAINER_ID, withAppNav } from './layout';
import { usePrivileges } from './usePrivileges';

type TeamTab = {
  value: string;
  label: string;
  icon: ReactNode;
  sections: {
    id: string;
    // Always a function of whether this tab is the visible one. Mantine `Tabs`
    // keeps every panel mounted, so a section that fetches on mount would
    // otherwise do so on every Team Settings visit. Uniform rather than a
    // `ReactNode | fn` union: the union let a bare `<Section />` be passed where
    // the closure form was needed, silently reinstating the eager fetch.
    content: (active: boolean) => ReactNode;
  }[];
};

function TeamTabContent({
  sections,
  active,
}: {
  sections: TeamTab['sections'];
  active: boolean;
}) {
  return (
    <Stack gap="lg" pt="lg">
      {sections.map(section => (
        <Box key={section.id} id={section.id}>
          {section.content(active)}
        </Box>
      ))}
    </Stack>
  );
}

export default function TeamPage() {
  const title = usePageTitle('My Team');
  const router = useRouter();
  const { can, canManageTeam, canManageSecurity } = usePrivileges();
  const { data: team, refetch: refetchTeam, isLoading } = api.useTeam();
  const setTeamName = api.useSetTeamName();
  const allowedAuthMethods = team?.allowedAuthMethods ?? [];
  const hasAllowedAuthMethods = allowedAuthMethods.length > 0;

  const hasAdminAccess = canManageTeam;
  const [isEditingTeamName, setIsEditingTeamName] = useState(false);
  const form = useForm<{ name: string }>({
    defaultValues: { name: team?.name },
  });

  const onSubmitTeamName: SubmitHandler<{ name: string }> = useCallback(
    async values => {
      setTeamName.mutate(
        { name: values.name },
        {
          onError: () => {
            notifications.show({
              color: 'red',
              message: 'Failed to update team name',
            });
          },
          onSuccess: () => {
            notifications.show({
              color: 'green',
              message: 'Updated team name',
            });
            refetchTeam();
            setIsEditingTeamName(false);
          },
        },
      );
    },
    [refetchTeam, setTeamName],
  );

  const tabs: TeamTab[] = [
    ...(can('sources', 'read')
      ? [
          {
            value: 'data',
            label: 'Data',
            icon: <IconDatabase size={16} />,
            sections: [
              {
                id: 'team-data-sources',
                content: () => <SourcesSection />,
              },
              {
                id: 'team-data-connections',
                content: () => <ConnectionsSection />,
              },
            ],
          },
        ]
      : []),
    {
      value: 'team',
      label: 'Members',
      icon: <IconUsers size={16} />,
      sections: [
        {
          id: 'team-members',
          content: () => <TeamMembersSection />,
        },
      ],
    },
    ...(canManageSecurity && !IS_LOCAL_MODE
      ? [
          {
            value: 'security',
            label: 'Security',
            icon: <IconShieldLock size={16} />,
            sections: [
              {
                id: 'security-admin',
                content: (active: boolean) => (
                  <SecuritySection active={active} />
                ),
              },
            ],
          },
        ]
      : []),
    ...(hasAllowedAuthMethods
      ? [
          {
            value: 'access',
            label: 'Access',
            icon: <IconShieldLock size={16} />,
            sections: [
              {
                id: 'team-access-security-policies',
                content: () => (
                  <SecurityPoliciesSection
                    allowedAuthMethods={allowedAuthMethods}
                  />
                ),
              },
            ],
          },
        ]
      : []),
    {
      value: 'api-agents',
      label: 'API & Agents',
      icon: <IconApi size={16} />,
      sections: [
        {
          id: 'team-api-agents-api-keys',
          content: () => <ApiKeysSection />,
        },
        // Org keys are stored by the API, which local mode doesn't run.
        ...(IS_LOCAL_MODE || !can('apiKeys', 'all')
          ? []
          : [
              {
                id: 'team-api-agents-org-api-keys',
                content: () => <OrgApiKeysSection />,
              },
            ]),
        ...(can('mcp', 'read')
          ? [
              {
                id: 'team-api-agents-mcp-server',
                content: () => <McpServerSection />,
              },
            ]
          : []),
        ...(IS_IAC_EXPORT_ENABLED && can('iac', 'read')
          ? [
              {
                id: 'team-api-agents-iac',
                content: (active: boolean) => (
                  <IacMigrationSection active={active} />
                ),
              },
            ]
          : []),
      ],
    },
    ...(can('webhooks', 'read')
      ? [
          {
            value: 'integrations',
            label: 'Integrations',
            icon: <IconPlug size={16} />,
            sections: [
              {
                id: 'team-integrations-webhooks',
                content: () => <IntegrationsSection />,
              },
            ],
          },
        ]
      : []),
    ...(canManageTeam
      ? [
          {
            value: 'advanced',
            label: 'Query Settings',
            icon: <IconAdjustmentsHorizontal size={16} />,
            sections: [
              {
                id: 'team-advanced-query-settings',
                content: () => <TeamQueryConfigSection />,
              },
            ],
          },
        ]
      : []),
  ];

  const rawQueryTab =
    typeof router.query.tab === 'string' ? router.query.tab : null;
  const queryTab = rawQueryTab === 'teams' ? 'security' : rawQueryTab;
  const activeTab = tabs.some(tab => tab.value === queryTab)
    ? queryTab
    : tabs[0]?.value;

  useEffect(() => {
    if (!router.isReady || !activeTab || queryTab === activeTab) {
      return;
    }

    // Preserve any hash (e.g. `#source-<id>` deep links consumed by
    // SourcesList) — this replace only normalizes the `tab` param and
    // must not strip other parts of the URL.
    const hash = window.location.hash.slice(1);
    void router.replace(
      {
        pathname: router.pathname,
        query: {
          ...router.query,
          tab: activeTab,
        },
        hash: hash || undefined,
      },
      undefined,
      {
        shallow: true,
        scroll: false,
      },
    );
  }, [activeTab, queryTab, router]);

  const handleTabChange = useCallback(
    (value: string | null) => {
      if (!value || value === activeTab) {
        return;
      }

      document.getElementById(APP_CONTENT_SCROLL_CONTAINER_ID)?.scrollTo({
        top: 0,
      });

      void router.replace(
        {
          pathname: router.pathname,
          query: {
            ...router.query,
            tab: value,
          },
        },
        undefined,
        {
          shallow: true,
          scroll: false,
        },
      );
    },
    [activeTab, router],
  );

  return (
    <div className="TeamPage" data-testid="team-page">
      <Head>
        <title>{title}</title>
      </Head>
      <PageHeader>
        <div data-testid="team-name-section">
          {isEditingTeamName ? (
            <form onSubmit={form.handleSubmit(onSubmitTeamName)}>
              <Group gap="xs">
                <TextInput
                  data-testid="team-name-input"
                  size="xs"
                  placeholder="My Team"
                  required
                  error={form.formState.errors.name?.message}
                  {...form.register('name', { required: true })}
                  miw={300}
                  maxLength={100}
                  autoFocus
                  onKeyDown={e => {
                    if (e.key === 'Escape') {
                      setIsEditingTeamName(false);
                    }
                  }}
                />
                <Button
                  data-testid="team-name-save-button"
                  type="submit"
                  size="xs"
                  variant="primary"
                  loading={setTeamName.isPending}
                >
                  Save
                </Button>
                <Button
                  data-testid="team-name-cancel-button"
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={setTeamName.isPending}
                  onClick={() => setIsEditingTeamName(false)}
                >
                  Cancel
                </Button>
              </Group>
            </form>
          ) : (
            <Group gap="sm">
              <span data-testid="team-name-display">
                {team?.name || 'My team'}
              </span>
              {hasAdminAccess && (
                <Button
                  data-testid="team-name-change-button"
                  size="xs"
                  variant="subtle"
                  px={4}
                  aria-label="Edit team name"
                  onClick={() => {
                    form.reset({ name: team?.name });
                    setIsEditingTeamName(true);
                  }}
                >
                  <IconPencil size={16} />
                </Button>
              )}
            </Group>
          )}
        </div>
      </PageHeader>
      <div>
        <Container size="lg" py="md">
          {isLoading && (
            <Center mt="xl">
              <Loader color="dimmed" />
            </Center>
          )}
          {!isLoading && team != null && (
            <Tabs value={activeTab} onChange={handleTabChange}>
              <Tabs.List>
                {tabs.map(tab => (
                  <Tabs.Tab
                    key={tab.value}
                    value={tab.value}
                    leftSection={tab.icon}
                  >
                    {tab.label}
                  </Tabs.Tab>
                ))}
              </Tabs.List>
              {tabs.map(tab => (
                <Tabs.Panel key={tab.value} value={tab.value}>
                  <TeamTabContent
                    sections={tab.sections}
                    active={tab.value === activeTab}
                  />
                </Tabs.Panel>
              ))}
            </Tabs>
          )}
        </Container>
      </div>
    </div>
  );
}

TeamPage.getLayout = withAppNav;
