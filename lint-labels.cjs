const { isMemberCall } = require('./lint-ast.cjs');
const { lowercaseNames, smallWords } = require('./fixtures/title-case.json');

const TITLE_CASE_LABEL_RULE = 'meetcal-labels/title-case';

const LABEL_KEYS = new Set(['title', 'headerTitle', 'label', 'actionLabel', 'subject']);
const ENDS_AS_A_SENTENCE = /[.!…]$/;
const STARTS_LOWERCASE = /^\p{Ll}/u;
const AROUND_A_WORD = /^[^\p{L}\p{N}%]+|[^\p{L}\p{N}%]+$/gu;
const SOMETHING_SHOWN_AT_RUN_TIME = 'X';

const isTitleCase = (label) => {
  const text = label.trim();
  if (ENDS_AS_A_SENTENCE.test(text)) return true;
  const words = text
    .split(/[\s/]/)
    .map((word) => word.replace(AROUND_A_WORD, ''))
    .flatMap((word) => (lowercaseNames.includes(word) ? [word] : word.split('-')))
    .filter((word) => word !== '');
  return words.every((word, index) => {
    const inside = index > 0 && index < words.length - 1;
    return !STARTS_LOWERCASE.test(word) || lowercaseNames.includes(word) || (inside && smallWords.includes(word));
  });
};

const writtenLabels = (node) => {
  switch (node?.type) {
    case 'Literal':
      return typeof node.value === 'string' ? [{ node, text: node.value }] : [];
    case 'TemplateLiteral':
      return [{ node, text: node.quasis.map((quasi) => quasi.value.cooked ?? quasi.value.raw).join(SOMETHING_SHOWN_AT_RUN_TIME) }];
    case 'JSXExpressionContainer':
      return writtenLabels(node.expression);
    case 'ConditionalExpression':
      return [...writtenLabels(node.consequent), ...writtenLabels(node.alternate)];
    case 'LogicalExpression':
      return [...writtenLabels(node.left), ...writtenLabels(node.right)];
    default:
      return [];
  }
};

const nameOf = (key) => (key?.type === 'Identifier' || key?.type === 'JSXIdentifier' ? key.name : key?.type === 'Literal' ? String(key.value) : '');

const alertButtonTexts = (buttons) =>
  buttons?.type !== 'ArrayExpression'
    ? []
    : buttons.elements
        .filter((button) => button?.type === 'ObjectExpression')
        .flatMap((button) => button.properties)
        .filter((property) => property.type === 'Property' && nameOf(property.key) === 'text')
        .map((property) => property.value);

const titleCaseLabel = {
  meta: {
    type: 'problem',
    docs: { description: 'Write titles, labels and buttons in Title Case' },
    schema: [],
    messages: { writeInTitleCase: 'Write this label in Title Case ("{{ text }}"); the words that stay small are in fixtures/title-case.json.' },
  },
  create(context) {
    const check = (value) => {
      for (const { node, text } of writtenLabels(value)) {
        if (!isTitleCase(text)) context.report({ node, messageId: 'writeInTitleCase', data: { text } });
      }
    };
    return {
      JSXAttribute(node) {
        if (LABEL_KEYS.has(nameOf(node.name))) check(node.value);
      },
      Property(node) {
        if (!node.computed && LABEL_KEYS.has(nameOf(node.key))) check(node.value);
      },
      CallExpression(node) {
        if (!isMemberCall(node, 'Alert', 'alert')) return;
        const [title, , buttons] = node.arguments;
        check(title);
        alertButtonTexts(buttons).forEach(check);
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-labels' },
  rules: { 'title-case': titleCaseLabel },
  isTitleCase,
  TITLE_CASE_LABEL_RULE,
};
