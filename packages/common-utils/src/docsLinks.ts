/**
 * Links to the documentation site (https://www.couchbase-traces.com/docs/).
 *
 * The site serves the latest release at `/docs/` and each older minor at
 * `/docs/X.Y/`. `/docs/X.Y/` for the latest minor redirects to `/docs/`, so a
 * product can always link to the minor it is running. Builds that are not a final
 * release have no snapshot and link to the unreleased `next` docs.
 */

export const DOCS_URL = 'https://www.couchbase-traces.com/docs/';

const SITE_ROOT = 'https://www.couchbase-traces.com/docs';

// Final releases only: a prerelease (1.4.0-rc.1), a nightly, or `dev` has no
// docs snapshot, and an unparseable value must not produce a dead link.
const FINAL_RELEASE_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The documentation base (no trailing slash) for a product version. */
export function docsBaseForVersion(version: string | undefined): string {
  const match = version ? FINAL_RELEASE_RE.exec(version) : null;
  return match ? `${SITE_ROOT}/${match[1]}.${match[2]}` : `${SITE_ROOT}/next`;
}

/**
 * Documentation link for a product version, optionally to a page.
 *
 * @param version product version, for example `1.3.0`
 * @param page path under the docs root without a leading slash, for example
 *   `use/search`
 */
export function docsUrlForVersion(
  version: string | undefined,
  page?: string,
): string {
  const base = docsBaseForVersion(version);
  const path = page?.replace(/^\/+/, '');
  return path ? `${base}/${path}` : `${base}/`;
}
