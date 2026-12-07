import { reencryptStoredSecrets } from '@/metadata/migrations/v7Secrets';
import {
  buildTeamNameIndex,
  rewriteTeamNames,
} from '@/metadata/migrations/v7TeamIdFilters';
import { WebhookService } from '@/metadata/schemas/webhook';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

const TEAM = '665a8f000000000000000001';
const ID = (n: number) => `665c${n.toString(16).padStart(20, '0')}`;

beforeAll(() => {
  registerTokenEncryptionProvider(
    createAesGcmProvider('rest-aes', () => Buffer.alloc(32, 5)),
  );
});
afterEach(() => setActiveTokenEncryptionProvider('none'));

describe('secrets at rest (C3)', () => {
  beforeEach(() => setActiveTokenEncryptionProvider('rest-aes'));

  it('stores connection secrets encrypted and returns them only on request', async () => {
    const store = createMemoryStore();
    const made = await store.connections.create(TEAM, {
      name: 'c',
      host: 'couchbase://h',
      username: 'u',
      password: 'pw',
      tlsCaCertificate: 'PEM',
      monitorPassword: 'mon',
    });

    const raw = (await store.kv.get<Record<string, string>>(
      'connections',
      made._id,
    ))!.value;
    for (const f of ['password', 'tlsCaCertificate', 'monitorPassword']) {
      expect(Reflect.get(raw, f)).toMatch(/^v1:rest-aes:/);
    }
    expect(made.password).toBeUndefined();
    const full = await store.connections.getWithSecrets(made._id);
    expect(full).toMatchObject({
      password: 'pw',
      tlsCaCertificate: 'PEM',
      monitorPassword: 'mon',
    });

    await store.connections.update(TEAM, made._id, { password: 'pw2' });
    const rawAfter = (await store.kv.get<Record<string, string>>(
      'connections',
      made._id,
    ))!.value;
    expect(rawAfter.password).toMatch(/^v1:rest-aes:/);
    expect((await store.connections.getWithSecrets(made._id))?.password).toBe(
      'pw2',
    );
  });

  it('stores webhook secrets encrypted and decrypts on every read path', async () => {
    const store = createMemoryStore();
    const hook = await store.webhooks.create(TEAM, {
      service: WebhookService.Generic,
      name: 'h',
      url: 'https://example.com/h',
      secret: 's1',
      previousSecret: 's0',
    });
    expect(hook).toMatchObject({ secret: 's1', previousSecret: 's0' });

    const raw = (await store.kv.get<Record<string, string>>(
      'webhooks',
      hook._id,
    ))!.value;
    expect(raw.secret).toMatch(/^v1:rest-aes:/);
    expect(raw.previousSecret).toMatch(/^v1:rest-aes:/);

    expect((await store.webhooks.get(TEAM, hook._id))?.secret).toBe('s1');
    expect((await store.webhooks.list(TEAM))[0].secret).toBe('s1');
    expect(
      (await store.webhooks.getMany(TEAM, [hook._id])).get(hook._id)?.secret,
    ).toBe('s1');

    const updated = await store.webhooks.update(TEAM, hook._id, {
      set: { secret: 's2' },
    });
    expect(updated).toMatchObject({ status: 'ok', webhook: { secret: 's2' } });
    const rawNext = (await store.kv.get<Record<string, string>>(
      'webhooks',
      hook._id,
    ))!.value;
    expect(rawNext.secret).toMatch(/^v1:rest-aes:/);
  });

  it('re-encrypts plain text and v1:none: secrets, including SSO, and then does nothing', async () => {
    const store = createMemoryStore();
    await store.kv.insert('connections', ID(1), {
      team: TEAM,
      name: 'a',
      host: 'h',
      username: 'u',
      kind: 'couchbase',
      password: 'plain',
      monitorPassword: 'v1:none:mon',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    await store.kv.insert('webhooks', ID(2), {
      team: TEAM,
      service: 'generic',
      name: 'w',
      url: 'https://e.com',
      secret: 'v1:none:sec',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });
    await store.kv.insert('auth_providers', ID(3), {
      type: 'oidc',
      name: 'o',
      order: 0,
      oidc: { clientSecretCiphertext: 'v1:none:oidc-secret' },
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });

    const first = await reencryptStoredSecrets(store);
    expect(first).toMatchObject({ docsUpdated: 3, fieldsEncrypted: 4 });

    const all = JSON.stringify([
      await store.kv.get('connections', ID(1)),
      await store.kv.get('webhooks', ID(2)),
      await store.kv.get('auth_providers', ID(3)),
    ]);
    expect(all).not.toContain('v1:none:');
    expect(all).not.toContain('plain');
    expect(all).not.toContain('oidc-secret');

    expect(await reencryptStoredSecrets(store)).toMatchObject({
      docsUpdated: 0,
      fieldsEncrypted: 0,
    });
  });

  it('leaves rows alone while no key is configured', async () => {
    setActiveTokenEncryptionProvider('none');
    const store = createMemoryStore();
    await store.kv.insert('webhooks', ID(2), {
      team: TEAM,
      service: 'generic',
      name: 'w',
      url: 'https://e.com',
      secret: 'plain',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
    });

    expect(await reencryptStoredSecrets(store)).toMatchObject({
      docsUpdated: 0,
    });
    expect(
      (await store.kv.get<{ secret: string }>('webhooks', ID(2)))?.value.secret,
    ).toBe('plain');
  });
});

describe('row filter team name rewrite (M10)', () => {
  const index = buildTeamNameIndex([
    { id: 'tid-1', name: 'Analysts' },
    { id: 'tid-2', name: 'Ops' },
    { id: 'tid-3', name: 'Dup' },
    { id: 'tid-4', name: 'Dup' },
  ]);

  it('rewrites quoted literals that are exactly a team name', () => {
    const r = rewriteTeamNames(`team = 'Analysts' OR team = "Ops"`, index);

    expect(r.expression).toBe(`team = 'tid-1' OR team = "tid-2"`);
    expect(r.rewritten).toHaveLength(2);
  });

  it('rewrites team names inside IN lists and Lucene field queries', () => {
    expect(
      rewriteTeamNames(`d.teamName IN ['Analysts', 'Ops', 'x']`, index)
        .expression,
    ).toBe(`d.teamName IN ['tid-1', 'tid-2', 'x']`);
    expect(rewriteTeamNames('team:"Analysts"', index).expression).toBe(
      'team:"tid-1"',
    );
  });

  it('does not touch a team name compared with a non-team field', () => {
    const r = rewriteTeamNames(`ServiceName = 'Ops'`, index);

    expect(r.expression).toBe(`ServiceName = 'Ops'`);
    expect(r.rewritten).toEqual([]);
  });

  it('leaves unrelated literals and identifiers untouched', () => {
    const r = rewriteTeamNames(
      `ServiceName = 'checkout' AND Analysts = 1`,
      index,
    );

    expect(r.expression).toBe(`ServiceName = 'checkout' AND Analysts = 1`);
    expect(r.rewritten).toEqual([]);
  });

  it('reports ambiguous names without rewriting them', () => {
    const r = rewriteTeamNames(`team = 'Dup'`, index);

    expect(r.expression).toBe(`team = 'Dup'`);
    expect(r.ambiguousNames).toEqual(['Dup']);
  });

  it('flags {{user.teams}} filters for review without editing them', () => {
    const r = rewriteTeamNames('team IN {{user.teams}}', index);

    expect(r.usesUserTeams).toBe(true);
    expect(r.expression).toBe('team IN {{user.teams}}');
  });

  it('is a no-op on its own output', () => {
    const once = rewriteTeamNames(`team = 'Analysts'`, index).expression;

    expect(rewriteTeamNames(once, index).rewritten).toEqual([]);
  });
});
