import {
  isUnencryptedSecret,
  openSecret,
  sealFields,
  sealSecret,
} from '@/utils/secretEnvelope';
import {
  createAesGcmProvider,
  registerTokenEncryptionProvider,
  setActiveTokenEncryptionProvider,
} from '@/utils/tokenEncryption';

beforeAll(() => {
  registerTokenEncryptionProvider(
    createAesGcmProvider('envelope-aes', () => Buffer.alloc(32, 9)),
  );
});
beforeEach(() => setActiveTokenEncryptionProvider('envelope-aes'));
afterEach(() => setActiveTokenEncryptionProvider('none'));

describe('secretEnvelope', () => {
  it('encrypts plain text and round-trips it', async () => {
    const sealed = await sealSecret('hunter2');

    expect(sealed).toMatch(/^v1:envelope-aes:/);
    expect(sealed).not.toContain('hunter2');
    await expect(openSecret(sealed)).resolves.toBe('hunter2');
  });

  it('is idempotent for values that are already encrypted', async () => {
    const sealed = await sealSecret('hunter2');

    await expect(sealSecret(sealed)).resolves.toBe(sealed);
  });

  it('re-encrypts a v1:none: value instead of double wrapping it', async () => {
    const sealed = await sealSecret('v1:none:hunter2');

    expect(sealed).toMatch(/^v1:envelope-aes:/);
    await expect(openSecret(sealed)).resolves.toBe('hunter2');
  });

  it('reads legacy plain text and v1:none: values', async () => {
    await expect(openSecret('plain')).resolves.toBe('plain');
    await expect(openSecret('v1:none:plain')).resolves.toBe('plain');
  });

  it('passes empty and missing values through', async () => {
    await expect(sealSecret(undefined)).resolves.toBeUndefined();
    await expect(sealSecret('')).resolves.toBe('');
    await expect(openSecret(null)).resolves.toBeNull();
  });

  it('classifies stored values', async () => {
    expect(isUnencryptedSecret('plain')).toBe(true);
    expect(isUnencryptedSecret('v1:none:plain')).toBe(true);
    expect(isUnencryptedSecret(await sealSecret('plain'))).toBe(false);
    expect(isUnencryptedSecret(undefined)).toBe(false);
    expect(isUnencryptedSecret('')).toBe(false);
  });

  it('seals only the listed string fields', async () => {
    const out = await sealFields(
      { name: 'x', password: 'p', tlsCaCertificate: undefined },
      ['password', 'tlsCaCertificate'],
    );

    expect(out.name).toBe('x');
    expect(out.password).toMatch(/^v1:envelope-aes:/);
    expect(out.tlsCaCertificate).toBeUndefined();
  });
});
