import { useMemo } from 'react';

import { useConnections } from '@/connection';

export function connectionKindFromList(
  _connectionId: string | null | undefined,
  _connections: { id: string; kind?: string }[] | undefined,
): 'couchbase' {
  return 'couchbase';
}

export function useConnectionKind(
  connectionId: string | null | undefined,
): 'couchbase' {
  const { data: connections } = useConnections();
  return useMemo(
    () => connectionKindFromList(connectionId, connections),
    [connectionId, connections],
  );
}
