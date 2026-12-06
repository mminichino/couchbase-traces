import {
  assertNotBinaryContent,
  SpoofedOrBinaryFileError,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { serializeCsvCellValue } from '@couchbase-traces/common-utils/dist/reporting';
import { WebhookService } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import app from '@/api-app';
import { sanitizeReturnTo } from '@/auth/sso/policy';
import { assertSafeIdpUrl, SsoSsrfError } from '@/auth/sso/ssrfGuard';
import { formatErrorsCsv } from '@/fileUpload/tempStorage';
import { setMetadataStoreForTests } from '@/metadata';
import { createMemoryStore } from '@/metadata/testing/memoryStore';
import { mintRenderToken } from '@/reporting/renderTokens';
import { validateWebhookUrl } from '@/utils/validators';

describe('Phase A11 security checklist: CSRF, session fixation, redirects, SSRF, sniffing, CSV & rate limits', () => {
  const prevAuthMax = process.env.CBT_AUTH_RATE_LIMIT_MAX;
  const prevDataMax = process.env.CBT_DATA_API_RATE_LIMIT_MAX;

  afterEach(() => {
    setMetadataStoreForTests(null);
    if (prevAuthMax === undefined) {
      delete process.env.CBT_AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.CBT_AUTH_RATE_LIMIT_MAX = prevAuthMax;
    }
    if (prevDataMax === undefined) {
      delete process.env.CBT_DATA_API_RATE_LIMIT_MAX;
    } else {
      process.env.CBT_DATA_API_RATE_LIMIT_MAX = prevDataMax;
    }
  });

  it('rotates session cookie on login (session fixation defense) and blocks cross-site CSRF on state-changing routes', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.createInitialAdmin({ name: 'Admin' });
    await store.users.register(
      {
        email: 'sec-admin@acme.io',
        team: team._id,
        isSuperuser: true,
      },
      'StrongPass123!',
    );

    // 1. Pre-seed an attacker-known session cookie and verify login rotates the session ID
    const preAuthSid = 's%3Aattacker-fixed-session-id.invalidSig';
    const loginRes = await request(app)
      .post('/login/password')
      .set('Cookie', `connect.sid=${preAuthSid}`)
      .send({ email: 'sec-admin@acme.io', password: 'StrongPass123!' })
      .expect(303);

    const setCookies = loginRes.headers['set-cookie'];
    const cookieList = Array.isArray(setCookies)
      ? setCookies
      : setCookies
        ? [setCookies]
        : [];
    expect(cookieList.length).toBeGreaterThan(0);
    expect(cookieList[0]).toContain('connect.sid');
    expect(cookieList[0]).not.toContain('attacker-fixed-session-id');
    expect(cookieList[0].toLowerCase()).toContain('samesite=lax');
    expect(cookieList[0].toLowerCase()).toContain('httponly');

    const authedCookie = cookieList.map(c => c.split(';')[0]).join('; ');

    // 2. Cross-origin Origin header on state-changing session routes -> 403 csrf_blocked
    const csrfPostDash = await request(app)
      .post('/dashboards')
      .set('Cookie', authedCookie)
      .set('Origin', 'https://evil.attacker.example')
      .send({ name: 'CSRF Injected', tiles: [], tags: [] })
      .expect(403);
    expect(csrfPostDash.body.error).toBe('csrf_blocked');

    // 3. Sandboxed Origin: null -> 403
    await request(app)
      .put('/team/name')
      .set('Cookie', authedCookie)
      .set('Origin', 'null')
      .send({ name: 'Owned Team' })
      .expect(403);

    // 4. Sec-Fetch-Site: cross-site without trusted Origin -> 403
    await request(app)
      .post('/webhooks')
      .set('Cookie', authedCookie)
      .set('Sec-Fetch-Site', 'cross-site')
      .send({
        name: 'CSRF Hook',
        service: 'generic',
        url: 'https://hooks.acme.example/test',
      })
      .expect(403);

    // 5. Same-host Origin succeeds
    const legitimateHost = await request(app)
      .post('/dashboards')
      .set('Cookie', authedCookie)
      .set('Host', 'traces.acme.internal:8000')
      .set('Origin', 'http://traces.acme.internal:8000')
      .send({ name: 'Legitimate Dashboard', tiles: [], tags: [] })
      .expect(200);
    expect(legitimateHost.body.name).toBe('Legitimate Dashboard');
  });

  it('neutralizes open-redirect vectors across local and SSO returnTo parameters', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.createInitialAdmin({ name: 'Admin' });
    await store.users.register(
      { email: 'redir@acme.io', team: team._id, isSuperuser: true },
      'StrongPass123!',
    );

    const hostilePayloads = [
      'https://evil.example/phish',
      'http://evil.example/phish',
      '//evil.example/phish',
      '///evil.example/phish',
      '/\\evil.example/phish',
      '/https://evil.example',
      'javascript:alert(1)',
      '/search\r\nLocation: https://evil.example',
      '/login?next=https://evil.example',
    ];

    for (const payload of hostilePayloads) {
      const sanitized = sanitizeReturnTo(payload, '/');
      if (payload === '/https://evil.example') {
        expect(sanitized.startsWith('/')).toBe(true);
        expect(sanitized.startsWith('//')).toBe(false);
      } else {
        expect(sanitized).toBe('/');
      }
    }

    const res = await request(app)
      .post('/login/password?returnTo=//evil.example/steal')
      .send({ email: 'redir@acme.io', password: 'StrongPass123!' })
      .expect(303);
    expect(res.headers.location).not.toContain('evil.example');
  });

  it('blocks SSRF targets on both IdP URLs and alert webhook URLs', async () => {
    const ssrfUrls = [
      'http://127.0.0.1:8080/.well-known/openid-configuration',
      'https://[::1]/idp/metadata',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/idp',
      'https://172.16.10.4/idp',
      'https://192.168.1.20/idp',
      'file:///etc/passwd',
    ];

    for (const badUrl of ssrfUrls) {
      await expect(assertSafeIdpUrl(badUrl)).rejects.toBeInstanceOf(
        SsoSsrfError,
      );
      expect(() =>
        validateWebhookUrl({ service: WebhookService.Generic, url: badUrl }),
      ).toThrow();
    }
  });

  it('rejects binary/spoofed uploads and escapes CSV formula injection in exports & error logs', () => {
    // Magic-byte & binary content sniffing
    expect(() =>
      assertNotBinaryContent(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])),
    ).toThrow(SpoofedOrBinaryFileError); // ZIP
    expect(() =>
      assertNotBinaryContent(Buffer.from('%PDF-1.7\n1 0 obj\n', 'utf8')),
    ).toThrow(SpoofedOrBinaryFileError); // PDF
    expect(() =>
      assertNotBinaryContent(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01])),
    ).toThrow(SpoofedOrBinaryFileError); // ELF
    expect(() =>
      assertNotBinaryContent(Buffer.from('col1,col2\nval1,\x00val2', 'utf8')),
    ).toThrow(SpoofedOrBinaryFileError); // NUL byte

    // CSV formula injection escaping
    for (const formula of [
      "=CMD|' /C calc'!A0",
      '+SUM(A1:A2)',
      "-2+3+cmd|' /C calc'!A0",
      "@SUM(1+1)*cmd|' /C calc'!A0",
      '\t=1+1',
      '\r=1+1',
    ]) {
      expect(serializeCsvCellValue(formula, true).startsWith("'")).toBe(true);
    }

    const errCsv = formatErrorsCsv([
      {
        line: 2,
        message: '=HYPERLINK("https://evil.example","Click")',
        raw: "+cmd|' /C calc'!A0,extra",
      },
    ]);
    expect(errCsv).toContain(
      '\'=HYPERLINK(""https://evil.example"",""Click"")',
    );
    expect(errCsv).toContain("'+cmd|' /C calc'!A0,extra");
  });

  it('confines render tokens strictly to single-dashboard read endpoints and enforces login + Data API rate limits', async () => {
    const store = createMemoryStore();
    setMetadataStoreForTests(store);

    const team = await store.teams.createInitialAdmin({ name: 'Admin' });
    const user = await store.users.register(
      { email: 'rt@acme.io', team: team._id, isSuperuser: true },
      'StrongPass123!',
    );
    const dashAllowed = await store.dashboards.create(team._id, {
      name: 'Allowed PDF Dash',
      tiles: [],
      tags: [],
    });
    const dashOther = await store.dashboards.create(team._id, {
      name: 'Other Dash',
      tiles: [],
      tags: [],
    });

    const rt = await mintRenderToken(
      {
        jobId: 'job-sec-1',
        dashboardId: dashAllowed._id,
        teamId: team._id,
        userId: user._id,
        ttlSeconds: 60,
      },
      store.kv,
    );

    const agent = request.agent(app);
    await agent
      .post('/reports/render-session')
      .send({ token: rt.token })
      .expect(200);

    // Allowed: target dashboard exists in /dashboards filtered list
    const dashList = await agent.get('/dashboards').expect(200);
    expect(dashList.body).toEqual([
      expect.objectContaining({ _id: dashAllowed._id }),
    ]);
    // Denied: sibling dashboard by ID, dashboard mutation, security admin, webhooks
    await agent.get(`/dashboards/${dashOther._id}`).expect(403);
    await agent
      .post('/dashboards')
      .send({ name: 'Nope', tiles: [], tags: [] })
      .expect(403);
    await agent.get('/security/users').expect(403);
    await agent.get('/webhooks').expect(403);

    // Rate limit on login
    process.env.CBT_AUTH_RATE_LIMIT_MAX = '3';
    for (let i = 0; i < 3; i++) {
      await request(app)
        .post('/login/password')
        .set('X-Forwarded-For', '203.0.113.77')
        .send({ email: 'rt@acme.io', password: 'wrong' });
    }
    const throttledLogin = await request(app)
      .post('/login/password')
      .set('X-Forwarded-For', '203.0.113.77')
      .send({ email: 'rt@acme.io', password: 'wrong' });
    expect(throttledLogin.status).toBe(429);

    // Rate limit on Data API
    process.env.CBT_DATA_API_RATE_LIMIT_MAX = '2';
    for (let i = 0; i < 2; i++) {
      await request(app)
        .get('/api/v2/data/')
        .set('Authorization', `Bearer ${user.accessKey}`);
    }
    const throttledDataApi = await request(app)
      .get('/api/v2/data/')
      .set('Authorization', `Bearer ${user.accessKey}`);
    expect(throttledDataApi.status).toBe(429);
  });
});
