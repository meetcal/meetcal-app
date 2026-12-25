const NO_MESSAGE_COMPARE_RULE = 'meetcal-errors/no-message-compare';

const ERROR_NAME = /^(?:e|err|error|cause)$|(?:Error|Cause)$/;
const EQUALITY = new Set(['===', '!==', '==', '!=']);
const TEXT_SEARCHES = new Set(['includes', 'startsWith', 'endsWith']);

const unwrapped = (node) => {
  let inner = node;
  while (inner && (inner.type === 'ChainExpression' || inner.type === 'TSAsExpression' || inner.type === 'TSNonNullExpression')) {
    inner = inner.expression;
  }
  return inner;
};

const lastName = (node) => {
  const inner = unwrapped(node);
  return inner?.type === 'MemberExpression' ? inner.property.name : inner?.name;
};

const isErrorMessage = (node) => {
  const inner = unwrapped(node);
  return inner?.type === 'MemberExpression' && inner.property.name === 'message' && ERROR_NAME.test(lastName(inner.object) ?? '');
};

const noMessageCompare = {
  meta: {
    type: 'problem',
    docs: { description: "Disallow deciding from an error's text" },
    schema: [],
    messages: { messageCompare: "Throw an error class or carry a field the caller can check, instead of comparing an error's text." },
  },
  create(context) {
    const report = (node) => context.report({ node, messageId: 'messageCompare' });
    return {
      BinaryExpression(node) {
        if (EQUALITY.has(node.operator) && (isErrorMessage(node.left) || isErrorMessage(node.right))) report(node);
      },
      CallExpression(node) {
        const callee = unwrapped(node.callee);
        if (callee?.type === 'MemberExpression' && TEXT_SEARCHES.has(callee.property.name) && isErrorMessage(callee.object)) {
          report(node);
        }
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-errors' },
  rules: { 'no-message-compare': noMessageCompare },
  NO_MESSAGE_COMPARE_RULE,
};
