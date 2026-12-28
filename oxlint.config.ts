import { createRequire } from 'node:module';
import { join } from 'node:path';
import { defineConfig, type DummyRuleMap, type OxlintOverride } from 'oxlint';
import casts from './lint-casts.cjs';
import colors from './lint-colors.cjs';
import dates from './lint-dates.cjs';
import effects from './lint-effects.cjs';
import errors from './lint-errors.cjs';
import commentPolicy from './comment-policy.cjs';
import labels from './lint-labels.cjs';
import layers from './lint-layers.cjs';
import owners from './lint-owners.cjs';
import requestTimeouts from './lint-request-timeouts.cjs';
import testRules from './lint-tests.cjs';

const MEETCAL_RULE_MODULES = [
  'comment-policy.cjs',
  'lint-casts.cjs',
  'lint-colors.cjs',
  'lint-dates.cjs',
  'lint-effects.cjs',
  'lint-errors.cjs',
  'lint-labels.cjs',
  'lint-layers.cjs',
  'lint-owners.cjs',
  'lint-request-timeouts.cjs',
  'lint-tests.cjs',
].map((module) => join(import.meta.dirname, module));
const installedPackage = createRequire(import.meta.url).resolve;
const THIRD_PARTY_PLUGINS = [
  { name: 'convex', specifier: installedPackage('@convex-dev/eslint-plugin') },
  { name: 'expo', specifier: installedPackage('eslint-plugin-expo') },
  { name: 'react-jsx-layout', specifier: installedPackage('eslint-plugin-react') },
  { name: 'react-native', specifier: installedPackage('eslint-plugin-react-native') },
];

const EXPO_BASE_RULES: DummyRuleMap = {
  'import/namespace': 'error',
  'import/export': 'error',
  'import/no-named-as-default': 'warn',
  'import/no-named-as-default-member': 'warn',
  'import/no-duplicates': 'warn',
  'import/first': 'warn',
  eqeqeq: ['warn', 'smart'],
  'no-dupe-class-members': 'error',
  'no-dupe-keys': 'error',
  'no-duplicate-case': 'error',
  'no-empty-character-class': 'warn',
  'no-empty-pattern': 'warn',
  'no-extend-native': 'warn',
  'no-extra-bind': 'warn',
  'no-redeclare': 'warn',
  'no-undef': 'error',
  'no-unreachable': 'warn',
  'no-unsafe-negation': 'warn',
  'no-unused-expressions': ['warn', { allowShortCircuit: true, allowTernary: true, enforceForJSX: true }],
  'no-unused-labels': 'warn',
  'no-unused-vars': ['warn', { vars: 'all', args: 'none', ignoreRestSiblings: true, caughtErrors: 'all', caughtErrorsIgnorePattern: '^_' }],
  'no-with': 'warn',
  'unicode-bom': ['warn', 'never'],
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-var': 'error',
  'react/display-name': 'error',
  'react/jsx-key': 'error',
  'react/jsx-no-comment-textnodes': 'error',
  'react/jsx-no-duplicate-props': 'error',
  'react/jsx-no-undef': 'error',
  'react/no-children-prop': 'error',
  'react/no-danger-with-children': 'error',
  'react/no-direct-mutation-state': 'error',
  'react/no-find-dom-node': 'error',
  'react/no-is-mounted': 'error',
  'react/no-render-return-value': 'error',
  'react/no-string-refs': 'error',
  'react/no-unescaped-entities': 'error',
  'react/no-unknown-property': 'warn',
  'react/require-render-return': 'error',
  'react/no-this-in-sfc': 'warn',
  'react/rules-of-hooks': 'error',
  'react/exhaustive-deps': 'warn',
  'expo/use-dom-exports': 'error',
  'expo/no-env-var-destructuring': 'error',
  'expo/no-dynamic-env-var': 'error',
};

const JSX_LAYOUT_RULES: DummyRuleMap = {
  'react-jsx-layout/jsx-max-props-per-line': ['error', { maximum: 3, when: 'always' }],
  'react-jsx-layout/jsx-first-prop-new-line': ['error', 'multiline-multiprop'],
  'react-jsx-layout/jsx-closing-bracket-location': ['error', 'line-aligned'],
  'react-jsx-layout/jsx-indent-props': ['error', 2],
  'react-native/no-unused-styles': 'error',
  'react-native/no-color-literals': 'warn',
};

