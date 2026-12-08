// dist/ and src/ both sit one level below the package root.
const pkg = require('../package.json') as { version: string };

export const VERSION: string = pkg.version;
export const DISTRO_NAME = 'couchbase-traces-otel-node';
