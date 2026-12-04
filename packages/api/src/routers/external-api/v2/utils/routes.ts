import express from 'express';
import { z } from 'zod';

import { processRequestWithEnhancedErrors } from '@/utils/enhancedErrors';
import { getPagination, paginationMeta } from '@/utils/pagination';
import { idSchema } from '@/utils/zod';

export const idParamsSchema = z.object({ id: idSchema });

export const validateIdParam = processRequestWithEnhancedErrors({
  params: idParamsSchema,
});

export function requireExternalTeamJson(
  req: express.Request,
  res: express.Response,
): string | null {
  const teamId = req.user?.team;
  if (teamId == null) {
    res.status(403).json({ message: 'Forbidden' });
    return null;
  }
  return teamId.toString();
}

export function requireExternalTeamStatus(
  req: express.Request,
  res: express.Response,
): string | null {
  const teamId = req.user?.team;
  if (teamId == null) {
    res.sendStatus(403);
    return null;
  }
  return teamId.toString();
}

export function sendZodValidationFailure(
  res: express.Response,
  error: z.ZodError,
) {
  return res.json({
    valid: false,
    errors: error.issues.map(i => ({
      path: i.path.join('.'),
      message: i.message,
    })),
    normalized: null,
  });
}

export async function sendPaginatedExternalList<TDoc, TOut>(
  req: express.Request,
  res: express.Response,
  storeCollection: {
    list: (
      team: string,
      filter: Record<string, never>,
      opts: { limit: number; offset: number },
    ) => Promise<TDoc[]>;
    count: (team: string) => Promise<number>;
  },
  mapDocs: (docs: TDoc[]) => TOut[],
  resourceName: string,
) {
  const team = requireExternalTeamJson(req, res);
  if (team == null) return;
  const { limit, offset } = getPagination(req.query);
  // Creation order (id order) keeps offset paging stable across requests.
  const [docs, total] = await Promise.all([
    storeCollection.list(team, {}, { limit, offset }),
    storeCollection.count(team),
  ]);
  // Surface the full count at the HTTP layer too, so a client that reads
  // headers but not the `meta` body can still detect truncation.
  res.set('X-Total-Count', String(total));
  return res.json({
    data: mapDocs(docs),
    meta: paginationMeta({ limit, offset }, total, resourceName),
  });
}
