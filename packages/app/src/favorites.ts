import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { cbtServer } from './api';

export type Favorite = {
  id: string;
  resourceType: 'dashboard' | 'savedSearch';
  resourceId: string;
};

async function fetchFavorites(): Promise<Favorite[]> {
  return cbtServer('favorites').json<Favorite[]>();
}

export function useFavorites() {
  return useQuery({
    queryKey: ['favorites'],
    queryFn: fetchFavorites,
    staleTime: 5_000,
  });
}

function buildOptimisticFavoriteCallbacks<TData>(
  queryClient: ReturnType<typeof useQueryClient>,
  applyOptimistic: (old: Favorite[] | undefined, data: TData) => Favorite[],
) {
  return {
    mutationKey: ['favorites'] as const,
    onMutate: async (data: TData) => {
      await queryClient.cancelQueries({ queryKey: ['favorites'] });
      const previous = queryClient.getQueryData<Favorite[]>(['favorites']);
      queryClient.setQueryData<Favorite[]>(['favorites'], old =>
        applyOptimistic(old, data),
      );
      return { previous };
    },
    onError: (
      _err: unknown,
      _data: TData,
      context: { previous: Favorite[] | undefined } | undefined,
    ) => {
      if (context !== undefined) {
        queryClient.setQueryData(['favorites'], context.previous);
      }
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey: ['favorites'] }) === 1) {
        queryClient.invalidateQueries({ queryKey: ['favorites'] });
      }
    },
  };
}

function useAddFavorite() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: {
      resourceType: Favorite['resourceType'];
      resourceId: string;
    }) =>
      cbtServer('favorites', {
        method: 'PUT',
        json: data,
      }).json<Favorite>(),
    ...buildOptimisticFavoriteCallbacks(queryClient, (old, data) => [
      ...(old ?? []),
      { id: `optimistic-${data.resourceType}-${data.resourceId}`, ...data },
    ]),
  });
}

function useRemoveFavorite() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (data: {
      resourceType: Favorite['resourceType'];
      resourceId: string;
    }) =>
      cbtServer(`favorites/${data.resourceType}/${data.resourceId}`, {
        method: 'DELETE',
      }).json<void>(),
    ...buildOptimisticFavoriteCallbacks(queryClient, (old, data) =>
      (old ?? []).filter(
        f =>
          !(
            f.resourceType === data.resourceType &&
            f.resourceId === data.resourceId
          ),
      ),
    ),
  });
}

export function useToggleFavorite(
  resourceType: Favorite['resourceType'],
  resourceId: string,
) {
  const { data: favorites } = useFavorites();
  const addFavorite = useAddFavorite();
  const removeFavorite = useRemoveFavorite();

  const isFavorited =
    favorites?.some(
      f => f.resourceType === resourceType && f.resourceId === resourceId,
    ) ?? false;

  const toggleFavorite = () => {
    if (isFavorited) {
      removeFavorite.mutate({ resourceType, resourceId });
    } else {
      addFavorite.mutate({ resourceType, resourceId });
    }
  };

  return { isFavorited, toggleFavorite };
}
