import { useState } from 'react';
import type { TeamSummary } from '@couchbase-traces/common-utils/dist/types';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Stack,
  TextInput,
} from '@mantine/core';

type AddTeamModalProps = {
  opened: boolean;
  isPending: boolean;
  onClose: () => void;
  onCreate: (name: string, seedDefaults: boolean) => void;
};

export function AddTeamModal({
  opened,
  isPending,
  onClose,
  onCreate,
}: AddTeamModalProps) {
  const [name, setName] = useState('');
  const [seedDefaults, setSeedDefaults] = useState(false);

  const handleClose = () => {
    setName('');
    setSeedDefaults(false);
    onClose();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onCreate(trimmed, seedDefaults);
  };

  return (
    <Modal centered opened={opened} onClose={handleClose} title="Add team">
      <form onSubmit={handleSubmit}>
        <Stack gap="md">
          <TextInput
            data-testid="create-team-name-input"
            label="Team name"
            placeholder="Payments"
            required
            maxLength={100}
            autoFocus
            value={name}
            onChange={e => setName(e.currentTarget.value)}
          />
          <Checkbox
            data-testid="create-team-seed-defaults"
            label="Seed default connections and sources"
            checked={seedDefaults}
            onChange={e => setSeedDefaults(e.currentTarget.checked)}
          />
          <Group justify="flex-end" gap="xs">
            <Button variant="secondary" type="button" onClick={handleClose}>
              Cancel
            </Button>
            <Button
              data-testid="create-team-submit-button"
              variant="primary"
              type="submit"
              loading={isPending}
              disabled={!name.trim()}
            >
              Create team
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

type DeleteTeamModalProps = {
  target: TeamSummary | null;
  isPending: boolean;
  onClose: () => void;
  onConfirm: (target: TeamSummary) => void;
};

export function DeleteTeamModal({
  target,
  isPending,
  onClose,
  onConfirm,
}: DeleteTeamModalProps) {
  const [confirmName, setConfirmName] = useState('');

  const handleClose = () => {
    setConfirmName('');
    onClose();
  };

  return (
    <Modal
      centered
      opened={target != null}
      onClose={handleClose}
      title="Delete team"
    >
      <Stack gap="md">
        <Alert variant="danger" title="Permanent deletion">
          Deleting <b>{target?.name}</b> permanently removes all of its sources,
          connections, dashboards, saved searches, alerts, webhooks, and API
          keys.
        </Alert>
        <TextInput
          data-testid="confirm-delete-team-input"
          label={`Type "${target?.name ?? ''}" to confirm`}
          placeholder={target?.name ?? ''}
          value={confirmName}
          onChange={e => setConfirmName(e.currentTarget.value)}
          autoFocus
        />
        <Group justify="flex-end" gap="xs">
          <Button variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          <Button
            data-testid="confirm-delete-team-button"
            variant="danger"
            loading={isPending}
            disabled={!target || confirmName !== target.name}
            onClick={() => {
              if (target && confirmName === target.name) {
                setConfirmName('');
                onConfirm(target);
              }
            }}
          >
            Delete team
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
