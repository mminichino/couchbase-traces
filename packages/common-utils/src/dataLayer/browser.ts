import { setChartSelectsAlias } from '@/core/chartConfig';
import { CouchbaseClient } from '@/couchbase/browser';
import { couchbasePostprocessHints } from '@/couchbase/render/postprocess';
import { isBuilderChartConfig } from '@/guards';
import { QueryError } from '@/query/errors';
import type { ResponseJSON } from '@/query/types';

import type { DataClientLike, DataClientOptions } from './clientLike';

export type { DataClientOptions };

type ChartJson = ResponseJSON<Record<string, string | number>>;

export class DataClient extends CouchbaseClient implements DataClientLike {
  constructor(opts: ConstructorParameters<typeof CouchbaseClient>[0] = {}) {
    super(opts);
  }

  queryChartConfig: DataClientLike['queryChartConfig'] = async args => {
    const config = isBuilderChartConfig(args.config)
      ? setChartSelectsAlias(args.config)
      : args.config;
    const hints = isBuilderChartConfig(config)
      ? couchbasePostprocessHints(config)
      : {};
    const resp = await this.queryConfig({
      config,
      querySettings: args.querySettings,
      format: 'JSON',
      abort_signal: args.opts?.abort_signal,
      scanConsistency: args.opts?.scanConsistency,
      attribution: { source: config.source },
      ...hints,
    });
    return resp.json() as Promise<ChartJson>;
  };

  testChartConfigValidity: DataClientLike['testChartConfigValidity'] =
    async args => {
      try {
        await this.queryConfig({
          config: args.config,
          querySettings: args.querySettings,
          explain: true,
          format: 'JSON',
          abort_signal: args.opts?.abort_signal,
          attribution: { source: args.config.source },
        });
        return { isValid: true };
      } catch (error: unknown) {
        return {
          isValid: false,
          error:
            error instanceof QueryError
              ? error.message
              : 'Error while validating chart config',
        };
      }
    };
}

export function getDataClient(
  opts: DataClientOptions & {
    application?: string;
    fetchImpl?: typeof fetch;
    baseUrl?: string;
    headers?: () => Record<string, string> | Promise<Record<string, string>>;
    maxBufferedBytes?: number;
  } = {},
): DataClient {
  return new DataClient(opts);
}
