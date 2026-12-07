import {
  ALERT_RUN_AS_UNRESOLVED,
  backfillAlertRunAs,
} from '@/metadata/migrations/v7AlertRunAs';
import { AlertSource, AlertThresholdType } from '@/metadata/schemas/alert';
import { createMemoryStore } from '@/metadata/testing/memoryStore';

const TEAM = '665a8f000000000000000001';
const USER = '665a8f000000000000000011';
const GONE = '665a8f0000000000000000ff';
const AT = '2026-06-01T00:10:00.000Z';

const alert = (createdBy: string | undefined, runAs?: string) => ({
  team: TEAM,
  threshold: 5,
  interval: '5m',
  thresholdType: AlertThresholdType.ABOVE,
  source: AlertSource.SAVED_SEARCH,
  savedSearch: '665a8f0000000000000000a1',
  state: 'OK',
  createdBy,
  runAs,
  createdAt: AT,
  updatedAt: AT,
});

describe('alert runAs backfill (N2)', () => {
  it('backfills the creator, leaves set values alone, and audits the unresolvable', async () => {
    const store = createMemoryStore();
    await store.kv.insert('users', USER, {
      email: 'a@acme.io',
      team: TEAM,
      accessKey: '99999999-4444-4555-8666-777777777777',
      isVirtual: false,
      createdAt: AT,
      updatedAt: AT,
    });
    await store.kv.insert('alerts', '665a8f0000000000000000b1', alert(USER));
    await store.kv.insert(
      'alerts',
      '665a8f0000000000000000b2',
      alert(USER, 'someone-else'),
    );
    await store.kv.insert('alerts', '665a8f0000000000000000b3', alert(GONE));
    await store.kv.insert(
      'alerts',
      '665a8f0000000000000000b4',
      alert(undefined),
    );

    expect(await backfillAlertRunAs(store)).toEqual({
      alertsBackfilled: 1,
      alertsUnresolved: 2,
    });

    const runAs = async (id: string) =>
      (
        await store.kv.get<{ runAs?: string }>(
          'alerts',
          `665a8f0000000000000000${id}`,
        )
      )?.value.runAs;
    expect(await runAs('b1')).toBe(USER);
    expect(await runAs('b2')).toBe('someone-else');
    expect(await runAs('b3')).toBeUndefined();

    const audit = await store.auditLogs.query({ limit: 20, offset: 0 });
    expect(audit.data.map(a => a.action)).toContain(ALERT_RUN_AS_UNRESOLVED);

    // Rerun: nothing left to backfill.
    expect(await backfillAlertRunAs(store)).toMatchObject({
      alertsBackfilled: 0,
    });
  });
});
