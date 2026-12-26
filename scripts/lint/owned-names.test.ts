import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as Effect from 'effect/Effect';

import { ONE_OWNER_RULE, OWNED_NAMES, type OwnedName } from '../../lint-owners.cjs';
import { repositoryFiles } from '../check/repository-files';
import { lintProbes, type LintFinding } from './oxlint-probe';

const productionFiles = (folder: string) =>
  repositoryFiles(ROOT, folder).filter((file) => /\.tsx?$/.test(file) && !/\.test\.|\/test-support\//.test(file));

const LINT_TIMEOUT_MS = 120_000;
const ROOT = resolve(__dirname, '..', '..');

const row = <Kind extends OwnedName['kind']>(kind: Kind, names: string[], rest: { source?: string; in?: string; owners?: string[] } = {}) => ({
  kind,
  names,
  in: 'convex/',
  owners: [`convex/lib/${kind}Owner.ts`],
  instead: 'Ask the owner.',
  ...rest,
});

const ANYTHING_FROM_A_FOLDER: OwnedName = { kind: 'import', source: 'owned-folder/*', in: 'convex/', owners: ['convex/lib/importOwner.ts'], instead: 'Ask the owner.' };

const PROBE_ROWS: OwnedName[] = [
  row('import', ['ownedImport']),
  row('import', ['default'], { source: 'owned-package' }),
  ANYTHING_FROM_A_FOLDER,
  row('member', ['ownedMember']),
  row('literal', ['owned text']),
  row('declaration', ['ownedDeclaration']),
  row('declaration', ['ownedTestHelper'], { in: 'convex-tests/', owners: ['convex-tests/support/helper.ts'] }),
];

const PROBE_CONFIG = `export default {
  jsPlugins: [${JSON.stringify(join(ROOT, 'lint-owners.cjs'))}],
  categories: { correctness: 'off' },
  rules: { ${JSON.stringify(ONE_OWNER_RULE)}: ['error', ${JSON.stringify(PROBE_ROWS)}] },
};
`;

const USES = {
  import: "import { ownedImport } from './anywhere';\nexport { ownedImport };\n",
  reexport: "export { ownedImport } from './anywhere';\n",
  packageDefault: "import owned from 'owned-package';\nexport { owned };\n",
  namespace: "import * as owner from './anywhere';\nexport const used = owner.ownedImport;\n",
  namespaceDestructured: "import * as owner from './anywhere';\nconst { ownedImport } = owner;\nexport { ownedImport };\n",
  dynamicMember: "export const used = async () => (await import('./anywhere')).ownedImport;\n",
  dynamicVariable: "export async function used() {\n  const owner = await import('./anywhere');\n  return owner.ownedImport;\n}\n",
  dynamicDestructured: "export async function used() {\n  const { ownedImport } = await import('./anywhere');\n  return ownedImport;\n}\n",
  dynamicThen: "export const used = () => import('./anywhere').then((owner) => owner.ownedImport);\n",
  dynamicFolder: "export const used = async () => (await import('owned-folder/deep/file.js')).anything;\n",
  requiredFolder: "export const used = () => require('owned-folder/deep/file.js');\n",
  member: 'declare const internal: { ownedMember: string };\nexport const used = internal.ownedMember;\n',
  destructured: 'declare const internal: { ownedMember: string };\nconst { ownedMember } = internal;\nexport { ownedMember };\n',
  fromFolder: "import { anything } from 'owned-folder/deep/file.js';\nexport { anything };\n",
  literal: "export const used = 'owned text';\n",
  template: 'export const used = `owned text`;\n',
  declaration: 'export const ownedDeclaration = 1;\n',
  functionDeclaration: 'function ownedDeclaration() {}\nexport { ownedDeclaration };\n',
  defaultFunction: 'export default function ownedDeclaration() {}\n',
  testHelper: 'export const ownedTestHelper = 1;\n',
};

const REPORTED: [string, string][] = [
  ['convex/importUse.ts', USES.import],
  ['convex/reexportUse.ts', USES.reexport],
  ['convex/packageDefaultUse.ts', USES.packageDefault],
  ['convex/namespaceUse.ts', USES.namespace],
  ['convex/namespaceDestructuredUse.ts', USES.namespaceDestructured],
  ['convex/dynamicMemberUse.ts', USES.dynamicMember],
  ['convex/dynamicVariableUse.ts', USES.dynamicVariable],
  ['convex/dynamicDestructuredUse.ts', USES.dynamicDestructured],
  ['convex/dynamicThenUse.ts', USES.dynamicThen],
  ['convex/dynamicFolderUse.ts', USES.dynamicFolder],
  ['convex/requiredFolderUse.ts', USES.requiredFolder],
  ['convex/memberUse.ts', USES.member],
  ['convex/destructuredUse.ts', USES.destructured],
  ['convex/fromFolderUse.ts', USES.fromFolder],
  ['convex/literalUse.ts', USES.literal],
  ['convex/templateUse.ts', USES.template],
  ['convex/declarationUse.ts', USES.declaration],
  ['convex/functionDeclarationUse.ts', USES.functionDeclaration],
  ['convex/defaultFunctionUse.ts', USES.defaultFunction],
  ['convex-tests/helperCopy.test.ts', USES.testHelper],
];

const ALLOWED: [string, string][] = [
  ['convex/lib/importOwner.ts', USES.import],
  ['convex/lib/memberOwner.ts', USES.member],
  ['convex/lib/literalOwner.ts', USES.literal],
  ['convex/lib/declarationOwner.ts', USES.declaration],
  ['convex-tests/support/helper.ts', USES.testHelper],
  ['convex/lib/importOwner.namespace.ts', "import * as owner from './anywhere';\nexport const free = owner.freeImport;\n"],
  ['src/outsideTheFolder.ts', USES.import],
  ['convex/aTest.test.ts', USES.literal],
  ['convex/otherPackage.ts', "import owned from 'another-package';\nexport { owned };\n"],
  ['convex/nestedDeclaration.ts', 'export const outer = () => { const ownedDeclaration = 1; return ownedDeclaration; };\n'],
];

describe('one-owner', () => {
  let findings: LintFinding[] = [];

  beforeAll(async () => {
    findings = await Effect.runPromise(lintProbes([...REPORTED, ...ALLOWED].map(([file, source]) => ({ file, source })), PROBE_CONFIG));
  }, LINT_TIMEOUT_MS);

  it.each(REPORTED)('reports an owned name in %s', (file) => {
    expect(findings.filter((finding) => finding.file === file).map((finding) => finding.ruleId)).toEqual([ONE_OWNER_RULE]);
  });

  it.each(ALLOWED)('allows %s', (file) => {
    expect(findings.filter((finding) => finding.file === file)).toEqual([]);
  });

  it('names the owner and what to do instead', () => {
    expect(findings.find((finding) => finding.file === 'convex/memberUse.ts')?.message).toBe('ownedMember belongs to convex/lib/memberOwner.ts. Ask the owner.');
  });
});

describe('the owned names', () => {
  it('name owner files and folders that exist, so a moved module cannot leave a row behind', () => {
    const missing = OWNED_NAMES.flatMap((owned) => [owned.in, ...owned.owners]).filter((path) => !existsSync(join(ROOT, path)));
    expect(missing).toEqual([]);
  });

  it('exist in the code, so a renamed function cannot switch its row off', () => {
    const exported = (name: string) => new RegExp(`^export (?:default )?(?:async )?(?:const|function|class) ${name}\\b`, 'm');
    const used = (name: string) => new RegExp(`\\b${name}\\b`);
    const missing = OWNED_NAMES.flatMap((owned) => {
      if (owned.kind === 'literal' || 'source' in owned) return [];
      const files = owned.kind === 'import' ? productionFiles(owned.in.split('/')[0] ?? '') : owned.owners;
      const sources = files.map((file) => readFileSync(join(ROOT, file), 'utf8'));
      const found = owned.kind === 'member' ? used : exported;
      return owned.names.filter((name) => !sources.some((source) => found(name).test(source)));
    });
    expect(missing).toEqual([]);
  });

  it('apply in a folder the rule is on for', () => {
    const config = readFileSync(join(ROOT, 'oxlint.config.ts'), 'utf8');
    expect(config).toContain('{ files: TYPED_SOURCES, rules: { [owners.ONE_OWNER_RULE]');
    const typedSources = /const TYPED_SOURCES = \[(.*)\];/.exec(config)?.[1] ?? '';
    const linted = [...typedSources.matchAll(/'([^'*]+)\*/g)].map(([, folder = '']) => folder);
    expect(linted).toContain('src/');
    expect(OWNED_NAMES.filter((owned) => !linted.some((folder) => owned.in.startsWith(folder)))).toEqual([]);
  });

  it('replace restriction lists, which Oxlint overwrites instead of joining when two overrides match a file', () => {
    const config = readFileSync(join(ROOT, 'oxlint.config.ts'), 'utf8');
    for (const rule of ['no-restricted-imports', 'no-restricted-properties']) {
      expect([rule, [...config.matchAll(new RegExp(`['"](?:eslint/)?${rule}['"]:`, 'g'))].length]).toEqual([rule, 1]);
    }
  });
});
