// Easter egg: April Fools 2026 — see aiSummarize/ for details.
import { useCallback } from 'react';

import AISummaryPanel, {
  useAISummaryController,
} from './aiSummarize/AISummaryPanel';
import { generateSummary, RowData } from './aiSummarize';

export default function AISummarizeButton({
  rowData,
  severityText,
}: {
  rowData?: RowData;
  severityText?: string;
}) {
  const compute = useCallback(
    () => generateSummary(rowData ?? {}, severityText),
    [rowData, severityText],
  );
  const { visible, ...panelProps } = useAISummaryController(compute);

  if (!visible) return null;

  return (
    <AISummaryPanel {...panelProps} analyzingLabel="Analyzing event data..." />
  );
}
