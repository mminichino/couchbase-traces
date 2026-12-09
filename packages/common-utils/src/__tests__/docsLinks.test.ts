import { DOCS_URL, docsBaseForVersion, docsUrlForVersion } from '@/docsLinks';

describe('docsUrlForVersion', () => {
  it('links the minor of a final release', () => {
    expect(docsUrlForVersion('1.3.0')).toBe(
      'https://www.couchbase-traces.com/docs/1.3/',
    );
    expect(docsUrlForVersion('1.10.4')).toBe(
      'https://www.couchbase-traces.com/docs/1.10/',
    );
  });

  it('links the unreleased docs for builds without a snapshot', () => {
    for (const v of ['1.4.0-rc.1', 'dev', '', undefined, '1.3', 'v1.3.0']) {
      expect(docsUrlForVersion(v)).toBe(
        'https://www.couchbase-traces.com/docs/next/',
      );
    }
  });

  it('appends a page and tolerates a leading slash', () => {
    expect(docsUrlForVersion('1.3.0', 'use/search')).toBe(
      'https://www.couchbase-traces.com/docs/1.3/use/search',
    );
    expect(docsUrlForVersion('1.3.0', '/use/search')).toBe(
      'https://www.couchbase-traces.com/docs/1.3/use/search',
    );
  });
});

describe('docsBaseForVersion and DOCS_URL', () => {
  it('has no trailing slash', () => {
    expect(docsBaseForVersion('2.0.1')).toBe(
      'https://www.couchbase-traces.com/docs/2.0',
    );
  });

  it('the unversioned root is the latest release', () => {
    expect(DOCS_URL).toBe('https://www.couchbase-traces.com/docs/');
  });
});