const ASSET_REQUIRES =
  '\\.(aac|aiff|avif|bmp|caf|db|gif|heic|html|jpeg|jpg|json|m4a|m4v|mov|mp3|mp4|mpeg|mpg|otf|pdf|png|psd|svg|ttf|wav|webm|webp|xml|yaml|yml|zip)$';

const EXPO_TYPESCRIPT_RULES: DummyRuleMap = {
  'no-unused-vars': ['warn', { vars: 'all', args: 'none', ignoreRestSiblings: true, caughtErrors: 'all', caughtErrorsIgnorePattern: '^_' }],
  'no-useless-constructor': 'warn',
  'no-undef': 'off',
  'no-redeclare': 'off',
  'typescript/array-type': ['warn', { default: 'array' }],
  'typescript/no-empty-object-type': 'warn',
  'typescript/no-wrapper-object-types': 'warn',
  'typescript/no-extra-non-null-assertion': 'warn',
  'typescript/no-require-imports': ['warn', { allow: [ASSET_REQUIRES] }],
};

const TYPE_AWARE_RULES: DummyRuleMap = {
  'typescript/no-floating-promises': 'error',
  'typescript/no-misused-promises': ['error', { checksVoidReturn: { attributes: false } }],
  'typescript/switch-exhaustiveness-check': 'error',
};

const EFFECT_MODULES_LOAD_BY_PATH = {
  paths: ['effect', '@effect/atom-react'].map((name) => ({
    name,
    message: `Import the module by its path (import * as Effect from 'effect/Effect'): importing from '${name}' loads all of it, which adds megabytes to the app bundle.`,
  })),
};

const COLLECT_IS_UNBOUNDED = 'Bound the read: use take(n) or paginate, and say when the answer was cut.';

const TESTS = ['**/*.test.{ts,tsx,js,jsx}'];
const APP_TESTS = ['src/**/*.test.{ts,tsx}'];
const TEST_SUPPORT = ['src/test-support/**'];
const MODULES_THAT_LOAD_AFTER_JEST_RESETS_OR_MOCKS = [...TESTS, ...TEST_SUPPORT];
const APP_SOURCE = ['src/**/*.{ts,tsx}'];
const CONVEX_SOURCE = ['convex/**/*.ts'];
const TYPED_SOURCES = ['src/**/*.{ts,tsx}', 'convex/**/*.ts', 'convex-tests/**/*.ts', 'scripts/**/*.ts'];
const THE_TRANSPORT_THAT_RUNS_THE_INACTIVITY_TIMER = ['src/lib/api/network-policy.ts', 'src/lib/api/transport.ts'];
const THE_MODULES_THAT_NAME_COLORS = ['src/constants/**'];
const THE_MODULES_THAT_PARSE_DATES = ['src/utils/timezone.ts', 'src/utils/dateTime.ts'];
const NODE_FILES = ['plugins/**/*.js', 'metro/**/*.js', 'jest/**/*.js', 'targets/**/*.js', '*.config.js', '*.cjs', '.prettierrc.js', 'jest.setup.js'];
const JEST_FILES = ['jest.setup.js', 'jest/**/*.js', ...TESTS];

const CONVEX_PLUGIN_RULES: DummyRuleMap = {
  'convex/no-old-registered-function-syntax': 'error',
  'convex/require-args-validator': 'error',
  'convex/no-filter-in-query': 'error',
  'convex/no-top-of-hour-crons': 'error',
  'convex/no-schema-import-cycle': 'error',
};

