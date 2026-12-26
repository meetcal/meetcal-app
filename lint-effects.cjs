const { isNamed } = require('./lint-ast.cjs');

const GENERATORS_RUN_BY_EFFECT_RULE = 'meetcal-effects/generators-run-by-effect';

const EFFECT_RUNNERS = ['gen', 'fn', 'fnUntraced'];

const isEffectRunner = (callee) =>
  callee.type === 'CallExpression'
    ? isEffectRunner(callee.callee)
    : callee.type === 'MemberExpression' && isNamed(callee.object, 'Effect') && EFFECT_RUNNERS.includes(callee.property.name);

const isRunByEffect = (node) => node.parent.type === 'CallExpression' && node.parent.callee !== node && isEffectRunner(node.parent.callee);

const generatorsRunByEffect = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow generators that no Effect runs, and delegation to a list' },
    schema: [],
    messages: {
      plainGenerator:
        "Wrap the generator in Effect.gen or Effect.fnUntraced, or return a list. The app build compiles yield* in an Effect body to yield (metro/plain-effect-yields.js), so delegating to a plain generator there fails with 'Not a valid effect'.",
      list: 'Pass the list to Effect.all: yield* in an Effect body takes one Effect.',
    },
  },
  create(context) {
    const check = (node) => {
      if (node.generator && !isRunByEffect(node)) context.report({ node, messageId: 'plainGenerator' });
    };
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      YieldExpression(node) {
        if (node.delegate && node.argument.type === 'ArrayExpression') context.report({ node, messageId: 'list' });
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-effects' },
  rules: { 'generators-run-by-effect': generatorsRunByEffect },
  GENERATORS_RUN_BY_EFFECT_RULE,
};
