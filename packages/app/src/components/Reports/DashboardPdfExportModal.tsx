import React, { useState } from 'react';
import {
  Button,
  Group,
  Modal,
  SegmentedControl,
  Stack,
  Text,
} from '@mantine/core';

import type { PrintLayoutMode, PrintPaperFormat } from './printMode';

export interface DashboardPdfExportOptions {
  format: 'pdf' | 'png';
  layout: PrintLayoutMode;
  paperFormat: PrintPaperFormat;
  landscape: boolean;
  theme: 'light' | 'dark';
}

export interface DashboardPdfExportModalProps {
  opened: boolean;
  initialFormat?: 'pdf' | 'png';
  defaultTheme?: 'light' | 'dark';
  onClose: () => void;
  onSubmit: (options: DashboardPdfExportOptions) => Promise<void> | void;
}

export function DashboardPdfExportModal({
  opened,
  initialFormat = 'pdf',
  defaultTheme = 'dark',
  onClose,
  onSubmit,
}: DashboardPdfExportModalProps) {
  const [format, setFormat] = useState<'pdf' | 'png'>(initialFormat);
  const [layout, setLayout] = useState<PrintLayoutMode>('print');
  const [paperFormat, setPaperFormat] = useState<PrintPaperFormat>('A4');
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(
    'portrait',
  );
  const [theme, setTheme] = useState<'light' | 'dark'>(defaultTheme);
  const [submitting, setSubmitting] = useState(false);

  const effectiveLayout: PrintLayoutMode =
    format === 'png' ? 'preserve' : layout;

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      await onSubmit({
        format,
        layout: effectiveLayout,
        paperFormat,
        landscape: orientation === 'landscape',
        theme: effectiveLayout === 'print' ? 'light' : theme,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="Export dashboard as PDF or PNG"
      centered
      size="md"
    >
      <Stack gap="md" data-testid="dashboard-pdf-export-modal">
        <Stack gap={4}>
          <Text size="xs" fw={600}>
            File format
          </Text>
          <SegmentedControl
            data-testid="pdf-export-format-control"
            value={format}
            onChange={v => setFormat(v === 'png' ? 'png' : 'pdf')}
            data={[
              { label: 'PDF document', value: 'pdf' },
              { label: 'PNG image', value: 'png' },
            ]}
          />
        </Stack>

        {format === 'pdf' && (
          <Stack gap={4}>
            <Text size="xs" fw={600}>
              Layout mode
            </Text>
            <SegmentedControl
              data-testid="pdf-export-layout-control"
              value={layout}
              onChange={v => setLayout(v === 'preserve' ? 'preserve' : 'print')}
              data={[
                { label: 'Print layout', value: 'print' },
                { label: 'Preserve layout', value: 'preserve' },
              ]}
            />
            <Text size="xs" c="dimmed">
              {layout === 'print'
                ? 'Paginated light-theme report with cover header, page numbers, and row breaks that never split charts.'
                : 'Exact 1440 px dashboard grid on a single continuous page.'}
            </Text>
          </Stack>
        )}

        {format === 'pdf' && layout === 'print' && (
          <Group grow align="flex-start">
            <Stack gap={4}>
              <Text size="xs" fw={600}>
                Paper size
              </Text>
              <SegmentedControl
                data-testid="pdf-export-paper-control"
                value={paperFormat}
                onChange={v => setPaperFormat(v === 'Letter' ? 'Letter' : 'A4')}
                data={[
                  { label: 'A4', value: 'A4' },
                  { label: 'Letter', value: 'Letter' },
                ]}
              />
            </Stack>
            <Stack gap={4}>
              <Text size="xs" fw={600}>
                Orientation
              </Text>
              <SegmentedControl
                data-testid="pdf-export-orientation-control"
                value={orientation}
                onChange={v =>
                  setOrientation(v === 'landscape' ? 'landscape' : 'portrait')
                }
                data={[
                  { label: 'Portrait', value: 'portrait' },
                  { label: 'Landscape', value: 'landscape' },
                ]}
              />
            </Stack>
          </Group>
        )}

        {effectiveLayout === 'preserve' && (
          <Stack gap={4}>
            <Text size="xs" fw={600}>
              Color theme
            </Text>
            <SegmentedControl
              data-testid="pdf-export-theme-control"
              value={theme}
              onChange={v => setTheme(v === 'light' ? 'light' : 'dark')}
              data={[
                { label: 'Dark', value: 'dark' },
                { label: 'Light', value: 'light' },
              ]}
            />
          </Stack>
        )}

        <Group justify="flex-end" gap="xs" mt="xs">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleConfirm()}
            loading={submitting}
            data-testid="confirm-dashboard-pdf-export-button"
          >
            Export {format.toUpperCase()}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
