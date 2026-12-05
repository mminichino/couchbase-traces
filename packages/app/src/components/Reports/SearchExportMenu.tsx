import { useState } from 'react';
import type {
  DataExportFormat,
  ReportFilterItem,
} from '@couchbase-traces/common-utils/dist/reporting/types';
import { Button, Menu } from '@mantine/core';
import {
  IconDownload,
  IconFileSpreadsheet,
  IconJson,
} from '@tabler/icons-react';

import {
  runExportWithNotifications,
  useOptionalQueryClient,
} from '@/components/Reports/dashboardExportHelper';

export interface SearchExportMenuProps {
  sourceId: string;
  savedSearchId?: string;
  savedSearchName?: string;
  select: string;
  where: string;
  whereLanguage: 'lucene' | 'sql';
  orderBy: string;
  filters: ReportFilterItem[];
  dateRange: [Date, Date];
  columns?: string[];
}

export function SearchExportMenu({
  sourceId,
  savedSearchId,
  savedSearchName,
  select,
  where,
  whereLanguage,
  orderBy,
  filters,
  dateRange,
  columns,
}: SearchExportMenuProps) {
  const [isExporting, setIsExporting] = useState(false);
  const queryClient = useOptionalQueryClient();

  const handleExport = async (format: DataExportFormat) => {
    setIsExporting(true);
    try {
      await runExportWithNotifications(
        {
          type: format,
          sourceObject: {
            kind: 'search',
            sourceId,
            ...(savedSearchId ? { savedSearchId } : {}),
            ...(savedSearchName ? { savedSearchName } : {}),
            select,
            where,
            whereLanguage,
            orderBy,
            filters,
            dateRange: [dateRange[0].toISOString(), dateRange[1].toISOString()],
            ...(columns && columns.length > 0 ? { columns } : {}),
          },
        },
        queryClient,
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Menu position="bottom-end" width={200}>
      <Menu.Target>
        <Button
          variant="secondary"
          size="xs"
          loading={isExporting}
          leftSection={<IconDownload size={14} />}
          data-testid="search-export-button"
          style={{ flexShrink: 0 }}
        >
          Export
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Export search data</Menu.Label>
        <Menu.Item
          leftSection={<IconFileSpreadsheet size={14} />}
          data-testid="search-export-csv-item"
          onClick={() => void handleExport('csv')}
        >
          Export CSV
        </Menu.Item>
        <Menu.Item
          leftSection={<IconJson size={14} />}
          data-testid="search-export-ndjson-item"
          onClick={() => void handleExport('ndjson')}
        >
          Export NDJSON
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}
