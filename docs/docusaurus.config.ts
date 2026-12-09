import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type * as Preset from '@docusaurus/preset-classic';
import type { Config } from '@docusaurus/types';
import { themes as prismThemes } from 'prism-react-renderer';

const REPO = 'https://github.com/mminichino/couchbase-traces';

// versions.json is owned by `docusaurus docs:version` (scripts/release/docs-version.mjs).
// It does not exist before the first cut, so the site starts with one unversioned doc set.
const versionsFile = join(__dirname, 'versions.json');
const versions: string[] = existsSync(versionsFile)
  ? JSON.parse(readFileSync(versionsFile, 'utf8'))
  : [];

const config: Config = {
  title: 'Couchbase Traces',
  tagline: 'Logs, traces, metrics, and session replay on Couchbase',
  favicon: 'img/brand/favicon.ico',
  url: 'https://www.couchbase-traces.com',
  baseUrl: '/',
  organizationName: 'mminichino',
  projectName: 'couchbase-traces',
  trailingSlash: false,

  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: {
    // .md is CommonMark (the existing guides use braces and angle brackets freely); only .mdx is MDX.
    format: 'detect',
    mermaid: true,
    hooks: { onBrokenMarkdownLinks: 'throw' },
  },

  i18n: { defaultLocale: 'en', locales: ['en'] },

  plugins: [
    'docusaurus-plugin-sass',
    [
      'docusaurus-plugin-openapi-docs',
      {
        id: 'api',
        docsPluginId: 'classic',
        config: {
          cbt: {
            specPath: 'openapi/next/openapi.yaml',
            outputDir: 'content/api',
            downloadUrl: '/openapi/next/openapi.yaml',
            sidebarOptions: { groupPathsBy: 'tag', categoryLinkSource: 'tag' },
          },
        },
      },
    ],
  ],

  themes: [
    '@docusaurus/theme-mermaid',
    'docusaurus-theme-openapi-docs',
    [
      '@easyops-cn/docusaurus-search-local',
      {
        hashed: true,
        docsRouteBasePath: '/docs',
        docsDir: 'content',
        indexBlog: false,
        // One index per docs version, so a reader searches the version they are reading.
        searchContextByPaths: [],
        explicitSearchResultPath: true,
      },
    ],
  ],

  presets: [
    [
      'classic',
      {
        docs: {
          path: 'content',
          routeBasePath: 'docs',
          sidebarPath: './sidebars.ts',
          docItemComponent: '@theme/ApiItem',
          lastVersion: versions[0] ?? 'current',
          versions: {
            current: {
              label: versions.length === 0 ? '1.3' : 'Next',
              path: versions.length === 0 ? '' : 'next',
              banner: versions.length === 0 ? 'none' : 'unreleased',
            },
          },
          editUrl: `${REPO}/edit/main/docs/`,
        },
        blog: false,
        theme: {
          customCss: ['./src/css/brand-tokens.css', './src/css/custom.css'],
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    image: 'img/brand/apple-touch-icon.png',
    colorMode: { respectPrefersColorScheme: true },
    navbar: {
      title: 'Couchbase Traces',
      logo: { alt: 'Couchbase Traces logo', src: 'img/brand/logomark.svg' },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docs',
          position: 'left',
          label: 'Docs',
        },
        {
          type: 'docsVersionDropdown',
          position: 'right',
          dropdownItemsAfter: [
            { to: '/docs/reference/older-releases', label: 'Older releases' },
          ],
        },
        { href: REPO, label: 'GitHub', position: 'right' },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Docs',
          items: [{ label: 'Overview', to: '/docs/' }],
        },
        {
          title: 'Project',
          items: [
            { label: 'GitHub', href: REPO },
            { label: 'Releases', href: `${REPO}/releases` },
            { label: 'License', href: `${REPO}/blob/main/LICENSE` },
          ],
        },
      ],
      copyright: 'Couchbase Traces is released under the MIT license.',
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'yaml', 'json', 'sql', 'docker'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
