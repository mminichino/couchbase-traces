import { pageCollection } from '@/metadata/migrations/paging';
import { AlertDocSchema } from '@/metadata/schemas/alert';
import type { MetadataStore } from '@/metadata/types';

export const ALERT_RUN_AS_UNRESOLVED = 'alert.run_as.unresolved';
/** Keeps the audit entry's size bounded on very large installs. */
const UNRESOLVED_ID_SAMPLE = 100;

/**
 * Alerts created before `runAs` existed evaluate with no row or field
 * security. Backfills `runAs` with the creator so scheduled evaluation runs
 * under that principal's privileges. An alert whose creator no longer exists
 * is left unset and counted: guessing another principal would widen or
 * narrow access silently.
 */
export async function backfillAlertRunAs(
  store: MetadataStore,
): Promise<{ alertsBackfilled: number; alertsUnresolved: number }> {
  let alertsBackfilled = 0;
  let alertsUnresolved = 0;
  const unresolvedIds: string[] = [];
  const known = new Map<string, boolean>();
  const userExists = async (id: string) => {
    if (!known.has(id)) known.set(id, (await store.users.getById(id)) != null);
    return known.get(id) === true;
  };

  for await (const page of pageCollection<unknown>(store.find, 'alerts', {
    present: ['team'],
  })) {
    for (const row of page) {
      const raw = row.value;
      const parsed = AlertDocSchema.safeParse(raw);
      if (!parsed.success || parsed.data.runAs) continue;
      if (typeof raw !== 'object' || raw === null) continue;
      const creator = parsed.data.createdBy;
      if (!creator || !(await userExists(creator))) {
        alertsUnresolved += 1;
        if (unresolvedIds.length < UNRESOLVED_ID_SAMPLE) {
          unresolvedIds.push(row.key);
        }
        continue;
      }
      // Raw document, not the parsed one, so no schema default is written back.
      await store.kv.upsert('alerts', row.key, {
        ...raw,
        runAs: creator,
      });
      alertsBackfilled += 1;
    }
  }
  if (alertsUnresolved > 0) {
    // These keep evaluating without row or field security. Say so, rather
    // than leaving it to a count in the startup log.
    await store.auditLogs.append({
      actorType: 'system',
      action: ALERT_RUN_AS_UNRESOLVED,
      outcome: 'error',
      targetType: 'alert',
      details: {
        alertsUnresolved,
        sampleAlertIds: unresolvedIds,
        guidance:
          'The creator no longer exists. Re-save each alert as a current user to set its run-as principal.',
      },
    });
  }
  return { alertsBackfilled, alertsUnresolved };
}
