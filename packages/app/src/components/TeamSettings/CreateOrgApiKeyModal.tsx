import { useMemo, useState } from 'react';
import {
  BUILT_IN_ROLES,
  isPrivilegeSubset,
  unionRoleDefinitions,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  type OrgApiKeyExpiry,
  OrgApiKeyExpirySchema,
} from '@couchbase-traces/common-utils/dist/types';
import {
  Button,
  Group,
  Modal,
  MultiSelect,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';

import api from '@/api';
import { RevealSnippet } from '@/components/RevealSnippet/RevealSnippet';
import { usePrivileges, useSecurityRoles } from '@/usePrivileges';

const EXPIRY_OPTIONS = [
  { value: '30d', label: '30 days' },
  { value: '1y', label: '1 year' },
  { value: 'never', label: 'Never' },
];

export default function CreateOrgApiKeyModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const createKey = api.useCreateOrgApiKey();
  const { privileges } = usePrivileges();
  const { data: rolesResp } = useSecurityRoles(opened);

  const [description, setDescription] = useState('');
  const [expiry, setExpiry] = useState<OrgApiKeyExpiry>('30d');
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const [createdKey, setCreatedKey] = useState<string | null>(null);

  const grantableRoleOptions = useMemo(() => {
    const candidates = rolesResp?.data ?? Object.values(BUILT_IN_ROLES);
    return candidates
      .filter(
        role =>
          isPrivilegeSubset(unionRoleDefinitions([role]), privileges).allowed,
      )
      .map(role => ({
        value: role.id,
        label: role.name,
      }));
  }, [privileges, rolesResp?.data]);

  // Closing mid-request would let the late response reopen on the old key.
  const close = () => {
    if (createKey.isPending) {
      return;
    }
    setDescription('');
    setExpiry('30d');
    setRoleIds([]);
    setCreatedKey(null);
    onClose();
  };

  const onCreate = () => {
    createKey.mutate(
      {
        description: description.trim(),
        expiry,
        ...(roleIds.length > 0 ? { roleIds } : {}),
      },
      {
        onSuccess: data => setCreatedKey(data.key),
        onError: e => {
          notifications.show({
            color: 'red',
            message: e.message,
            autoClose: 5000,
          });
        },
      },
    );
  };

  return (
    <Modal
      opened={opened}
      onClose={close}
      title="Create API key"
      centered
      // The key is shown once, so only Done may dismiss it.
      closeOnClickOutside={createdKey == null}
      closeOnEscape={createdKey == null}
      withCloseButton={createdKey == null}
    >
      {createdKey != null ? (
        <Stack>
          <Text size="sm">
            Copy this key now. You won&apos;t be able to see it again.
          </Text>
          <RevealSnippet value={createdKey} secrets={[createdKey]}>
            <RevealSnippet.Input
              aria-label="New API key"
              revealLabel="Reveal key"
              copyLabel="Copy key"
            />
          </RevealSnippet>
          <Group justify="flex-end">
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          <TextInput
            label="Description"
            value={description}
            maxLength={100}
            onChange={e => setDescription(e.currentTarget.value)}
            data-autofocus
          />
          <MultiSelect
            label="Roles"
            description="Effective access is capped by your current privileges"
            placeholder="Default (Team admin)"
            data={grantableRoleOptions}
            value={roleIds}
            onChange={setRoleIds}
          />
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Expires
            </Text>
            <SegmentedControl
              aria-label="Expires"
              data={EXPIRY_OPTIONS}
              value={expiry}
              onChange={value => setExpiry(OrgApiKeyExpirySchema.parse(value))}
            />
          </Stack>
          <Group justify="flex-end">
            <Button
              variant="secondary"
              onClick={close}
              disabled={createKey.isPending}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={onCreate}
              disabled={description.trim() === ''}
              loading={createKey.isPending}
            >
              Create
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}
