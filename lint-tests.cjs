const NO_ASYNC_STORAGE_MOCK_RULE = 'meetcal-tests/no-async-storage-mock';

const ASYNC_STORAGE = '@react-native-async-storage/async-storage';

const isJestMockCall = (node) =>
  node.callee.type === 'MemberExpression' &&
  node.callee.object.type === 'Identifier' &&
  node.callee.object.name === 'jest' &&
  node.callee.property.type === 'Identifier' &&
  node.callee.property.name === 'mock';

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
        if (isJestMockCall(node) && node.arguments[0]?.value === ASYNC_STORAGE) {
          context.report({ node, messageId: 'sharedMock' });
        }
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-tests' },
  rules: { 'no-async-storage-mock': noAsyncStorageMock },
  NO_ASYNC_STORAGE_MOCK_RULE,
};
