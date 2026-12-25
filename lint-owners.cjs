const { relative } = require('node:path');

const ONE_OWNER_RULE = 'meetcal-owners/one-owner';

const RENDER_APP_MODAL =
  'Render AppModal from @/components/ui/AppModal: it hands its content the iPhone Duo side band to clear (useScreenHorizontalInsets).';

const TEST_SUPPORT = 'convex-tests/support/';
const NETINFO_CONFIGURATION_AND_CONNECTION_TYPE = ['src/app/_layout.tsx', 'src/lib/device-facts.ts'];

const MEETS_LIST_RESOURCE = 'src/lib/database/meets-list-resource.ts';
const READ_THE_MEETS_LIST =
  'Read availableMeets from useSelectedMeet, or meetsListResource, which keeps the stored list, shares one request and ignores an empty answer.';

const REQUIRED_CONTEXT = 'src/contexts/createRequiredContext.ts';
const MAKE_A_REQUIRED_CONTEXT =
  'Call createRequiredContext from @/contexts/createRequiredContext: it has no default value, and its hook throws outside the provider.';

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
    source: 'react-native/Libraries/Modal/*',
    in: 'src/',
    owners: ['src/components/ui/AppModal.tsx'],
    instead: RENDER_APP_MODAL,
  },
  {
    kind: 'import',
    source: '@react-native-community/netinfo',
    in: 'src/',
    owners: ['src/lib/networkUtils.ts', ...NETINFO_CONFIGURATION_AND_CONNECTION_TYPE],
    instead: 'Call isNetworkAvailable, watchNetworkStatus or onReconnect from @/lib/networkUtils, or useIsOffline or useRetryOnReconnect in a component.',
  },
  {
    kind: 'import',
    names: ['convertZonedLocalToUTC'],
    in: 'src/',
    owners: ['src/utils/calendar.ts', 'src/lib/api/api-meet-mappers.ts'],
    instead: 'Call sessionStartMs from @/utils/timezone for when a session starts; it answers null when that is unknown.',
  },
  {
    kind: 'import',
    names: ['getCachedMeets'],
    in: 'src/',
    owners: [MEETS_LIST_RESOURCE, 'src/lib/database/meets-fetch.ts', 'src/lib/database/downloaded-meet-expiry.ts'],
    instead: READ_THE_MEETS_LIST,
  },
  {
    kind: 'import',
    names: ['setCachedMeets', 'fetchApiMeets'],
    in: 'src/',
    owners: [MEETS_LIST_RESOURCE],
    instead: READ_THE_MEETS_LIST,
  },
  {
    kind: 'import',
    names: ['createContext'],
    source: 'react',
    in: 'src/',
    owners: [REQUIRED_CONTEXT],
    instead: MAKE_A_REQUIRED_CONTEXT,
  },
  {
    kind: 'member',
    names: ['createContext'],
    in: 'src/',
    owners: [REQUIRED_CONTEXT],
    instead: MAKE_A_REQUIRED_CONTEXT,
  },
  {
    kind: 'member',
    names: ['pruneRecords', 'upsertRecords', 'pruneStandards', 'upsertStandards'],
    in: 'convex/',
    owners: ['convex/scrapers/lib/recordSync.ts', 'convex/scrapers/lib/federationStandards.ts'],
    instead: 'Call syncRecordType or storeFederationStandards: they check the prune before they write, and refuse one that would empty a set.',
  },
  {
    kind: 'import',
    names: ['WCH_FEDERATION'],
    in: 'convex/ingest/',
    owners: ['convex/ingest/wchResults.ts', 'convex/ingest/wchEditionRepair.ts'],
    instead: 'Keep a rule for Canadian results in convex/ingest/wchResults.ts, and pass it to writeResults as storedMatches or merge.',
  },
  {
    kind: 'import',
    names: ['MEET_ROSTER_MAX', 'MEET_SESSIONS_MAX', 'EVENT_RESULTS_MAX'],
    in: 'convex/',
    owners: ['convex/lib/meetReads.ts'],
    instead: 'Read a whole roster, schedule or event through rosterDocs, sessionDocs, eventResultDocs or sport80EntrantDocs.',
  },
  {
    kind: 'import',
    names: ['normalizeFederation'],
    in: 'convex/',
    owners: ['convex/lib/federations.ts', 'convex/ingest/results.ts'],
    instead: 'Call federationOfRow, which reads a row with no federation as the default one, or federationToStore.',
  },
  {
    kind: 'declaration',
    names: ['DAY_MS', 'HOUR_MS'],
    in: 'convex/',
    owners: ['convex/lib/dates.ts'],
    instead: 'Import it from convex/lib/dates.ts.',
  },
  {
    kind: 'declaration',
    names: ['squash'],
    in: 'convex/',
    owners: ['convex/lib/normalize.ts'],
    instead: 'Import it from convex/lib/normalize.ts.',
  },
  {
    kind: 'literal',
    names: ['deleted_users'],
    in: 'convex/',
    owners: ['convex/lib/access.ts', 'convex/users.ts'],
    instead: 'Call isDeletedUser or refuseDeletedUser.',
  },
  {
    kind: 'declaration',
    names: ['statusOf', 'failureOf'],
    in: 'convex-tests/',
    owners: [`${TEST_SUPPORT}errors.ts`],
    instead: 'Import it from convex-tests/support/errors.ts.',
  },
  {
    kind: 'declaration',
    names: ['clerk', 'meetcal'],
    in: 'convex-tests/',
    owners: [`${TEST_SUPPORT}identity.ts`],
    instead: 'Import it from convex-tests/support/identity.ts, which holds every field Convex passes.',
  },
  {
    kind: 'declaration',
    names: ['handlerOf'],
    in: 'convex-tests/',
    owners: [`${TEST_SUPPORT}fakeDb.ts`],
    instead: 'Import it from convex-tests/support/fakeDb.ts.',
  },
  {
    kind: 'member',
    names: ['_handler'],
    in: 'convex-tests/',
    owners: [`${TEST_SUPPORT}fakeDb.ts`, 'convex-tests/chaos/world.ts'],
    instead: 'Call handlerOf from convex-tests/support/fakeDb.ts.',
  },
  {
    kind: 'literal',
    names: ['snatchRecord', 'snatchBy'],
    in: 'convex/scrapers/',
    owners: ['convex/scrapers/lib/recordClass.ts'],
    instead: 'Use RecordClass, LIFT_NAMES, liftNamed, liftOf and setLift instead of another lift type or map.',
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

const comesFrom = (row, source) => {
  if (row.source === undefined) return true;
  return row.source.endsWith('/*') ? source.startsWith(row.source.slice(0, -1)) : source === row.source;
};

const declaredNodes = (statement) => {
  const declaration = statement.type.startsWith('Export') ? statement.declaration : statement;
  if (declaration?.type === 'FunctionDeclaration' || declaration?.type === 'ClassDeclaration') return [declaration.id];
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
          required: ['kind', 'in', 'owners', 'instead'],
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
      const row = kindRows.find(({ names }) => names === undefined || names.includes(name));
      if (row) context.report({ node, messageId: 'oneOwner', data: { name, owners: row.owners.join(' or ') || 'no module', instead: row.instead } });
    };
    const checkImport = (name, node, source) => report(imports.filter((row) => comesFrom(row, source)), name, node);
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
      ...(members.length > 0 && {
        MemberExpression: (node) => report(members, memberName(node), node.property),
        ObjectPattern: ({ properties }) => {
          for (const { type, computed, key } of properties) if (type === 'Property' && !computed) report(members, nameOf(key), key);
        },
      }),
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
