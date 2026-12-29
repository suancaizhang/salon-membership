import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import boundaries from './scripts/workspace-boundaries.js';

export default tseslint.config(
  { ignores: ['**/dist/**', '.local/**', '.tools/**', '**/babel.config.cjs', 'playwright-report/**', 'test-results/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['marketing/*.cjs'], languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' } },
  {
    files: ['apps/*/src/**/*.{ts,tsx,js,jsx}', 'apps/shared-web/**/*.{ts,tsx,js,jsx}', 'packages/*/src/**/*.{ts,tsx,js,jsx}'],
    plugins: { salon: { rules: { boundaries } } },
    rules: { 'salon/boundaries': 'error' },
  },
  { languageOptions: { globals: { ...globals.node, ...globals.browser } }, rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] } },
);
