import request from 'supertest';

import {
  createMemoryStore,
  type MemoryStore,
} from '@/metadata/testing/memoryStore';

let memStore: MemoryStore;

jest.mock('@/metadata', () => ({
  getMetadataStore: () => memStore,
  metadataReadiness: () => ({ ready: true, state: 'ready' }),
}));

import { createOrgApiKey } from '@/controllers/orgApiKey';
import dataApiApp from '@/dataApi/app';
import { resetPasswordAuthLimiter } from '@/dataApi/passwordAuthGuard';

const basic = (user: string, pass: string) =>
  `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;

// Each password check is a slow hash (about 0.5 s on a CI runner), so the budget
// is small: the behavior under test does not depend on its size (D34).
const LIMIT = 6;

describe('Data API Basic password auth: rate limit, lockout and switch', () => {
  let teamId: string;
  let adminKey: string;
  const PASSWORD = 'StrongPass!123';

  beforeEach(async () => {
    process.env.CBT_AUTH_RATE_LIMIT_MAX = String(LIMIT);
    delete process.env.CBT_DATA_API_PASSWORD_AUTH;
    resetPasswordAuthLimiter();
    memStore = createMemoryStore();
    const team = await memStore.teams.create({
      name: 'Pw Team',
      isAdminTeam: false,
      roleIds: ['viewer'],
    });
    teamId = team._id;
    const user = await memStore.users.register(
      { email: 'ops@example.com', name: 'Ops', team: teamId },
      PASSWORD,
    );
    await memStore.memberships.add({
      teamId,
      userId: user._id,
      roleIds: ['admin'],
    });
    adminKey = (
      await createOrgApiKey(teamId, '000000000000000000000001', {
        description: 'admin',
        expiry: 'never',
        roleIds: ['admin'],
      })
    ).key;
  });

  afterEach(() => {
    delete process.env.CBT_AUTH_RATE_LIMIT_MAX;
    delete process.env.CBT_DATA_API_PASSWORD_AUTH;
  });

  it('answers 429 once bad passwords exceed the login budget', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < LIMIT + 10; i++) {
      const res = await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', `wrong-pass-${i}`));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, LIMIT).every(s => s === 401)).toBe(true);
    expect(statuses.slice(LIMIT).every(s => s === 429)).toBe(true);
  });

  it('locks the account for the correct password too, and sends Retry-After', async () => {
    for (let i = 0; i < LIMIT; i++) {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', `wrong-pass-${i}`))
        .expect(401);
    }
    const res = await request(dataApiApp)
      .get('/')
      .set('Authorization', basic('ops@example.com', PASSWORD))
      .expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.body.error.type).toBe('rejected_execution_exception');
  });

  it('limits by client address across different usernames', async () => {
    for (let i = 0; i < LIMIT; i++) {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic(`ghost-${i}@example.com`, 'whatever-pw'))
        .expect(401);
    }
    await request(dataApiApp)
      .get('/')
      .set('Authorization', basic('ops@example.com', PASSWORD))
      .expect(429);
  });

  it('keeps API keys working while password attempts are limited', async () => {
    for (let i = 0; i < LIMIT + 1; i++) {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', `wrong-pass-${i}`));
    }
    await request(dataApiApp)
      .get('/')
      .set('Authorization', basic('api_key', adminKey))
      .expect(200);
    await request(dataApiApp)
      .get('/')
      .set('Authorization', `Bearer ${adminKey}`)
      .expect(200);
  });

  it('does not count successful logins, and a success clears the account', async () => {
    for (let i = 0; i < LIMIT * 2; i++) {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', PASSWORD))
        .expect(200);
    }
    for (let i = 0; i < LIMIT - 1; i++) {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', 'bad-pass'))
        .expect(401);
    }
    await request(dataApiApp)
      .get('/')
      .set('Authorization', basic('ops@example.com', PASSWORD))
      .expect(200);
  });

  it('defaults to password auth on', async () => {
    await request(dataApiApp)
      .get('/')
      .set('Authorization', basic('ops@example.com', PASSWORD))
      .expect(200);
  });

  describe('CBT_DATA_API_PASSWORD_AUTH=false', () => {
    beforeEach(() => {
      process.env.CBT_DATA_API_PASSWORD_AUTH = 'false';
    });

    it('refuses Basic password auth with 401, even for the right password', async () => {
      const res = await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('ops@example.com', PASSWORD))
        .expect(401);
      expect(res.body.error.reason).toContain('disabled');
    });

    it('still accepts API keys over Basic, ApiKey and Bearer', async () => {
      await request(dataApiApp)
        .get('/')
        .set('Authorization', basic('api_key', adminKey))
        .expect(200);
      await request(dataApiApp)
        .get('/')
        .set('Authorization', `Bearer ${adminKey}`)
        .expect(200);
      await request(dataApiApp)
        .get('/')
        .set(
          'Authorization',
          `ApiKey ${Buffer.from(`:${adminKey}`).toString('base64')}`,
        )
        .expect(200);
    });

    it('does not spend the rate limit budget', async () => {
      for (let i = 0; i < 40; i++) {
        await request(dataApiApp)
          .get('/')
          .set('Authorization', basic('ops@example.com', `wrong-pass-${i}`))
          .expect(401);
      }
    });
  });
});
