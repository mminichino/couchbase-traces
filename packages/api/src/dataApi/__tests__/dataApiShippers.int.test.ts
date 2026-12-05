import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

import { buildFeaturesMap } from '@couchbase-traces/common-utils/dist/rbac';
import { SourceKind } from '@couchbase-traces/common-utils/dist/types';
import request from 'supertest';

import { createOrgApiKey } from '@/controllers/orgApiKey';
import { createSource } from '@/controllers/sources';
import {
  DEFAULT_DATABASE,
  DEFAULT_LOGS_TABLE,
  getLoggedInAgent,
  getServer,
} from '@/fixtures';
import { getMetadataStore } from '@/metadata';
import { TEST_COUCHBASE_CONNECTION } from '@/testCouchbaseConnection';

const FLUENT_BIT_IMAGE = 'fluent/fluent-bit:3.2.2';
const VECTOR_IMAGE = 'timberio/vector:0.42.0-alpine';
const IS_LINUX = process.platform === 'linux';
const SHIPPER_TARGET_HOST = IS_LINUX ? '127.0.0.1' : 'host.docker.internal';
const DOCKER_NET_ARGS = IS_LINUX
  ? ['--network=host']
  : ['--add-host=host.docker.internal:host-gateway'];

function runProcess(
  cmd: string,
  args: string[],
  opts?: { input?: string; env?: Record<string, string> },
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: opts?.env ? { ...process.env, ...opts.env } : process.env,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on('data', (c: Buffer) => stderrChunks.push(c));
    child.on('error', reject);
    child.on('close', code => {
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(
          new Error(
            `${cmd} ${args.join(' ')} exited with code ${String(code)}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      }
    });
    if (opts?.input !== undefined) {
      child.stdin.end(opts.input);
    } else {
      child.stdin.end();
    }
  });
}

describe('Data API shipper E2E containers (Fluent Bit & Vector)', () => {
  const server = getServer();

  beforeAll(async () => {
    await server.start();
    const dataSrv = server.getDataApiServer();
    if (dataSrv && !dataSrv.listening) {
      await once(dataSrv, 'listening');
    }
    await runProcess('docker', ['info']);
    for (const img of [FLUENT_BIT_IMAGE, VECTOR_IMAGE]) {
      try {
        await runProcess('docker', ['image', 'inspect', img]);
      } catch {
        await runProcess('docker', ['pull', '--quiet', img]);
      }
    }
  }, 180_000);

  beforeEach(async () => {
    await server.clearDBs();
  });

  afterAll(async () => {
    await server.stop();
  });

  function getDataApiPort(): number {
    const dataSrv = server.getDataApiServer();
    if (!dataSrv) {
      throw new Error('Data API listener is not enabled');
    }
    const addr = dataSrv.address();
    if (!addr || typeof addr !== 'object' || typeof addr.port !== 'number') {
      throw new Error('Data API listener has no bound port');
    }
    return addr.port;
  }

  async function setupShipperTarget(alias: string) {
    const { team, user } = await getLoggedInAgent(server);
    const conn = await getMetadataStore().connections.create(team._id, {
      name: 'Shipper CB',
      kind: 'couchbase',
      host: TEST_COUCHBASE_CONNECTION.host,
      username: TEST_COUCHBASE_CONNECTION.username,
      password: TEST_COUCHBASE_CONNECTION.password,
    });
    await createSource(team._id, {
      kind: SourceKind.Log,
      name: `Shipper ${alias}`,
      alias,
      connection: conn._id,
      from: {
        databaseName: DEFAULT_DATABASE,
        tableName: DEFAULT_LOGS_TABLE,
      },
      timestampValueExpression: 'Timestamp',
      defaultTableSelectExpression: 'Timestamp, msg, seq',
      allowMissingTimestamp: true,
    });
    const shipperRole = await getMetadataStore().roles.create({
      name: `${alias}-append-only`,
      description: 'Append-only shipper role',
      features: buildFeaturesMap('none'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [{ sourcePatterns: [alias], privileges: ['createDoc'] }],
      systemKeyspaces: false,
    });
    const { key: ingestKey } = await createOrgApiKey(team._id, user._id, {
      description: `${alias}-shipper`,
      expiry: '30d',
      roleIds: [shipperRole._id],
    });
    const { key: readerKey } = await createOrgApiKey(team._id, user._id, {
      description: `${alias}-reader`,
      expiry: '30d',
      roleIds: ['viewer'],
    });
    return {
      ingestKey,
      readerKey,
      dataApi: request(server.getDataApiServer()!),
    };
  }

  it('ships fixed JSON log lines from Fluent Bit container and verifies exact counts & fields', async () => {
    const alias = 'fluentbit-e2e';
    const { ingestKey, readerKey, dataApi } = await setupShipperTarget(alias);
    const port = getDataApiPort();
    const runId = randomUUID();
    const svcTag = `edge-proxy-${runId}`;
    const volName = `cbt-fb-${runId}`;
    await runProcess('docker', ['volume', 'create', volName]);

    try {
      const records = Array.from({ length: 12 }, (_, idx) => ({
        msg: `fluent-bit-record-${runId}-${idx}`,
        seq: idx + 1,
        service: svcTag,
      }));
      const fbLog = `${records.map(r => JSON.stringify(r)).join('\n')}\n`;
      const fbConf = [
        '[SERVICE]',
        '    Flush        1',
        '    Daemon       Off',
        '    Log_Level    error',
        '    Parsers_File /fluent-bit/etc/parsers.conf',
        '',
        '[INPUT]',
        '    Name           tail',
        '    Path           /work/input.log',
        '    Parser         json',
        '    Read_From_Head On',
        '    Exit_On_Eof    On',
        '',
        '[OUTPUT]',
        '    Name               es',
        '    Match              *',
        `    Host               ${SHIPPER_TARGET_HOST}`,
        `    Port               ${port}`,
        `    Index              ${alias}`,
        '    Suppress_Type_Name On',
        '    Write_Operation    create',
        '    HTTP_User          api_key',
        `    HTTP_Passwd        ${ingestKey}`,
        '',
      ].join('\n');

      await runProcess(
        'docker',
        [
          'run',
          '--rm',
          '-e',
          'FB_LOG',
          '-e',
          'FB_CONF',
          '-v',
          `${volName}:/work`,
          '--entrypoint',
          'sh',
          VECTOR_IMAGE,
          '-c',
          'printf "%s" "$FB_LOG" > /work/input.log && printf "%s" "$FB_CONF" > /work/fluent-bit.conf && chmod -R a+rX /work',
        ],
        { env: { FB_LOG: fbLog, FB_CONF: fbConf } },
      );

      await runProcess('docker', [
        'run',
        '--rm',
        ...DOCKER_NET_ARGS,
        '-v',
        `${volName}:/work:ro`,
        FLUENT_BIT_IMAGE,
        '/fluent-bit/bin/fluent-bit',
        '-c',
        '/work/fluent-bit.conf',
      ]);

      const totalCount = await dataApi
        .post(`/${alias}/_count?refresh=true`)
        .set('Authorization', `Bearer ${readerKey}`)
        .send({ query: { term: { service: svcTag } } })
        .expect(200);
      expect(totalCount.body.count).toBe(12);

      const specificCount = await dataApi
        .post(`/${alias}/_count`)
        .set('Authorization', `Bearer ${readerKey}`)
        .send({ query: { term: { msg: `fluent-bit-record-${runId}-7` } } })
        .expect(200);
      expect(specificCount.body.count).toBe(1);
    } finally {
      await runProcess('docker', ['volume', 'rm', '-f', volName]).catch(
        () => undefined,
      );
    }
  }, 120_000);

  it('ships fixed JSON log lines from Vector container and verifies exact counts & fields', async () => {
    const alias = 'vector-e2e';
    const { ingestKey, readerKey, dataApi } = await setupShipperTarget(alias);
    const port = getDataApiPort();

    const runId = randomUUID();
    const svcTag = `payment-worker-${runId}`;
    const records = Array.from({ length: 15 }, (_, idx) => ({
      msg: `vector-record-${runId}-${idx}`,
      seq: idx + 100,
      service: svcTag,
    }));
    const stdinLines = `${records.map(r => JSON.stringify(r)).join('\n')}\n`;

    const vecConf = [
      '[sources.in]',
      'type = "stdin"',
      'decoding.codec = "json"',
      '',
      '[transforms.to_bulk]',
      'type = "remap"',
      'inputs = ["in"]',
      "source = '''",
      'payload = encode_json(.)',
      '. = {"message": "{\\"create\\":{}}\\n" + payload}',
      "'''",
      '',
      '[sinks.out]',
      'type = "http"',
      'inputs = ["to_bulk"]',
      `uri = "http://${SHIPPER_TARGET_HOST}:${port}/${alias}/_bulk"`,
      'method = "post"',
      'encoding.codec = "text"',
      'framing.method = "newline_delimited"',
      'request.headers."Content-Type" = "application/x-ndjson"',
      'auth.strategy = "bearer"',
      `auth.token = "${ingestKey}"`,
      '',
    ].join('\n');

    await runProcess(
      'docker',
      [
        'run',
        '--rm',
        '-i',
        ...DOCKER_NET_ARGS,
        '-e',
        'VEC_CONF',
        '--entrypoint',
        'sh',
        VECTOR_IMAGE,
        '-c',
        'printf "%s" "$VEC_CONF" > /tmp/vector.toml && exec vector --config /tmp/vector.toml --quiet',
      ],
      { input: stdinLines, env: { VEC_CONF: vecConf } },
    );

    const totalCount = await dataApi
      .post(`/${alias}/_count?refresh=true`)
      .set('Authorization', `Bearer ${readerKey}`)
      .send({ query: { term: { service: svcTag } } })
      .expect(200);
    expect(totalCount.body.count).toBe(15);

    const rangeCount = await dataApi
      .post(`/${alias}/_count`)
      .set('Authorization', `Bearer ${readerKey}`)
      .send({
        query: {
          bool: {
            filter: [
              { term: { service: svcTag } },
              { range: { seq: { gte: 110 } } },
            ],
          },
        },
      })
      .expect(200);
    expect(rangeCount.body.count).toBe(5);
  }, 120_000);
});
