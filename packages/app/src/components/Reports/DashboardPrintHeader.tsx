import React from 'react';
import { Group, Paper, Stack, Text } from '@mantine/core';

import { useBrandDisplayName, useLogomark } from '@/brand';
import { Badge } from '@/components/Badge/Badge';

export interface DashboardPrintHeaderProps {
  dashboardName: string;
  timeRangeText: string;
  timeZone?: string;
  where?: string;
  activeFilterLabels?: string[];
  tags?: string[];
  compact?: boolean;
}

const EMPTY_STRINGS: string[] = [];

export function DashboardPrintHeader({
  dashboardName,
  timeRangeText,
  timeZone,
  where,
  activeFilterLabels = EMPTY_STRINGS,
  tags = EMPTY_STRINGS,
  compact = false,
}: DashboardPrintHeaderProps) {
  const logomark = useLogomark({ size: compact ? 20 : 24 });
  const brandName = useBrandDisplayName();

  return (
    <Paper
      p={compact ? 'sm' : 'md'}
      mb="sm"
      withBorder
      data-testid="dashboard-print-header"
    >
      <Stack gap="xs">
        <Group justify="space-between" align="flex-start" wrap="nowrap">
          <Group gap="sm" align="center" wrap="nowrap">
            {logomark}
            <Stack gap={0}>
              <Text size="xs" fw={600} c="dimmed">
                {brandName}
              </Text>
              <Text
                size={compact ? 'md' : 'lg'}
                fw={700}
                data-testid="dashboard-print-title"
              >
                {dashboardName || 'Untitled dashboard'}
              </Text>
            </Stack>
          </Group>
          <Stack gap={2} align="flex-end">
            <Text size="xs" fw={600} data-testid="dashboard-print-time-range">
              {timeRangeText}
            </Text>
            {timeZone && (
              <Text size="xs" c="dimmed">
                {timeZone}
              </Text>
            )}
          </Stack>
        </Group>

        {(Boolean(where?.trim()) ||
          activeFilterLabels.length > 0 ||
          tags.length > 0) && (
          <Group gap="xs" wrap="wrap" data-testid="dashboard-print-filters">
            {where && where.trim().length > 0 && (
              <Badge size="sm" state="info" text={`Filter: ${where.trim()}`} />
            )}
            {activeFilterLabels.map(label => (
              <Badge key={label} size="sm" state="info" text={label} />
            ))}
            {tags.map(tag => (
              <Badge key={`tag-${tag}`} size="sm" state="neutral" text={tag} />
            ))}
          </Group>
        )}
      </Stack>
    </Paper>
  );
}
