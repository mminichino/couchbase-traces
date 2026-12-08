import fs from 'fs';
import path from 'path';

// The OpenTelemetry browser packages read `window` when imported. browser.ts
// is imported by server-rendered components, so it may only reach them through
// the lazy `browserSdk` module (next build fails with "window is not defined"
// otherwise).
describe('browser telemetry facade', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'browser.ts'),
    'utf8',
  );

  it('does not statically import the browser SDK packages', () => {
    expect(source).not.toMatch(/from '@opentelemetry\/browser-/);
    expect(source).not.toMatch(/from '@\/telemetry\/browserSdk'/);
  });

  it('loads the SDK on demand', () => {
    expect(source).toMatch(/import\('@\/telemetry\/browserSdk'\)/);
  });
});
