/**
 * Credential used only to create collections and indexes for uploads into a new
 * source. It is deliberately separate from the connection's query user, which
 * has no DDL rights.
 *
 * Precedence: `CBT_COUCHBASE_PROVISION_*`, then the setup credential
 * `CBT_COUCHBASE_ADMIN_*` that Data API auto-create already uses, then the
 * integration-test admin.
 */
export type ProvisioningCredential = { username: string; password: string };

type Env = Record<string, string | undefined>;

const CREDENTIAL_ENV_PAIRS: readonly (readonly [string, string])[] = [
  ['CBT_COUCHBASE_PROVISION_USER', 'CBT_COUCHBASE_PROVISION_PASSWORD'],
  ['CBT_COUCHBASE_ADMIN_USER', 'CBT_COUCHBASE_ADMIN_PASSWORD'],
  [
    'CBT_TEST_COUCHBASE_RBAC_ADMIN_USER',
    'CBT_TEST_COUCHBASE_RBAC_ADMIN_PASSWORD',
  ],
];

export function getProvisioningCredential(
  env: Env = process.env,
): ProvisioningCredential | null {
  const values = new Map(Object.entries(env));
  for (const [userKey, passwordKey] of CREDENTIAL_ENV_PAIRS) {
    const username = values.get(userKey)?.trim();
    const password = values.get(passwordKey);
    if (username && password) return { username, password };
  }
  return null;
}

export function isProvisioningConfigured(env: Env = process.env): boolean {
  return getProvisioningCredential(env) !== null;
}

export function withProvisioningCredential<
  T extends { id: string; username: string; password?: string },
>(baseConn: T, cred: ProvisioningCredential): T {
  return {
    ...baseConn,
    id: `${baseConn.id}:provision:${cred.username}`,
    username: cred.username,
    password: cred.password,
  };
}
