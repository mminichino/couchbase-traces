import type { Application, RequestHandler } from 'express';

import { getHandlerPrivilegeSpec, requirePrivilege } from './middleware';
import type { RoutePrivilegeSpec } from './routeRegistry';

export interface DiscoveredRoute {
  key: string;
  method: string;
  path: string;
  declaredSpec?: RoutePrivilegeSpec;
}

interface ExpressKey {
  name: string | number;
}

interface ExpressRouteStackEntry {
  handle: unknown;
  name?: string;
  method?: string;
}

interface ExpressRouteLike {
  path: string | string[];
  methods: Record<string, boolean>;
  stack: ExpressRouteStackEntry[];
}

interface ExpressLayerLike {
  route?: ExpressRouteLike;
  name?: string;
  handle?: unknown;
  regexp?: RegExp & { fast_slash?: boolean };
  keys?: ExpressKey[];
}

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null;
}

function getStackFromRouterLike(val: unknown): ExpressLayerLike[] | null {
  if ((typeof val === 'object' && val !== null) || typeof val === 'function') {
    const stack = Reflect.get(val, 'stack');
    if (Array.isArray(stack)) {
      return stack.filter(isRecord);
    }
    const innerRouter =
      Reflect.get(val, '_router') ?? Reflect.get(val, 'router');
    if (isRecord(innerRouter) || typeof innerRouter === 'function') {
      const innerStack = Reflect.get(innerRouter, 'stack');
      if (Array.isArray(innerStack)) {
        return innerStack.filter(isRecord);
      }
    }
  }
  return null;
}

function getAppRouterStack(app: Application): ExpressLayerLike[] {
  const router = Reflect.get(app, '_router') ?? Reflect.get(app, 'router');
  return getStackFromRouterLike(router) ?? [];
}

function normalizeRoutePath(raw: string): string {
  const collapsed = raw.replace(/\/+/g, '/');
  if (collapsed === '' || collapsed === '/') return '/';
  return collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed;
}

function joinMountAndPath(prefix: string, subPath: string): string {
  if (!prefix || prefix === '/') {
    return normalizeRoutePath(subPath);
  }
  if (!subPath || subPath === '/') {
    return normalizeRoutePath(prefix);
  }
  return normalizeRoutePath(`${prefix}/${subPath}`);
}

function extractLayerPrefix(layer: ExpressLayerLike): string {
  const rx = layer.regexp;
  if (!rx || rx.fast_slash) {
    return '';
  }
  const remainingKeys = [...(layer.keys ?? [])];
  const decoded = rx.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\$$/, '')
    .replace(/\\\//g, '/')
    .replace(/\(\?:\/\(\[\^\/\]\+\?\)\)|\(\?:\(\[\^\/\]\+\?\)\)/g, match => {
      const k = remainingKeys.shift();
      const leadingSlash = match.startsWith('(?:/') ? '/' : '';
      return k ? `${leadingSlash}:${String(k.name)}` : `${leadingSlash}:param`;
    });
  return normalizeRoutePath(decoded);
}

function findSpecOnRouteStack(
  stack: readonly ExpressRouteStackEntry[],
  methodLower: string,
): RoutePrivilegeSpec | undefined {
  for (const entry of stack) {
    if (entry.method && entry.method !== methodLower) continue;
    const spec = getHandlerPrivilegeSpec(entry.handle);
    if (spec) {
      return spec;
    }
  }
  return undefined;
}

function prependPrivilegeLayer(
  route: ExpressRouteLike,
  methodLower: string,
  handler: RequestHandler,
): void {
  const template = route.stack[0];
  if (!template) return;
  const proto: object | null = Object.getPrototypeOf(template);
  const cloned: ExpressRouteStackEntry = Object.assign(
    Object.create(proto),
    template,
    {
      handle: handler,
      name: 'requirePrivilege',
      method: methodLower,
    },
  );
  route.stack.unshift(cloned);
}

function walkLayers(
  layers: readonly ExpressLayerLike[],
  mountPrefix: string,
  keyNamespace: string,
  registryMap: ReadonlyMap<string, RoutePrivilegeSpec> | null,
  out: DiscoveredRoute[],
): void {
  for (const layer of layers) {
    if (layer.route) {
      const route = layer.route;
      const paths = Array.isArray(route.path) ? route.path : [route.path];
      const activeMethods = Object.entries(route.methods)
        .filter(([m, enabled]) => Boolean(enabled) && m !== '_all')
        .map(([m]) => m.toLowerCase());

      for (const subPath of paths) {
        const fullPath = joinMountAndPath(mountPrefix, subPath);
        for (const methodLower of activeMethods) {
          const methodUpper = methodLower.toUpperCase();
          const key = `${keyNamespace}${methodUpper} ${fullPath}`;
          let declaredSpec = findSpecOnRouteStack(route.stack, methodLower);

          if (!declaredSpec && registryMap) {
            const targetSpec = registryMap.get(key);
            if (targetSpec) {
              prependPrivilegeLayer(
                route,
                methodLower,
                requirePrivilege(targetSpec),
              );
              declaredSpec = targetSpec;
            }
          }

          out.push({
            key,
            method: methodUpper,
            path: fullPath,
            declaredSpec,
          });
        }
      }
      continue;
    }

    const nestedStack = getStackFromRouterLike(layer.handle);
    if (nestedStack) {
      const layerPrefix = extractLayerPrefix(layer);
      const nextPrefix = joinMountAndPath(mountPrefix, layerPrefix);
      walkLayers(nestedStack, nextPrefix, keyNamespace, registryMap, out);
    }
  }
}

/**
 * Walks an Express application's router stack and returns all concrete HTTP routes
 * along with any attached `RBAC_SPEC_SYMBOL` privilege metadata.
 */
export function discoverExpressRoutes(
  app: Application,
  options: { keyNamespace?: string; mountPrefix?: string } = {},
): DiscoveredRoute[] {
  const out: DiscoveredRoute[] = [];
  walkLayers(
    getAppRouterStack(app),
    options.mountPrefix ?? '',
    options.keyNamespace ?? '',
    null,
    out,
  );
  return out;
}

/**
 * Attaches `requirePrivilege(spec)` onto every route in `app` that does not yet
 * carry an explicit `RBAC_SPEC_SYMBOL` middleware, matching by `"<METHOD> <PATH>"`
 * in `registry`.
 */
export function attachRoutePrivileges(
  app: Application,
  registry: Readonly<Record<string, RoutePrivilegeSpec>>,
  options: { keyNamespace?: string } = {},
): DiscoveredRoute[] {
  const out: DiscoveredRoute[] = [];
  const registryMap = new Map(Object.entries(registry));
  walkLayers(
    getAppRouterStack(app),
    '',
    options.keyNamespace ?? '',
    registryMap,
    out,
  );
  return out;
}
