const { relative } = require('node:path');

const { isNamed } = require('./lint-ast.cjs');

const GENERATORS_RUN_BY_EFFECT_RULE = 'meetcal-effects/generators-run-by-effect';
const NO_PROMISE_CODE_RULE = 'meetcal-effects/no-promise-code';

const PROMISE_EXCEPTIONS = [
  { file: 'src/utils/notifications.ts', name: 'handleNotification', why: 'expo-notifications waits for the Promise its handler returns' },
  { file: 'src/lib/api/transport.ts', name: 'fetch', why: 'the Convex client takes a fetch, which answers a Promise' },
  { file: 'src/lib/api/progress-fetch.ts', name: 'createProgressFetch', why: 'it makes a fetch for the Convex client' },
  { file: 'src/lib/effects.ts', name: 'microtaskPassed', why: 'a resolved Promise is how to wait for one microtask, also under fake timers' },
  { file: 'src/hooks/useSavedSessions.ts', name: 'getFlushToken', why: "it stands in for Clerk's getToken, which answers a Promise" },
];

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

const nameOf = (node) => {
  const named = node.type === 'VariableDeclarator' || node.type === 'FunctionDeclaration' ? node.id : node.type === 'Property' ? node.key : null;
  return named?.type === 'Identifier' ? named.name : null;
};

const isInside = (node, names) => {
  for (let around = node; around; around = around.parent) if (names.includes(nameOf(around))) return true;
  return false;
};

const PROMISE_METHODS = ['then', 'catch', 'finally'];

const PROMISE_TYPES = ['Promise', 'PromiseLike'];

const isPromiseType = (annotation) => {
  if (annotation?.type === 'TSUnionType') return annotation.types.some(isPromiseType);
  return annotation?.type === 'TSTypeReference' && PROMISE_TYPES.some((name) => isNamed(annotation.typeName, name));
};

const answersPromiseType = (annotation) => {
  if (annotation?.type === 'TSUnionType') return annotation.types.some(answersPromiseType);
  if (annotation?.type === 'TSParenthesizedType') return answersPromiseType(annotation.typeAnnotation);
  return annotation?.type === 'TSFunctionType' && isPromiseType(annotation.returnType?.typeAnnotation);
};

const answersPromise = (node) => {
  const { parent } = node;
  const holder = parent.type === 'VariableDeclarator' ? parent.id : parent.type === 'PropertyDefinition' ? parent : null;
  return isPromiseType(node.returnType?.typeAnnotation) || answersPromiseType(holder?.typeAnnotation?.typeAnnotation);
};

const noPromiseCode = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow async functions and Promise code where the app uses Effect' },
    schema: [],
    messages: {
      promiseCode:
        '{{code}} is Promise code, and the app uses Effect. Write an Effect: Effect.gen for the steps, attempting (src/lib/effects.ts) around a library call that answers a Promise, Effect.all or Effect.forEach for several at once. docs/effect.md has the patterns. PROMISE_EXCEPTIONS in lint-effects.cjs names the exceptions; only the user adds one.',
    },
  },
  create(context) {
    const file = relative(context.cwd, context.filename).replaceAll('\\', '/');
    const exempt = PROMISE_EXCEPTIONS.filter((exception) => exception.file === file).map(({ name }) => name);
    const effectModules = new Set();
    const report = (node, code) => {
      if (!isInside(node, exempt)) context.report({ node, messageId: 'promiseCode', data: { code } });
    };
    const checkFunction = (node) => {
      if (node.async) report(node, 'An async function');
      else if (answersPromise(node)) report(node, 'A function that answers a Promise');
    };
    return {
      ImportDeclaration(node) {
        if (node.source.value.startsWith('effect/')) for (const { local } of node.specifiers) effectModules.add(local.name);
      },
      FunctionDeclaration: checkFunction,
      FunctionExpression: checkFunction,
      ArrowFunctionExpression: checkFunction,
      NewExpression(node) {
        if (isNamed(node.callee, 'Promise')) report(node, 'new Promise');
      },
      CallExpression({ callee }) {
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        const { object, property } = callee;
        if (isNamed(object, 'Promise')) report(callee, `Promise.${property.name}`);
        else if (PROMISE_METHODS.includes(property.name) && !(object.type === 'Identifier' && effectModules.has(object.name))) report(property, `.${property.name}()`);
      },
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-effects' },
  rules: { 'generators-run-by-effect': generatorsRunByEffect, 'no-promise-code': noPromiseCode },
  GENERATORS_RUN_BY_EFFECT_RULE,
  NO_PROMISE_CODE_RULE,
  PROMISE_EXCEPTIONS,
};
