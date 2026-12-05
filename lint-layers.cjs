const LIB_BELOW_UI_RULE = 'meetcal-layers/lib-below-ui';

const UI_LAYER_PREFIXES = ['@/components/', '@/app/', '@/hooks/', '@/contexts/'];

const isUiLayer = (specifier) => typeof specifier === 'string' && UI_LAYER_PREFIXES.some((prefix) => specifier.startsWith(prefix));

const libBelowUi = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep src/lib and src/utils from importing components, screens, hooks or contexts' },
    schema: [],
    messages: { libBelowUi: 'src/lib and src/utils sit below components, screens, hooks and contexts.' },
  },
  create(context) {
    const check = (source) => {
      if (source?.type === 'Literal' && isUiLayer(source.value)) context.report({ node: source, messageId: 'libBelowUi' });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-layers' },
  rules: { 'lib-below-ui': libBelowUi },
  LIB_BELOW_UI_RULE,
};
