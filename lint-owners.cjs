const { relative } = require('node:path');

const ONE_OWNER_RULE = 'meetcal-owners/one-owner';

const RENDER_APP_MODAL =
  'Render AppModal from @/components/ui/AppModal: it hands its content the iPhone Duo side band to clear (useScreenHorizontalInsets).';

const OWNED_NAMES = [
  {
    kind: 'import',
    names: ['Modal', 'default', '*'],
    source: 'react-native',
    in: 'src/',
    owners: ['src/components/ui/AppModal.tsx'],
    instead: RENDER_APP_MODAL,
  },
  {
    kind: 'import',
    names: ['default', '*'],
    source: 'react-native/Libraries/Modal/Modal',
    in: 'src/',
    owners: ['src/components/ui/AppModal.tsx'],
    instead: RENDER_APP_MODAL,
  },
];

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const TEST_FOLDERS = ['convex-tests/', 'src/test-support/'];

const isTestCode = (path) => TEST_FILE.test(path) || TEST_FOLDERS.some((folder) => path.startsWith(folder));

const appliesTo = (row, path) =>
  path.startsWith(row.in) && !row.owners.includes(path) && (!isTestCode(path) || TEST_FOLDERS.some((folder) => row.in.startsWith(folder)));

const nameOf = (node) => (node?.type === 'Identifier' ? node.name : node?.type === 'Literal' ? String(node.value) : undefined);

const importedName = (specifier) => {
  if (specifier.type === 'ImportSpecifier') return nameOf(specifier.imported);
  if (specifier.type === 'ExportSpecifier') return nameOf(specifier.local);
  return specifier.type === 'ImportDefaultSpecifier' ? 'default' : '*';
};

const memberName = (node) => (node.computed && node.property.type !== 'Literal' ? undefined : nameOf(node.property));

const declaredNodes = (statement) => {
  const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
  if (declaration?.type === 'FunctionDeclaration') return [declaration.id];
  if (declaration?.type === 'VariableDeclaration') return declaration.declarations.map(({ id }) => id);
  return [];
};

const oneOwner = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep a name in the one module that owns it' },
    schema: [
      {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            kind: { enum: ['import', 'member', 'literal', 'declaration'] },
            names: { type: 'array', items: { type: 'string' } },
            source: { type: 'string' },
            in: { type: 'string' },
            owners: { type: 'array', items: { type: 'string' } },
            instead: { type: 'string' },
          },
          required: ['kind', 'names', 'in', 'owners', 'instead'],
          additionalProperties: false,
        },
      },
    ],
    messages: { oneOwner: '{{name}} belongs to {{owners}}. {{instead}}' },
  },
  create(context) {
    const path = relative(context.cwd, context.filename).replaceAll('\\', '/');
    const rows = context.options[0].filter((row) => appliesTo(row, path));
    const rowsOf = (kind) => rows.filter((row) => row.kind === kind);
    const imports = rowsOf('import');
    const members = rowsOf('member');
    const literals = rowsOf('literal');
    const declarations = rowsOf('declaration');

    const report = (kindRows, name, node) => {
      const row = kindRows.find(({ names }) => names.includes(name));
      if (row) context.report({ node, messageId: 'oneOwner', data: { name, owners: row.owners.join(' or ') || 'no module', instead: row.instead } });
    };
    const checkImport = (name, node, source) => report(imports.filter((row) => row.source === undefined || row.source === source), name, node);
    const checkSpecifiers = (node) => {
      if (typeof node.source?.value !== 'string') return;
      for (const specifier of node.specifiers) checkImport(importedName(specifier), specifier, node.source.value);
    };

    return {
      ...(imports.length > 0 && {
        ImportDeclaration: checkSpecifiers,
        ExportNamedDeclaration: checkSpecifiers,
        ExportAllDeclaration: (node) => checkImport('*', node, node.source.value),
      }),
      ...(members.length > 0 && { MemberExpression: (node) => report(members, memberName(node), node.property) }),
      ...(literals.length > 0 && {
        Literal: (node) => report(literals, node.value, node),
        TemplateLiteral: (node) => node.expressions.length === 0 && report(literals, node.quasis[0].value.cooked, node),
      }),
      ...(declarations.length > 0 && {
        Program: (program) => {
          for (const node of program.body.flatMap(declaredNodes)) report(declarations, nameOf(node), node);
        },
      }),
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-owners' },
  rules: { 'one-owner': oneOwner },
  ONE_OWNER_RULE,
  OWNED_NAMES,
};
