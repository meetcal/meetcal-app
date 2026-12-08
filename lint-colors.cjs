const NO_COLOR_LITERAL_RULE = 'meetcal-colors/no-color-literal';

const NAME_THE_COLOR =
  'Read colors from src/constants (Palette, Colors or useAppColors()); give a new color a name there instead of writing its value here.';

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNCTION_COLOR = /^(?:rgba?|hsla?|hwb)\(/i;
const COLOR_NAMED_KEY = /^(?:color|tint|\w+Color)$/;
const NOT_A_COLOR_VALUE = 'transparent';

const isColorText = (text) => {
  const trimmed = text.trim();
  return HEX_COLOR.test(trimmed) || FUNCTION_COLOR.test(trimmed);
};

const keyName = (key) => (key?.type === 'Identifier' || key?.type === 'JSXIdentifier' ? key.name : key?.type === 'Literal' ? String(key.value) : '');

const literalText = (value) => {
  if (value?.type === 'Literal' && typeof value.value === 'string') return value.value;
  if (value?.type === 'JSXExpressionContainer') return literalText(value.expression);
  return undefined;
};

const isNamedColorOnColorKey = (key, value) => {
  const text = literalText(value);
  return COLOR_NAMED_KEY.test(keyName(key)) && text !== undefined && text !== NOT_A_COLOR_VALUE && !isColorText(text);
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
      JSXAttribute(node) {
        if (isNamedColorOnColorKey(node.name, node.value)) context.report({ node: node.value, messageId: 'nameTheColor' });
      },
      Property(node) {
        if (isNamedColorOnColorKey(node.key, node.value)) context.report({ node: node.value, messageId: 'nameTheColor' });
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
