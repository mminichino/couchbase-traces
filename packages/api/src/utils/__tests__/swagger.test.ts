import { swaggerOptions, toPublishedSpec } from '@/utils/swagger';

describe('toPublishedSpec', () => {
  const spec = {
    openapi: '3.0.0',
    servers: [{ url: '/' }],
    paths: { '/a': {} },
  };

  it('replaces the relative server with a host variable', () => {
    const published = toPublishedSpec(spec);
    expect(published.servers).toHaveLength(1);
    expect(published.servers[0]).toMatchObject({
      url: '{scheme}://{host}',
      variables: {
        scheme: { enum: ['https', 'http'], default: 'https' },
        host: { default: 'localhost:8080' },
      },
    });
  });

  it('leaves everything else untouched and does not mutate the input', () => {
    const published = toPublishedSpec(spec);
    expect(published.paths).toBe(spec.paths);
    expect(spec.servers).toEqual([{ url: '/' }]);
  });
});

describe('swaggerOptions', () => {
  it('describes the whole API, not only alerts and dashboards', () => {
    const { info } = swaggerOptions.definition;
    expect(info.description).toContain('Data API');
    expect(info.description).toContain('## Authentication');
    expect(info.license.name).toBe('MIT');
  });

  it('keeps the relative server for the in-app Swagger UI', () => {
    expect(swaggerOptions.definition.servers[0].url).toBe('/');
  });
});