const PRODUCTION_SOURCE_OVERRIDES: OxlintOverride[] = [
  { files: TYPED_SOURCES, rules: { [owners.ONE_OWNER_RULE]: ['error', owners.OWNED_NAMES] } },
  { files: TYPED_SOURCES, rules: { 'no-restricted-imports': ['error', EFFECT_MODULES_LOAD_BY_PATH] } },
  { files: CONVEX_SOURCE, excludeFiles: ['convex/_generated/**'], rules: CONVEX_PLUGIN_RULES },
  {
    files: [...APP_SOURCE, ...CONVEX_SOURCE],
    excludeFiles: [...TESTS, ...TEST_SUPPORT],
    rules: {
      'typescript/consistent-type-assertions': ['error', { assertionStyle: 'as', objectLiteralTypeAssertions: 'never' }],
      'typescript/no-unsafe-type-assertion': 'error',
      'max-lines': ['error', { max: 600, skipBlankLines: true, skipComments: true }],
      'react-native/no-color-literals': 'error',
      [casts.DOUBLE_CAST_RULE]: 'error',
      [casts.JSON_PARSE_CAST_RULE]: 'error',
    },
  },
  {
    files: APP_SOURCE,
    excludeFiles: [...TESTS, ...TEST_SUPPORT, ...THE_TRANSPORT_THAT_RUNS_THE_INACTIVITY_TIMER],
    rules: { [requestTimeouts.WHOLE_REQUEST_TIMEOUT_RULE]: 'error' },
  },
  {
    files: APP_SOURCE,
    excludeFiles: [...TESTS, ...TEST_SUPPORT, ...THE_MODULES_THAT_NAME_COLORS],
    rules: { [colors.NO_COLOR_LITERAL_RULE]: 'error' },
  },
  {
    files: APP_SOURCE,
    excludeFiles: [...TESTS, ...THE_MODULES_THAT_PARSE_DATES],
    rules: { [dates.ONE_DATE_PARSER_RULE]: 'error' },
  },
  { files: APP_SOURCE, excludeFiles: [...TESTS, ...TEST_SUPPORT], rules: { [labels.TITLE_CASE_LABEL_RULE]: 'error' } },
  { files: APP_SOURCE, rules: { [effects.GENERATORS_RUN_BY_EFFECT_RULE]: 'error' } },
  { files: APP_SOURCE, excludeFiles: [...TESTS, ...TEST_SUPPORT], rules: { [effects.NO_PROMISE_CODE_RULE]: 'error' } },
  { files: TYPED_SOURCES, excludeFiles: TESTS, rules: { [errors.NO_MESSAGE_COMPARE_RULE]: 'error' } },
  { files: TYPED_SOURCES, excludeFiles: TESTS, rules: { [layers.LAYER_ORDER_RULE]: 'error' } },
  { files: CONVEX_SOURCE, excludeFiles: ['convex/_generated/**'], rules: { 'import/no-cycle': ['error', { ignoreTypes: true }] } },
  {
    files: CONVEX_SOURCE,
    excludeFiles: ['convex/_generated/**'],
    rules: { 'no-restricted-properties': ['error', { property: 'collect', message: COLLECT_IS_UNBOUNDED }] },
  },
];

export default defineConfig({
  plugins: ['import', 'react', 'typescript'],
  jsPlugins: [...MEETCAL_RULE_MODULES, ...THIRD_PARTY_PLUGINS],
  categories: { correctness: 'off' },
  env: { browser: true, es2024: true },
  globals: { __DEV__: 'readonly', exports: 'readonly', global: 'readonly', module: 'readonly', process: 'readonly', require: 'readonly' },
  settings: { react: { version: '19.2' } },
  ignorePatterns: ['dist/**', '.expo/**', 'coverage/**', 'convex/_generated/**', 'web/**', 'cli/**', 'crates/**', 'ios/**', 'android/**', 'reports/**', '.stryker-tmp/**'],
  rules: { ...EXPO_BASE_RULES, ...JSX_LAYOUT_RULES },
  overrides: [
    { files: ['**/*.ts', '**/*.tsx', '**/*.d.ts', '**/*.mts', '**/*.cts'], rules: EXPO_TYPESCRIPT_RULES },
    { files: TYPED_SOURCES, rules: TYPE_AWARE_RULES },
    { files: NODE_FILES, env: { node: true } },
    { files: JEST_FILES, env: { jest: true } },
    { files: MODULES_THAT_LOAD_AFTER_JEST_RESETS_OR_MOCKS, rules: { 'typescript/no-require-imports': 'off' } },
    ...PRODUCTION_SOURCE_OVERRIDES,
    { files: TESTS, rules: { [testRules.NO_ASYNC_STORAGE_MOCK_RULE]: 'error' } },
    { files: APP_TESTS, rules: { [testRules.SHARED_WAITING_RULE]: 'error' } },
    commentPolicy.noCommentsOverride(),
  ],
});
