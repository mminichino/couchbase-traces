import { setConnectionKindResolver } from '@couchbase-traces/common-utils/dist/dataLayer';
import type { Connection } from '@couchbase-traces/common-utils/dist/types';
import { QueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';

export function registerDataLayer(queryClient: QueryClient): void {
  setConnectionKindResolver(async id => {
    const connections = await queryClient.ensureQueryData<Connection[]>({
      queryKey: ['connections'],
      queryFn: () => cbtServer('connections').json(),
    });
    const found = connections.find(connection => connection.id === id);
    if (found == null) return undefined;
    return 'couchbase';
  });
}
