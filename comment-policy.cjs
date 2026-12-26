const commentPolicyExemptPaths = ['convex/_generated/', 'expo-env.d.ts'];

const oxlintLintedPaths = [
  '.codex/',
  '.prettierrc.js',
  'app.config.js',
  'babel.config.js',
  'comment-policy.cjs',
  'convex/',
  'convex-tests/',
  'fingerprint.config.js',
  'jest/',
  'jest.setup.js',
  'knip.production.ts',
  'lint-ast.cjs',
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
  'metro/',
  'metro.config.js',
  'oxlint.config.ts',
  'plugins/',
  'scripts/',
  'src/',
  'stryker.config.mjs',
  'targets/',
];

const pathMatchesEntry = (path, entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry);

const isLintedByOxlint = (path) => oxlintLintedPaths.some((entry) => pathMatchesEntry(path, entry));

const isExemptFromCommentPolicy = (path) => commentPolicyExemptPaths.some((entry) => pathMatchesEntry(path, entry));

const asOxlintGlob = (entry) => {
  const literal = entry.replace(/[[\]{}()*?!+@]/g, '\\$&');
  return entry.endsWith('/') ? `${literal}**` : literal;
};

const oxlintSuppressionWithReason = /^\s*oxlint-(?:disable|enable|disable-line|disable-next-line)\s+\S[^]*?\s--\s+\S/;
const typeScriptExpectErrorWithReason = /^\s*@ts-expect-error\s+\S/;
const tripleSlashReference = /^\/\s*<reference\s+(?:types|path|lib)="[^"]+"\s*\/>\s*$/;
const jestEnvironmentPragma = /^\*?\s*@jest-environment(?:-options)?\s+\S[^]*$/;

const isJestDocblock = (comment) =>
  comment.type === 'Block' &&
  comment.value
    .split('\n')
    .map((line) => line.replace(/^\s*\*?\s?/, '').trim())
    .filter((line) => line !== '')
    .every((line) => jestEnvironmentPragma.test(line));

const isAllowedJavaScriptComment = (comment) => {
  if (comment.type === 'Shebang') return true;
  if (comment.type === 'Line' && tripleSlashReference.test(comment.value)) return true;
  if (isJestDocblock(comment)) return true;
  return oxlintSuppressionWithReason.test(comment.value) || typeScriptExpectErrorWithReason.test(comment.value);
};

const noCommentsMessage =
  'Comments are not allowed: they go stale when the code changes. Say it with a clearer name, a named constant or function, or a test. Only a suppression with a reason (`oxlint-disable-next-line rule -- why`, `@ts-expect-error why`), a `/// <reference>` or a Jest `@jest-environment` docblock may stay.';

const noCommentsRule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Disallow comments other than tool directives' },
    schema: [],
    messages: { noComments: noCommentsMessage },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program() {
        for (const comment of sourceCode.getAllComments()) {
          if (!isAllowedJavaScriptComment(comment)) context.report({ loc: comment.loc, messageId: 'noComments' });
        }
      },
    };
  },
};

const noCommentsOverride = () => ({
  files: ['**/*.{js,cjs,mjs,ts,tsx,mts,cts}'],
  excludeFiles: commentPolicyExemptPaths.map(asOxlintGlob),
  rules: { 'meetcal-comments/no-comments': 'error' },
});

module.exports = {
  meta: { name: 'meetcal-comments' },
  rules: { 'no-comments': noCommentsRule },
  commentPolicyExemptPaths,
  isExemptFromCommentPolicy,
  isLintedByOxlint,
  isAllowedJavaScriptComment,
  noCommentsOverride,
  oxlintLintedPaths,
};
