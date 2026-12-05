const { hasDescendant, isCallOfMethod, isNamed } = require('./lint-ast.cjs');

const WHOLE_REQUEST_TIMEOUT_RULE = 'meetcal-network/no-whole-request-timeout';

const WHOLE_REQUEST_TIMEOUT =
  'A request times out when its bytes stop arriving (startInactivityTimer in src/lib/api/network-policy.ts, which the transport runs), never after a fixed time from its start.';

const CANCELLING_METHODS = ['abort', 'cancel'];

const cancelsOrRejects = (node) => isCallOfMethod(node, CANCELLING_METHODS) || (node.type === 'CallExpression' && isNamed(node.callee, 'reject'));

const noWholeRequestTimeout = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow timeouts measured from the start of a request' },
    schema: [],
    messages: { wholeRequestTimeout: WHOLE_REQUEST_TIMEOUT },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      MemberExpression(node) {
        if (isNamed(node.object, 'AbortSignal') && isNamed(node.property, 'timeout')) {
          context.report({ node, messageId: 'wholeRequestTimeout' });
        }
      },
      CallExpression(node) {
        if (!isNamed(node.callee, 'setTimeout')) return;
        if (hasDescendant(sourceCode, node, cancelsOrRejects)) context.report({ node, messageId: 'wholeRequestTimeout' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-network' },
  rules: { 'no-whole-request-timeout': noWholeRequestTimeout },
  WHOLE_REQUEST_TIMEOUT_RULE,
};
