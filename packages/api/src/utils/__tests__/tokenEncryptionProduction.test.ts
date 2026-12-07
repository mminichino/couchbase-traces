type Cfg = {
  IS_PROD: boolean;
  CBT_MASTER_KEY?: string;
  CBT_ALLOW_PLAINTEXT_SECRETS: boolean;
};

const KEY = Buffer.alloc(32, 3).toString('base64');

/** Loads tokenEncryption fresh against a mocked config (module-level state). */
function load(cfg: Cfg): typeof import('@/utils/tokenEncryption') {
  jest.resetModules();
  jest.doMock('@/config', () => ({
    ...cfg,
    TOKEN_ENCRYPTION_KEY: cfg.CBT_MASTER_KEY,
  }));
  return jest.requireActual<typeof import('@/utils/tokenEncryption')>(
    '@/utils/tokenEncryption',
  );
}

describe('production secret encryption policy (C3)', () => {
  afterEach(() => jest.dontMock('@/config'));

  it('refuses to start in production without a key', async () => {
    const { verifyTokenEncryption } = load({
      IS_PROD: true,
      CBT_ALLOW_PLAINTEXT_SECRETS: false,
    });

    await expect(verifyTokenEncryption()).rejects.toThrow(
      /CBT_MASTER_KEY is not set/,
    );
  });

  it('starts in production without a key when plain text is explicitly allowed', async () => {
    const { verifyTokenEncryption } = load({
      IS_PROD: true,
      CBT_ALLOW_PLAINTEXT_SECRETS: true,
    });

    await expect(verifyTokenEncryption()).resolves.toBeUndefined();
  });

  it('starts in production with a key and encrypts with it', async () => {
    const { verifyTokenEncryption, encryptToken, isSecretEncryptionActive } =
      load({
        IS_PROD: true,
        CBT_MASTER_KEY: KEY,
        CBT_ALLOW_PLAINTEXT_SECRETS: false,
      });

    await expect(verifyTokenEncryption()).resolves.toBeUndefined();
    expect(isSecretEncryptionActive()).toBe(true);
    expect(await encryptToken('s3cret')).toMatch(/^v1:local:/);
  });

  it('enforces the same policy for every entrypoint that starts the metadata store', () => {
    const blocked = load({
      IS_PROD: true,
      CBT_ALLOW_PLAINTEXT_SECRETS: false,
    });
    expect(() => blocked.enforceSecretEncryptionPolicy()).toThrow(
      /CBT_MASTER_KEY is not set/,
    );

    const allowed = load({
      IS_PROD: true,
      CBT_MASTER_KEY: KEY,
      CBT_ALLOW_PLAINTEXT_SECRETS: false,
    });
    expect(() => allowed.enforceSecretEncryptionPolicy()).not.toThrow();
  });

  it('reads TOKEN_ENCRYPTION_KEY as an alias, and CBT_MASTER_KEY wins', () => {
    const saved = {
      master: process.env.CBT_MASTER_KEY,
      alias: process.env.TOKEN_ENCRYPTION_KEY,
    };
    const restore = (name: string, value: string | undefined) => {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else Reflect.set(process.env, name, value);
    };
    try {
      jest.resetModules();
      delete process.env.CBT_MASTER_KEY;
      process.env.TOKEN_ENCRYPTION_KEY = 'alias-key';
      expect(
        jest.requireActual<typeof import('@/config')>('@/config')
          .CBT_MASTER_KEY,
      ).toBe('alias-key');

      jest.resetModules();
      process.env.CBT_MASTER_KEY = 'canonical-key';
      expect(
        jest.requireActual<typeof import('@/config')>('@/config')
          .CBT_MASTER_KEY,
      ).toBe('canonical-key');
    } finally {
      restore('CBT_MASTER_KEY', saved.master);
      restore('TOKEN_ENCRYPTION_KEY', saved.alias);
    }
  });

  it('does not require a key outside production', async () => {
    const { verifyTokenEncryption } = load({
      IS_PROD: false,
      CBT_ALLOW_PLAINTEXT_SECRETS: false,
    });

    await expect(verifyTokenEncryption()).resolves.toBeUndefined();
  });
});
