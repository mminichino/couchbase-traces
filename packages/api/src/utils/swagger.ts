import { Application } from 'express';
import fs from 'fs';
import path from 'path';
import swaggerJsdoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';

const REPO_URL = 'https://github.com/mminichino/couchbase-traces';
const DOCS_URL = 'https://www.couchbase-traces.com/docs/';

export const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Couchbase Traces External API',
      description: [
        'HTTP API for Couchbase Traces. Manage alerts, dashboards, saved searches, sources, connections, webhooks, the team, and report jobs. Query chart series and raw search data. Write, read, update, and delete telemetry documents through the Data API.',
        '',
        '## Authentication',
        '',
        'Send a Couchbase Traces API key as a bearer token: `Authorization: Bearer <key>`. Requests run with the privileges of the key, so role-based access control, row-level security, and field-level security apply to every call.',
        '',
        '## Base URL',
        '',
        'Every path is relative to your instance, for example `https://traces.example.com/api/v2/alerts`.',
      ].join('\n'),
      version: '2.0.0',
      contact: { name: 'Couchbase Traces', url: REPO_URL },
      license: { name: 'MIT', url: `${REPO_URL}/blob/main/LICENSE` },
    },
    externalDocs: {
      description: 'Couchbase Traces documentation',
      url: DOCS_URL,
    },
    servers: [
      {
        url: '/',
        description: 'Your Couchbase Traces instance (http://<host>:<port>)',
      },
    ],
    tags: [
      {
        name: 'Dashboards',
        description:
          'Endpoints for managing dashboards and their visualizations',
      },
      {
        name: 'Alerts',
        description: 'Endpoints for managing monitoring alerts',
      },
      {
        name: 'Charts',
        description: 'Endpoints for querying chart data',
      },
      {
        name: 'Connections',
        description: 'Endpoints for managing Couchbase connections',
      },
      {
        name: 'Sources',
        description: 'Endpoints for managing data sources',
      },
      {
        name: 'Saved Searches',
        description: 'Endpoints for managing saved searches',
      },
      {
        name: 'Team',
        description: 'Endpoints for managing team members and invitations',
      },
      {
        name: 'Webhooks',
        description: 'Endpoints for managing webhooks',
      },
      {
        name: 'Search',
        description:
          'Endpoints for querying raw data from log and trace sources',
      },
      {
        name: 'Reports',
        description:
          'Endpoints for creating and downloading data export and report jobs',
      },
      {
        name: 'Data',
        description:
          'Document, streaming bulk, count, and by-query Data API endpoints',
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'API Key',
        },
      },
    },
    security: [
      {
        BearerAuth: [],
      },
    ],
  },
  apis: ['./src/routers/external-api/**/*.ts', './src/dataApi/openapiDoc.ts'], // Path to the API routes files
};

/**
 * The copy of the spec shipped with the documentation site. The in-app Swagger
 * UI needs the relative server `/` to call the instance it is served from; a
 * published spec has no such instance, so its server is a variable.
 */
export function toPublishedSpec<T extends { servers?: unknown }>(
  spec: T,
): T & { servers: unknown[] } {
  return {
    ...spec,
    servers: [
      {
        url: '{scheme}://{host}',
        description: 'Your Couchbase Traces instance',
        variables: {
          scheme: { enum: ['https', 'http'], default: 'https' },
          host: {
            default: 'localhost:8080',
            description:
              'Host and port of the instance, for example traces.example.com',
          },
        },
      },
    ],
  };
}

export function setupSwagger(app: Application) {
  const specs = swaggerJsdoc(swaggerOptions);

  // Serve swagger docs
  app.use('/api/v2/docs', swaggerUi.serve, swaggerUi.setup(specs));

  // Serve OpenAPI spec as JSON (needed for ReDoc)
  app.get('/api/v2/docs.json', (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.send(specs);
  });

  // Optionally save the spec to a file
  const outputPath = path.resolve(__dirname, '../../openapi.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(specs, null, 2));
}
