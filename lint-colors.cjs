const NO_COLOR_LITERAL_RULE = 'meetcal-colors/no-color-literal';

const NAME_THE_COLOR =
  'Read colors from src/constants (Palette, Colors or useAppColors()); give a new color a name there instead of writing its value here.';

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION_COLOR = /^(?:rgba?|hsla?|hwb)\(/i;

const isColorText = (text) => {
  const trimmed = text.trim();
  return HEX_COLOR.test(trimmed) || FUNCTION_COLOR.test(trimmed);
};

const noColorLiteral = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep color values in src/constants, where the palette names them' },
    schema: [],
    messages: { nameTheColor: NAME_THE_COLOR },
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value === 'string' && isColorText(node.value)) context.report({ node, messageId: 'nameTheColor' });
      },
      TemplateLiteral(node) {
        const head = node.quasis[0];
        if (head !== undefined && isColorText(head.value.cooked ?? head.value.raw)) context.report({ node, messageId: 'nameTheColor' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-colors' },
  rules: { 'no-color-literal': noColorLiteral },
  NO_COLOR_LITERAL_RULE,
};
