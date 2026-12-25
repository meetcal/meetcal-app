const ONE_DATE_PARSER_RULE = 'meetcal-dates/one-date-parser';

const DIGITS = String.raw`(?:\\d|\[0-\d)`;
const CAPTURED_DIGITS = String.raw`\((?!\?)(?=[^()]*${DIGITS})(?:[^()]|\([^()]*\))*\)\??`;
const BARE_DIGITS = String.raw`(?:\\d(?:\{[\d,]+\}|\+)?)+`;
const DAY_PART = `(?:${CAPTURED_DIGITS}|${BARE_DIGITS})`;
const SPLIT_CLOCK = new RegExp(`${CAPTURED_DIGITS}:${CAPTURED_DIGITS}`);
const SPLIT_DAY = new RegExp(`${DAY_PART}-${DAY_PART}-${DAY_PART}`);
const WHOLE_DAY = new RegExp(`^${BARE_DIGITS}-${BARE_DIGITS}-${BARE_DIGITS}$`);

const withoutGroupNames = (pattern) => pattern.replace(/\\[()]/g, '_').replace(/\(\?<(?![=!])[^>]+>/g, '(');

const isStringRaw = (node) =>
  node.type === 'TaggedTemplateExpression' &&
  node.tag.type === 'MemberExpression' &&
  node.tag.object.name === 'String' &&
  node.tag.property.name === 'raw';

const templateText = (template, form) => template.quasis.map((quasi) => quasi.value[form]).join('_');

const writtenPattern = (node) => {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral') return templateText(node, 'cooked');
  return node && isStringRaw(node) ? templateText(node.quasi, 'raw') : undefined;
};

const NUMBER_READERS = new Set(['Number', 'parseInt', 'parseFloat']);
const DAY_PART_NAME = /year|month|day/i;

const isNumberReader = (node) =>
  (node?.type === 'Identifier' && NUMBER_READERS.has(node.name)) ||
  (node?.type === 'MemberExpression' && node.object.name === 'Number' && NUMBER_READERS.has(node.property.name));

const readsNumber = (node) => {
  if (isNumberReader(node)) return true;
  if (node?.type !== 'ArrowFunctionExpression') return false;
  const { body } = node;
  return (body.type === 'CallExpression' && isNumberReader(body.callee)) || (body.type === 'UnaryExpression' && body.operator === '+');
};

const isMethodCall = (node, name) =>
  node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === name;

const splitsOnHyphen = (node) =>
  isMethodCall(node, 'split') && (writtenPattern(node.arguments[0]) === '-' || node.arguments[0]?.regex?.pattern === '-');

const mapsPiecesToNumbers = (node) =>
  isMethodCall(node, 'map') && splitsOnHyphen(node.callee.object) && readsNumber(node.arguments[0]);

const namesDayParts = (pattern) =>
  pattern.type === 'ArrayPattern' &&
  pattern.elements.some((element) => DAY_PART_NAME.test((element?.type === 'AssignmentPattern' ? element.left : element)?.name));

const oneDateParser = {
  meta: {
    type: 'problem',
    docs: { description: 'Split a calendar day or a clock time only in src/utils/timezone.ts' },
    schema: [],
    messages: {
      calendarDay: 'Read a YYYY-MM-DD day with parseMeetCalendarDay from src/utils/timezone.ts; cut a timestamp with toMeetCalendarDate first.',
      clockTime: 'Read a clock time with parseClockTime or clockMinutes from src/utils/timezone.ts.',
    },
  },
  create(context) {
    const checkPattern = (node, written) => {
      if (written === undefined) return;
      const pattern = withoutGroupNames(written);
      const day = SPLIT_DAY.exec(pattern);
      if (day && !WHOLE_DAY.test(day[0])) context.report({ node, messageId: 'calendarDay' });
      if (SPLIT_CLOCK.test(pattern)) context.report({ node, messageId: 'clockTime' });
    };
    const checkConstructor = (node) => {
      if (node.callee.type === 'Identifier' && node.callee.name === 'RegExp') checkPattern(node, writtenPattern(node.arguments[0]));
    };
    return {
      Literal: (node) => checkPattern(node, node.regex?.pattern),
      NewExpression: checkConstructor,
      CallExpression: (node) => {
        checkConstructor(node);
        if (mapsPiecesToNumbers(node)) context.report({ node, messageId: 'calendarDay' });
      },
      VariableDeclarator: (node) => {
        if (splitsOnHyphen(node.init) && namesDayParts(node.id)) context.report({ node, messageId: 'calendarDay' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-dates' },
  rules: { 'one-date-parser': oneDateParser },
  ONE_DATE_PARSER_RULE,
};
