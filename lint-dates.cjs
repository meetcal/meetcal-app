const ONE_DATE_PARSER_RULE = 'meetcal-dates/one-date-parser';

const CAPTURED_DAY = String.raw`\d{4})-(\d{2})-(\d{2}`;
const CAPTURED_CLOCK = String.raw`(\d{1,2}):(\d{2})`;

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
    return {
      Literal(node) {
        const pattern = node.regex?.pattern;
        if (pattern === undefined) return;
        if (pattern.includes(CAPTURED_DAY)) context.report({ node, messageId: 'calendarDay' });
        if (pattern.includes(CAPTURED_CLOCK)) context.report({ node, messageId: 'clockTime' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-dates' },
  rules: { 'one-date-parser': oneDateParser },
  ONE_DATE_PARSER_RULE,
};
