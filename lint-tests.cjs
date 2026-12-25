const NO_ASYNC_STORAGE_MOCK_RULE = 'meetcal-tests/no-async-storage-mock';
const SHARED_WAITING_RULE = 'meetcal-tests/shared-waiting';

const ASYNC_STORAGE = '@react-native-async-storage/async-storage';

const SHARED_HELPER_NAMES = new Set(['deferred', 'flush', 'flushEffects', 'flushMicrotasks']);

const MOCK_CALLS = new Set(['mock', 'doMock', 'setMock', 'unstable_mockModule']);

const isJestMockCall = (node) =>
  node.callee.type === 'MemberExpression' &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'jest' &&
  node.callee.property.type === 'Identifier' &&
  MOCK_CALLS.has(node.callee.property.name);

const writtenString = (node) => {
  if (node?.type === 'Literal') return node.value;
  return node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;
};

const isFunction = (node) => node?.type === 'ArrowFunctionExpression' || node?.type === 'FunctionExpression';

const noAsyncStorageMock = {
  meta: {
    type: 'problem',
    docs: { description: 'Use the in-memory AsyncStorage jest.setup.js installs for every test' },
    schema: [],
    messages: {
      sharedMock:
        'jest.setup.js already installs an in-memory AsyncStorage. Seed and read it with src/test-support/stored.ts, empty it in beforeEach, and spy on the one method that must fail.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (isJestMockCall(node) && writtenString(node.arguments[0]) === ASYNC_STORAGE) {
          context.report({ node, messageId: 'sharedMock' });
        }
      },
    };
  },
};

const sharedWaiting = {
  meta: {
    type: 'problem',
    docs: { description: 'Wait for effects and settle promises with src/test-support/async.ts' },
    schema: [],
    messages: {
      sharedHelper:
        'Import {{replacement}} from src/test-support/async.ts instead of writing {{name}} again: a local copy waits a number of turns that breaks with the next await the code gains.',
    },
  },
  create(context) {
    const reportHelper = (id) => {
      if (id?.type !== 'Identifier' || !SHARED_HELPER_NAMES.has(id.name)) return;
      const replacement = id.name === 'deferred' ? 'deferred' : 'flushEffects or flushPromises';
      context.report({ node: id, messageId: 'sharedHelper', data: { name: id.name, replacement } });
    };
    return {
      FunctionDeclaration(node) {
        reportHelper(node.id);
      },
      VariableDeclarator(node) {
        if (isFunction(node.init)) reportHelper(node.id);
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-tests' },
  rules: { 'no-async-storage-mock': noAsyncStorageMock, 'shared-waiting': sharedWaiting },
  NO_ASYNC_STORAGE_MOCK_RULE,
  SHARED_WAITING_RULE,
};
