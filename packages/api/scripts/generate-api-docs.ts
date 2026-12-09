import fs from 'fs';
import path from 'path';
import swaggerJsdoc from 'swagger-jsdoc';
import { stringify } from 'yaml';

import { swaggerOptions, toPublishedSpec } from '../src/utils/swagger';

const specs = swaggerJsdoc(swaggerOptions);

function write(outputPath: string, contents: string) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, contents);
  console.log(`OpenAPI specification written to ${outputPath}`);
}

// In-app copy: relative server, served by Swagger UI at /api/v2/docs.
write(
  path.resolve(__dirname, '../openapi.json'),
  JSON.stringify(specs, null, 2),
);

// Documentation site copy ("Next"). `scripts/release/docs-version.mjs` freezes
// it per release. `lineWidth: 0` keeps long descriptions on one line so diffs
// stay readable.
write(
  path.resolve(__dirname, '../../../docs/openapi/next/openapi.yaml'),
  stringify(toPublishedSpec(specs), { lineWidth: 0 }),
);
