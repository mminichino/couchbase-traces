import { isMainThread } from 'node:worker_threads';

import { getResourceDetectors } from '@opentelemetry/auto-instrumentations-node';
import { getBooleanFromEnv } from '@opentelemetry/core';
import {
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import {
  ATTR_TELEMETRY_DISTRO_NAME,
  ATTR_TELEMETRY_DISTRO_VERSION,
} from '@opentelemetry/semantic-conventions/incubating';

import { applyOptions, type OtelNodeOptions } from './config';
import { error, warn } from './diagnostics';
import { registerEsmHook } from './esm';
import { buildInstrumentations } from './instrumentations';
import { installLifecycleHandlers } from './lifecycle';
import { getState } from './state';
import { DISTRO_NAME, VERSION } from './version';

const DEFAULT_DETECTORS = 'container,host,os,process,serviceinstance,env';

/** The env-driven detector list, with the product's default when unset. */
function resourceDetectors() {
  const previous = process.env.OTEL_NODE_RESOURCE_DETECTORS;
  if (previous === undefined || previous.trim() === '') {
    process.env.OTEL_NODE_RESOURCE_DETECTORS = DEFAULT_DETECTORS;
  }
  try {
    return getResourceDetectors();
  } finally {
    if (previous === undefined) delete process.env.OTEL_NODE_RESOURCE_DETECTORS;
    else process.env.OTEL_NODE_RESOURCE_DETECTORS = previous;
  }
}

/**
 * Starts OpenTelemetry for this process. Never throws: a failure is logged
 * and the app runs without telemetry.
 */
export function init(options: OtelNodeOptions = {}): void {
  try {
    if (getBooleanFromEnv('OTEL_SDK_DISABLED')) return;
    if (!isMainThread) return;
    const state = getState();
    if (state.sdk) {
      warn('init was called more than once; the running SDK is kept.');
      return;
    }

    applyOptions(options);
    const { instrumentations, unsubscribe } = buildInstrumentations(options);
    const environment = options.environment?.trim();

    registerEsmHook();
    const sdk = new NodeSDK({
      instrumentations,
      resourceDetectors: resourceDetectors(),
      resource: defaultResource().merge(
        resourceFromAttributes({
          ...(environment
            ? { 'deployment.environment.name': environment }
            : {}),
          [ATTR_TELEMETRY_DISTRO_NAME]: DISTRO_NAME,
          [ATTR_TELEMETRY_DISTRO_VERSION]: VERSION,
        }),
      ),
    });
    sdk.start();
    state.sdk = sdk;
    state.stopCapture = unsubscribe;
    installLifecycleHandlers();
  } catch (err) {
    error('OpenTelemetry failed to start; continuing without it.', err);
  }
}
