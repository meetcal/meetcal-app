const { isMemberCall } = require('./lint-ast.cjs');

const DOUBLE_CAST_RULE = 'meetcal-casts/no-cast-through-unknown';
const JSON_PARSE_CAST_RULE = 'meetcal-casts/no-json-parse-cast';

const isTypeAssertion = (node) => node?.type === 'TSAsExpression' || node?.type === 'TSTypeAssertion';

const noCastThroughUnknown = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `value as unknown as T`' },
    schema: [],
    messages: { castThroughUnknown: 'Narrow the value field by field instead of casting through unknown.' },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        if (isTypeAssertion(node.expression) && node.expression.typeAnnotation?.type === 'TSUnknownKeyword') {
          context.report({ node, messageId: 'castThroughUnknown' });
        }
      },
    };
  },
};

const noJsonParseCast = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow casting the answer of JSON.parse' },
    schema: [],
    messages: { jsonParseCast: 'JSON.parse answers unknown: check the shape instead of casting it.' },
  },
  create(context) {
    return {
      TSAsExpression(node) {
        if (isMemberCall(node.expression, 'JSON', 'parse')) context.report({ node, messageId: 'jsonParseCast' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-casts' },
  rules: { 'no-cast-through-unknown': noCastThroughUnknown, 'no-json-parse-cast': noJsonParseCast },
  DOUBLE_CAST_RULE,
  JSON_PARSE_CAST_RULE,
};
