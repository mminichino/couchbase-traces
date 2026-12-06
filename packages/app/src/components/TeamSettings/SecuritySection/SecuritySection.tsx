import { useState } from 'react';
import { Box, Stack, Tabs, Text } from '@mantine/core';
import {
  IconClipboardList,
  IconKey,
  IconShield,
  IconUsers,
  IconUsersGroup,
} from '@tabler/icons-react';

import { Separator } from '@/components/Separator/Separator';
import TeamsManagementSection from '@/components/TeamSettings/TeamsManagementSection';
import { usePrivileges } from '@/usePrivileges';

import { SecurityAuditLogSubtab } from './SecurityAuditLogSubtab';
import { SecurityRolesSubtab } from './SecurityRolesSubtab';
import { SecuritySsoSubtab } from './SecuritySsoSubtab';
import { SecurityUsersSubtab } from './SecurityUsersSubtab';

export default function SecuritySection({
  active = true,
}: {
  active?: boolean;
}) {
  const { isSuperuser, canManageSecurity } = usePrivileges();
  const [subTab, setSubTab] = useState<string>('users');

  return (
    <Box id="security_admin" data-testid="security-admin-section">
      <Text size="md">Security administration</Text>
      <Separator size="lg" />
      <Tabs value={subTab} onChange={v => v && setSubTab(v)}>
        <Tabs.List mb="md">
          <Tabs.Tab value="users" leftSection={<IconUsers size={15} />}>
            Users
          </Tabs.Tab>
          <Tabs.Tab value="teams" leftSection={<IconUsersGroup size={15} />}>
            Teams
          </Tabs.Tab>
          <Tabs.Tab value="roles" leftSection={<IconShield size={15} />}>
            Roles
          </Tabs.Tab>
          {canManageSecurity && (
            <Tabs.Tab
              value="sso"
              data-testid="security-sso-tab"
              leftSection={<IconKey size={15} />}
            >
              Single sign-on
            </Tabs.Tab>
          )}
          {isSuperuser && (
            <Tabs.Tab
              value="audit"
              leftSection={<IconClipboardList size={15} />}
            >
              Audit log
            </Tabs.Tab>
          )}
        </Tabs.List>

        <Stack gap="md">
          <Tabs.Panel value="users">
            <SecurityUsersSubtab active={active && subTab === 'users'} />
          </Tabs.Panel>
          <Tabs.Panel value="teams">
            <TeamsManagementSection active={active && subTab === 'teams'} />
          </Tabs.Panel>
          <Tabs.Panel value="roles">
            <SecurityRolesSubtab active={active && subTab === 'roles'} />
          </Tabs.Panel>
          {canManageSecurity && (
            <Tabs.Panel value="sso">
              <SecuritySsoSubtab active={active && subTab === 'sso'} />
            </Tabs.Panel>
          )}
          {isSuperuser && (
            <Tabs.Panel value="audit">
              <SecurityAuditLogSubtab active={active && subTab === 'audit'} />
            </Tabs.Panel>
          )}
        </Stack>
      </Tabs>
    </Box>
  );
}
