import {
  getProvisioningCredential,
  isProvisioningConfigured,
  withProvisioningCredential,
} from '@/fileUpload/provisioningCredential';

describe('provisioning credential', () => {
  it('is absent when nothing is configured', () => {
    expect(getProvisioningCredential({})).toBeNull();
    expect(isProvisioningConfigured({})).toBe(false);
  });

  it('prefers the dedicated provisioning credential over the setup credential', () => {
    const env = {
      CBT_COUCHBASE_PROVISION_USER: 'prov',
      CBT_COUCHBASE_PROVISION_PASSWORD: 'pp',
      CBT_COUCHBASE_ADMIN_USER: 'admin',
      CBT_COUCHBASE_ADMIN_PASSWORD: 'ap',
    };
    expect(getProvisioningCredential(env)).toEqual({
      username: 'prov',
      password: 'pp',
    });
  });

  it('falls back to the setup credential', () => {
    expect(
      getProvisioningCredential({
        CBT_COUCHBASE_ADMIN_USER: 'admin',
        CBT_COUCHBASE_ADMIN_PASSWORD: 'ap',
      }),
    ).toEqual({ username: 'admin', password: 'ap' });
  });

  it('ignores a user without a password and blank values', () => {
    expect(
      getProvisioningCredential({
        CBT_COUCHBASE_PROVISION_USER: 'prov',
        CBT_COUCHBASE_ADMIN_USER: '  ',
        CBT_COUCHBASE_ADMIN_PASSWORD: 'ap',
      }),
    ).toBeNull();
  });

  it('derives a distinct connection id so the cluster cache never reuses the query user', () => {
    const conn = withProvisioningCredential(
      { id: 'c1', username: 'cbt_query', password: 'q', host: 'h' },
      { username: 'prov', password: 'pp' },
    );
    expect(conn).toEqual({
      id: 'c1:provision:prov',
      username: 'prov',
      password: 'pp',
      host: 'h',
    });
  });
});
