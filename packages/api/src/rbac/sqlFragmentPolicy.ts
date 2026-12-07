import {
  collectSqlFragments,
  findInvalidSqlFragment,
  type SqlFragment,
} from '@couchbase-traces/common-utils/dist/couchbase/sqlFragment';
import { substituteChartConfigVariables } from '@couchbase-traces/common-utils/dist/variables';

type Loose = Record<string, unknown>;

type VariableConfig = Parameters<typeof substituteChartConfigVariables>[0];

// The renderer only substitutes a config that has both; anything else is
// passed through untouched.
const hasVariables = (c: Loose): c is Loose & VariableConfig =>
  c.variables != null && c.select != null;

const isObj = (v: unknown): v is Loose =>
  v != null && typeof v === 'object' && !Array.isArray(v);

/**
 * Applies chart variables the way the renderer will, including inside CTE
 * chart configs, so the validator sees the text that reaches the statement
 * rather than the template.
 */
export function substituteVariablesDeep<T>(config: T): T;
export function substituteVariablesDeep(config: unknown): unknown {
  if (!isObj(config)) return config;
  let out: Loose = config;
  if (hasVariables(out)) {
    try {
      out = substituteChartConfigVariables(out);
    } catch {
      // A malformed template is left as written; the structural check then
      // sees the unsubstituted text and refuses it if it is not valid SQL++.
    }
  }
  if (Array.isArray(out.with)) {
    out = {
      ...out,
      with: out.with.map(cte =>
        isObj(cte) && isObj(cte.chartConfig)
          ? { ...cte, chartConfig: substituteVariablesDeep(cte.chartConfig) }
          : cte,
      ),
    };
  }
  return out;
}

export type FragmentVerdict = {
  location: string;
  reason: string;
};

/** The first user-supplied SQL++ fragment that fails the structural check. */
export function findInvalidFragment(config: unknown): FragmentVerdict | null {
  const hit = findInvalidSqlFragment(substituteVariablesDeep(config));
  return hit ? { location: hit.fragment.location, reason: hit.reason } : null;
}

/** Every SQL++ fragment the config would splice into a statement. */
export function listFragments(config: unknown): SqlFragment[] {
  return collectSqlFragments(substituteVariablesDeep(config));
}

export function describeInvalidFragment(v: FragmentVerdict): string {
  return `${v.location}: ${v.reason}`;
}
