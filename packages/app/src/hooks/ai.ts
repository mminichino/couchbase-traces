import type { AILineTableResponse } from '@couchbase-traces/common-utils/dist/types';
import { useMutation } from '@tanstack/react-query';

import { cbtServer } from '@/api';

type AssistantInput = {
  sourceId: string;
  text: string;
};

export function useChartAssistant() {
  return useMutation<AILineTableResponse, Error, AssistantInput>({
    mutationFn: async ({ sourceId, text }: AssistantInput) =>
      cbtServer('ai/assistant', {
        method: 'POST',
        json: { sourceId, text },
      }).json<AILineTableResponse>(),
  });
}
