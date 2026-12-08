import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { result } from '../lib/report.mjs';
import {
  collectRouteSmokeEntries,
  generateRouteSmokeSpec,
} from '../lib/routes.mjs';

/** @typedef {import('../lib/report.mjs').CheckResult} CheckResult */

/**
 * @param {import('../run.mjs').RunContext} ctx
 * @returns {Promise<CheckResult>}
 */
async function a3(ctx) {
  const started = Date.now();
  const specPath = join(
    ctx.root,
    'packages/app/tests/e2e/features/route-smoke.spec.ts',
  );
  mkdirSync(join(ctx.root, 'packages/app/tests/e2e/features'), {
    recursive: true,
  });
  writeFileSync(specPath, generateRouteSmokeSpec(ctx.root));

  const entries = collectRouteSmokeEntries(ctx.root);
  if (!ctx.stacks?.product?.ready) {
    return result({
      id: 'A3',
      title: 'Route smoke',
      status: 'fail',
      summary: 'Product stack is not ready; cannot run route smoke',
      details: { routes: entries.length },
      evidence: [],
      durationMs: Date.now() - started,
    });
  }

  const evidence = [];
  try {
    const session = await ctx.browser();
    const pageErrors = [];
    /** @type {string[]} */
    const failures = [];
    for (const e of entries) {
      try {
        await session.goto(e.path, e.route);
        const shot = await session.screenshot(
          `a3-${e.featureId}-${e.route.replace(/\W+/g, '_')}`,
        );
        evidence.push(shot);
      } catch (err) {
        failures.push(`${e.route}: ${err instanceof Error ? err.message : err}`);
      }
    }
    // Brand text collected for H2
    ctx.shared = ctx.shared || {};
    ctx.shared.pageTexts = [
      ...(ctx.shared.pageTexts || []),
      ...session.pageTexts,
    ];
    ctx.shared.browserRequests = [
      ...(ctx.shared.browserRequests || []),
      ...session.requests,
    ];

    if (failures.length) {
      return result({
        id: 'A3',
        title: 'Route smoke',
        status: 'fail',
        summary: `${failures.length}/${entries.length} routes failed`,
        details: { failures, pageErrors },
        evidence,
        durationMs: Date.now() - started,
      });
    }
    return result({
      id: 'A3',
      title: 'Route smoke',
      status: 'pass',
      summary: `${entries.length} app page routes loaded`,
      details: { routes: entries.map(e => e.route) },
      evidence,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    return result({
      id: 'A3',
      title: 'Route smoke',
      status: 'fail',
      summary: err instanceof Error ? err.message : String(err),
      details: { stack: err instanceof Error ? err.stack : null },
      evidence,
      durationMs: Date.now() - started,
    });
  }
}

export const checks = [
  {
    id: 'A3',
    title: 'Route smoke',
    needs: ['product_stack'],
    run: a3,
  },
];
