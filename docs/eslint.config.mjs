// Used by the root pre-commit hook (lint-staged runs the root ESLint). The docs
// project is standalone, so it does not install ESLint itself.
import js from '@eslint/js';
import prettierConfig from 'eslint-config-prettier';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import tseslint from 'typescript-eslint';

export default [
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettierConfig,
  {
    ignores: [
      'node_modules/**',
      'build/**',
      '.docusaurus/**',
      'versioned_docs/**',
      'content/reference/api/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    // Pinned because a commit that stages files from several packages makes the
    // parser find more than one candidate tsconfig root.
    languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } },
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
    },
  },
];
