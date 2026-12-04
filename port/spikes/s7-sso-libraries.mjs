#!/usr/bin/env node
/**
 * Spike S7: Inspect candidate OIDC, SAML 2.0, and streaming archive npm packages
 * for license, runtime engines, module format, and transitive dependencies.
 */
import { execFileSync } from 'node:child_process';

const CANDIDATES = [
  'openid-client',
  '@node-saml/node-saml',
  'archiver',
  'fflate',
];

const report = CANDIDATES.map(pkg => {
  const raw = execFileSync(
    'npm',
    [
      'view',
      pkg,
      'version',
      'license',
      'type',
      'engines',
      'dependencies',
      '--json',
    ],
    { encoding: 'utf8' },
  );
  return { package: pkg, ...JSON.parse(raw) };
});

console.log(JSON.stringify(report, null, 2));
