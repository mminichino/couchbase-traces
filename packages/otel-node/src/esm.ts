import { register } from 'node:module';
import { pathToFileURL } from 'node:url';

import { warnOnce } from './diagnostics';

/**
 * Lets instrumentations patch ES modules imported after init. CommonJS
 * instrumentation works without it, so a failure only warns.
 */
export function registerEsmHook(): void {
  try {
    const hook = require.resolve('@opentelemetry/instrumentation/hook.mjs');
    register(pathToFileURL(hook));
  } catch (err) {
    warnOnce(
      'esm-hook',
      'Could not register the ES module loader hook; ES modules will not be ' +
        'instrumented.',
      err,
    );
  }
}
