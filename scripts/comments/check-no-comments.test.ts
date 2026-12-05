import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { commentPolicyExemptPaths, isAllowedJavaScriptComment, oxlintLintedPaths } from '../../comment-policy.cjs';
import { checkedPathsFrom, findComments, findForbiddenComments } from './check-no-comments';
import { commentLanguageOf } from './comment-languages';

const commentLines = (language: Parameters<typeof findComments>[0], source: string) =>
  findComments(language, source).map((comment) => comment.line);

const trackedPaths = () =>
  spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .stdout.split('\0')
    .filter((path) => path !== '');

describe('commentLanguageOf', () => {
  it('maps every checked file type and leaves the JavaScript and TypeScript Oxlint reads to Oxlint', () => {
    expect(commentLanguageOf('cli/src/main.rs')).toBe('rust');
    expect(commentLanguageOf('plugins/ios-app-intents/MeetCalAPI.swift')).toBe('swift');
    expect(commentLanguageOf('widget/src/SavedWidgetProvider.kt')).toBe('kotlin');
    expect(commentLanguageOf('mise.toml')).toBe('toml');
    expect(commentLanguageOf('.github/workflows/ci.yml')).toBe('yaml');
    expect(commentLanguageOf('scripts/toggle-offline.sh')).toBe('shell');
    expect(commentLanguageOf('web/style/main.css')).toBe('css');
    expect(commentLanguageOf('tsconfig.json')).toBe('jsonc');
    expect(commentLanguageOf('widget/res/xml/saved_widget_info.xml')).toBe('xml');
    expect(commentLanguageOf('web/index.html')).toBe('html');
    expect(commentLanguageOf('.gitignore')).toBe('ignoreFile');
    expect(commentLanguageOf('comment-policy.d.cts')).toBe('typeScriptOutsideOxlint');
    expect(commentLanguageOf('web/tests/home.spec.ts')).toBe('typeScriptOutsideOxlint');
    expect(commentLanguageOf('src/utils/timezone.ts')).toBeNull();
    expect(commentLanguageOf('docs/testing.md')).toBeNull();
    expect(commentLanguageOf('bun.lock')).toBeNull();
  });
});

describe('findComments', () => {
  it('Rust: line, doc and nested block comments, never text inside literals or lifetimes', () => {
    const source = [
      'const URL: &str = "https://example.com"; // trailing',
      '/// doc',
      "fn f<'a>(x: &'a str) -> char { '\"' }",
      'let raw = r#"no // comment "here""#;',
      "let bytes = b\"//\"; let quote = '\\''; let slash = '/';",
      '/* outer /* inner */ still outer */ let y = 1;',
      '//! inner doc',
    ].join('\n');
    expect(commentLines('rust', source)).toEqual([1, 2, 6, 7]);
  });

  it('Rust: a SAFETY justification is allowed only directly above unsafe code', () => {
    const source = [
      '// SAFETY: the pointer came from Box::into_raw',
      '// and nothing else owns it.',
      'let value = unsafe { Box::from_raw(pointer) };',
      '// SAFETY: misplaced',
      'let other = 1;',
    ].join('\n');
    expect(findForbiddenComments('rust', source).map((comment) => comment.line)).toEqual([4]);
  });

  it('Swift: interpolation and raw strings hide comment markers', () => {
    const source = ['let a = "\\(b // c)" // real', 'let d = #"// raw"#', '/* x /* y */ z */'].join('\n');
    expect(commentLines('swift', source)).toEqual([1, 3]);
  });

  it('CSS: only block comments count, so URLs stay code', () => {
    expect(commentLines('css', 'a { background: url(https://x.test/a.png); }\n/* note */')).toEqual([2]);
  });

  it('TOML: literal and multiline strings keep their hashes', () => {
    const source = ["run = '''", 'echo "#1" # in a script', "'''", "path = 'C:\\x\\'  # real", 'key = "a#b"'].join('\n');
    expect(commentLines('toml', source)).toEqual([4]);
  });

  it('YAML: block scalars and quoted values keep their hashes', () => {
    const source = ['# top', 'script: |', '  # inside the script', '  echo hi', 'name: "#tag" # trailing', 'url: https://x.test/#anchor'].join('\n');
    expect(commentLines('yaml', source)).toEqual([1, 5]);
  });

  it('Shell: the shebang, quotes, parameter lengths and heredocs are not comments', () => {
    const source = ['#!/usr/bin/env bash', 'echo "# no" \'# no\' ${#array[@]} $# # yes', 'cat <<EOF', '# heredoc text', 'EOF', '# yes'].join('\n');
    expect(commentLines('shell', source)).toEqual([2, 6]);
  });

  it('Shell: quotes inside a command substitution inside double quotes do not hide later comments', () => {
    const source = [
      'VERSION="${1:-$(awk -F\'"\' \'/^version = / { print $2 }\' "$ROOT/Cargo.toml")}"',
      'echo "`printf \'"\'`" # yes',
      "# it's a comment",
    ].join('\n');
    expect(commentLines('shell', source)).toEqual([2, 3]);
  });

  it('Shell: comments, heredocs and ANSI quotes inside a command substitution neither hide nor fake later comments', () => {
    expect(commentLines('shell', ['X="$(foo # it\'s here', ')"', '# later comment'].join('\n'))).toEqual([1, 3]);
    expect(commentLines('shell', ['X="$(cat <<EOF', "it's", 'EOF', ')"', '# later comment'].join('\n'))).toEqual([5]);
    expect(commentLines('shell', ["X=\"$(printf $'a\\'b')\"", '# later comment'].join('\n'))).toEqual([2]);
    expect(commentLines('shell', ['echo "$(echo "(nested)")" # yes', 'cat <<< "#not" # yes'].join('\n'))).toEqual([1, 2]);
  });

  it('Markup and embedded scripts', () => {
    const html = ['<!-- markup -->', '<a href="meetcal://x">x</a>', '<script>', 'const u = "https://x"; // script', '</script>'].join('\n');
    expect(commentLines('html', html)).toEqual([1, 4]);
    expect(commentLines('xml', '<plist>\n<!-- a\nb -->\n</plist>')).toEqual([2]);
  });

  it('JavaScript outside every Oxlint run: real comments only, never regex or string contents, directives allowed', () => {
    const source = [
      '#!/usr/bin/env node',
      'const pattern = /\\/\\/[^*]*\\/\\*/g',
      "const url = 'https://example.com'",
      '// prose',
      'const view = <div>{/* jsx note */}</div>',
      '// oxlint-disable-next-line no-console -- the script prints its report',
      'console.log(pattern, url, view) /* trailing */',
    ].join('\n');
    expect(findForbiddenComments('jsxOutsideOxlint', source).map((comment) => comment.line)).toEqual([4, 5, 7]);
  });

  it('Line-prefixed formats', () => {
    expect(commentLines('ignoreFile', 'node_modules\n# why\n\\#literal')).toEqual([2]);
    expect(commentLines('jsonc', '{\n  // why\n  "a": "//b"\n}')).toEqual([2]);
  });
});

