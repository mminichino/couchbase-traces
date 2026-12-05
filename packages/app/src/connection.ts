import { useCallback, useState } from 'react';
import type { SerializedQueryError } from '@couchbase-traces/common-utils/dist/couchbase/errors';
import { clearConnectionKindCache } from '@couchbase-traces/common-utils/dist/dataLayer';
import { Connection } from '@couchbase-traces/common-utils/dist/types';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from '@/api';
import type { ConnectionFormValues } from '@/components/CouchbaseConnectionFields';

/** Legacy local-mode storage key; local app mode was removed in Phase 10. */
export const LOCAL_STORE_CONNECTIONS_KEY = 'cbt-local-connections';

export function dataStoreLinks(connections: { kind?: string }[] | undefined): {
  hasCouchbase: boolean;
} {
  const list = connections ?? [];
  return {
    hasCouchbase: list.some(connection => connection.kind === 'couchbase'),
  };
}

export function useConnections() {
  return useQuery<Connection[]>({
    queryKey: ['connections'],
    queryFn: () => cbtServer('connections').json(),
  });
}

export function useCreateConnection() {
  const queryClient = useQueryClient();

  return useMutation<
    { id: string },
    Error,
    { connection: Omit<Connection, 'id'> }
  >({
    mutationFn: async ({ connection }) => {
      const res = await cbtServer('connections', {
        method: 'POST',
        json: connection,
      }).json<{ id: string }>();

      return res;
    },
    onSuccess: () => {
      clearConnectionKindCache();
      queryClient.invalidateQueries({ queryKey: ['connections'] });
      queryClient.invalidateQueries({ queryKey: ['sources'] });
    },
  });
}

export function useUpdateConnection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({
      connection,
      id,
    }: {
      connection: Connection;
      id: string;
    }) => {
      await cbtServer(`connections/${id}`, {
        method: 'PUT',
        json: connection,
      });
    },
    onSuccess: () => {
      clearConnectionKindCache();
      queryClient.invalidateQueries({ queryKey: ['connections'] });
    },
  });
}

export type ConnectionTestResult = {
  success: boolean;
  error?: string;
  scopeWarning?: string;
};

export type ConnectionTestRequest = {
  kind: 'couchbase';
  host: string;
  username: string;
  password?: string;
  wanProfile?: boolean;
  tlsCaCertificate?: string;
  connectionId?: string;
};

/** Tests a Couchbase connection through `POST /couchbase/test`. */
export async function testConnectionByKind(
  request: ConnectionTestRequest,
): Promise<ConnectionTestResult> {
  const { kind: _kind, ...body } = request;
  const res = await cbtServer('couchbase/test', {
    method: 'POST',
    json: body,
    throwHttpErrors: false,
  }).json<{
    success: boolean;
    error?: SerializedQueryError;
    scopeWarning?: string;
  }>();
  return {
    success: res.success === true,
    error: res.error?.message,
    scopeWarning: res.scopeWarning,
  };
}

export function useConnectionCredentialScope(connectionId?: string) {
  return useQuery<{ scopeWarning: string | null }>({
    queryKey: ['connectionCredentialScope', connectionId],
    queryFn: () =>
      cbtServer(`connections/${connectionId}/credential-scope`, {
        throwHttpErrors: false,
      }).json<{ scopeWarning: string | null }>(),
    enabled: Boolean(connectionId),
    retry: false,
  });
}

export enum TestConnectionState {
  Loading = 'loading',
  Valid = 'valid',
  Invalid = 'invalid',
}

export function useTestConnection({
  getValues,
  connectionId,
  isNew,
}: {
  getValues: () => ConnectionFormValues;
  connectionId: string;
  isNew: boolean;
}) {
  const [testConnectionState, setTestConnectionState] =
    useState<TestConnectionState | null>(null);
  const [testedScopeWarning, setTestedScopeWarning] = useState<
    string | undefined
  >(undefined);

  const handleTestConnection = useCallback(async () => {
    const values = getValues();
    const { username } = values;
    const password = values.password ?? '';
    const host = values.host.trim();

    if (testConnectionState) {
      return;
    }

    setTestConnectionState(TestConnectionState.Loading);

    try {
      const result = await testConnectionByKind({
        kind: 'couchbase',
        host,
        username,
        password: password || undefined,
        wanProfile: values.wanProfile,
        tlsCaCertificate: values.tlsCaCertificate || undefined,
        connectionId: isNew ? undefined : connectionId,
      });
      if (result.success) {
        setTestConnectionState(TestConnectionState.Valid);
        setTestedScopeWarning(result.scopeWarning ?? '');
      } else {
        setTestConnectionState(TestConnectionState.Invalid);
        notifications.show({
          color: 'red',
          message: result.error || 'Connection test failed',
          autoClose: 5000,
        });
      }
    } catch (error: any) {
      const body = await error.response?.json();
      setTestConnectionState(TestConnectionState.Invalid);
      notifications.show({
        color: 'red',
        message: body?.error ?? 'Failed to test connection',
        autoClose: 5000,
      });
    }

    setTimeout(() => {
      setTestConnectionState(null);
    }, 2000);
  }, [getValues, testConnectionState, connectionId, isNew]);

  return {
    testConnectionState,
    testedScopeWarning,
    handleTestConnection,
  };
}

export function useTestConnectionByKind() {
  return useMutation<ConnectionTestResult, Error, ConnectionTestRequest>({
    mutationFn: testConnectionByKind,
  });
}

export type CollectionTestResult =
  | { success: true; sampleKeys: string[] }
  | { success: false; error: string };

export function useTestCouchbaseCollection() {
  return useMutation<
    CollectionTestResult,
    Error,
    { connectionId: string; bucket: string; scope: string; collection: string }
  >({
    mutationFn: async body => {
      const res = await cbtServer('couchbase/test-source', {
        method: 'POST',
        json: body,
        throwHttpErrors: false,
      }).json<
        | { success: true; sampleKeys: string[] }
        | { success: false; error?: SerializedQueryError }
      >();
      return res.success
        ? res
        : {
            success: false,
            error: res.error?.message ?? 'Collection test failed',
          };
    },
  });
}

export function useDeleteConnection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id }: { id: string }) => {
      await cbtServer(`connections/${id}`, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      clearConnectionKindCache();
      queryClient.invalidateQueries({ queryKey: ['connections'] });
    },
  });
}
