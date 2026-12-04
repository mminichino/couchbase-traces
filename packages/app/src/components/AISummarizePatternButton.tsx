// Easter egg: April Fools 2026 — see aiSummarize/ for details.
import { useCallback } from 'react';

import {
  LEVEL_COLUMN_ALIAS,
  Pattern,
  PATTERN_COLUMN_ALIAS,
  SERVICE_NAME_COLUMN_ALIAS,
} from '@/hooks/usePatterns';

import AISummaryPanel, {
  useAISummaryController,
} from './aiSummarize/AISummaryPanel';
import { generatePatternSummary, RowData } from './aiSummarize';

/**
 * Build a synthetic RowData from the first sample event so the summary
 * generators can extract OTel facts (service, severity, body, etc.).
 */
function buildRowDataFromSample(pattern: Pattern): {
  rowData: RowData;
  severityText?: string;
} {
  const sample = pattern.samples[0];
  if (!sample) return { rowData: {} };
  return {
    rowData: {
      __cbt_body: sample[PATTERN_COLUMN_ALIAS],
      ServiceName: sample[SERVICE_NAME_COLUMN_ALIAS],
      __cbt_severity_text: sample[LEVEL_COLUMN_ALIAS],
      ...sample,
    },
    severityText: sample[LEVEL_COLUMN_ALIAS],
  };
}

export default function AISummarizePatternButton({
  pattern,
}: {
  pattern: Pattern;
}) {
  const compute = useCallback(() => {
    const { rowData, severityText } = buildRowDataFromSample(pattern);
    return generatePatternSummary(
      pattern.pattern,
      pattern.count,
      rowData,
      severityText,
    );
  }, [pattern]);

  const { visible, ...panelProps } = useAISummaryController(compute, pattern);

  if (!visible) return null;

  return (
    <AISummaryPanel
      {...panelProps}
      analyzingLabel="Analyzing pattern data..."
    />
  );
}