describe('isAllowedJavaScriptComment', () => {
  const line = (value: string) => ({ type: 'Line' as const, value });
  const block = (value: string) => ({ type: 'Block' as const, value });

  it('allows suppressions that give a reason, references, shebangs and Jest environment docblocks', () => {
    expect(isAllowedJavaScriptComment(line(' oxlint-disable-next-line no-console -- the CLI prints to stdout'))).toBe(true);
    expect(isAllowedJavaScriptComment(block(' oxlint-disable typescript/no-explicit-any -- untyped vendor payload '))).toBe(true);
    expect(isAllowedJavaScriptComment(line(' @ts-expect-error the React Native types omit this prop'))).toBe(true);
    expect(isAllowedJavaScriptComment(line('/ <reference types="node" />'))).toBe(true);
    expect(isAllowedJavaScriptComment({ type: 'Shebang', value: '/usr/bin/env bun' })).toBe(true);
    expect(isAllowedJavaScriptComment(block('*\n * @jest-environment-options {"deviceTimeZone": "Asia/Kolkata"}\n '))).toBe(true);
  });

  it('refuses prose, suppressions without a reason, ts-ignore and a Jest docblock that also carries prose', () => {
    expect(isAllowedJavaScriptComment(line(' explains the code'))).toBe(false);
    expect(isAllowedJavaScriptComment(block('* JSDoc '))).toBe(false);
    expect(isAllowedJavaScriptComment(line(' oxlint-disable-next-line no-console'))).toBe(false);
    expect(isAllowedJavaScriptComment(line(' eslint-disable-next-line no-console -- an ESLint directive'))).toBe(false);
    expect(isAllowedJavaScriptComment(line(' @ts-expect-error'))).toBe(false);
    expect(isAllowedJavaScriptComment(line(' @ts-ignore because'))).toBe(false);
    expect(isAllowedJavaScriptComment(block('*\n * Pins Kolkata.\n * @jest-environment-options {"deviceTimeZone": "Asia/Kolkata"}\n '))).toBe(false);
  });
});

describe('the Oxlint-linted paths', () => {
  it('match what the lint script covers, so the checker reads every other JavaScript file', () => {
    const packageJson: unknown = JSON.parse(readFileSync('package.json', 'utf8'));
    const scripts = typeof packageJson === 'object' && packageJson !== null && 'scripts' in packageJson ? packageJson.scripts : null;
    const lintScript = typeof scripts === 'object' && scripts !== null && 'lint' in scripts ? String(scripts.lint) : '';
    const words = lintScript.split(' ');
    const paths = words.slice(words.indexOf('oxlint') + 1).filter((word) => !word.startsWith('-'));
    const asEntries = paths.map((path) => (/[^.]\.[a-z]+$/.test(path) ? path : `${path}/`));
    expect([...oxlintLintedPaths].sort()).toEqual(asEntries.sort());
  });
});

describe('the exempt list', () => {
  it('names generated files only, sorted and unique', () => {
    expect([...commentPolicyExemptPaths]).toEqual([...new Set(commentPolicyExemptPaths)].sort());
    for (const entry of commentPolicyExemptPaths) expect(entry).not.toMatch(/^\/|\*|\.\.|^$/);
  });

  it('checks every mapped tracked path except generated ones', () => {
    const checked = checkedPathsFrom(trackedPaths());
    expect(checked.some((path) => path.startsWith('convex/_generated/'))).toBe(false);
    expect(checked).toContain('mise.toml');
  });
});
