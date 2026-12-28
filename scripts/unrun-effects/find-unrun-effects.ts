import { relative } from 'node:path';
import ts from 'typescript';

const EFFECT_PROPERTY = '~effect/Effect';
const NOT_WAITING_TO_RUN = ['~effect/Exit', 'stack'];
const HOLDS_ITS_RESULT = new Set(['Fiber', 'Promise']);

const DROPPED = 'this Effect is made and dropped, so it never runs. yield* it, return it, run it with Effect.runFork, or use Effect.flatMap where Effect.map gives one back.';
const IGNORED = 'this handler gives back an Effect that its caller ignores, so it never runs. Run it with Effect.runFork.';

const isAssignment = (node: ts.BinaryExpression) =>
  node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

const valuesOf = (node: ts.Expression): ts.Expression[] => {
  if (ts.isParenthesizedExpression(node)) return valuesOf(node.expression);
  if (ts.isConditionalExpression(node)) return [...valuesOf(node.whenTrue), ...valuesOf(node.whenFalse)];
  if (!ts.isBinaryExpression(node)) return [node];
  return isAssignment(node) ? [] : valuesOf(node.right);
};

const droppedBy = (node: ts.Node): ts.Expression[] => {
  if (ts.isExpressionStatement(node)) return valuesOf(node.expression);
  return ts.isVoidExpression(node) ? valuesOf(node.expression) : [];
};

const isFunction = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

const EITHER_SIDE = [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];

const isRestated = (node: ts.Node): node is ts.ParenthesizedExpression | ts.NonNullExpression | ts.AsExpression | ts.SatisfiesExpression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node);

const isChoice = (node: ts.Node): boolean => isRestated(node) || ts.isConditionalExpression(node) || (ts.isBinaryExpression(node) && !isAssignment(node));

const choicesOf = (node: ts.Expression): ts.Expression[] => {
  if (isRestated(node)) return choicesOf(node.expression);
  if (ts.isConditionalExpression(node)) return [...choicesOf(node.whenTrue), ...choicesOf(node.whenFalse)];
  if (!ts.isBinaryExpression(node) || isAssignment(node)) return [node];
  return [...(EITHER_SIDE.includes(node.operatorToken.kind) ? choicesOf(node.left) : []), ...choicesOf(node.right)];
};

const isNamedValue = (node: ts.Expression) => ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isCallExpression(node);

const handedOverBy = (node: ts.Node): readonly (ts.Expression | undefined)[] => {
  if (ts.isCallExpression(node)) return node.arguments;
  if (ts.isJsxExpression(node) || ts.isReturnStatement(node)) return [node.expression];
  if (ts.isPropertyAssignment(node) || (ts.isVariableDeclaration(node) && node.type)) return [node.initializer];
  return ts.isArrowFunction(node) && !ts.isBlock(node.body) ? [node.body] : [];
};

const handlersIn = (node: ts.Node): readonly ts.Expression[] => {
  const named = handedOverBy(node).flatMap((value) => (value ? choicesOf(value).filter(isNamedValue) : []));
  return isFunction(node) ? [node, ...named] : named;
};

const EVENT_NAME = /^on[A-Z]/;

const isForAnEvent = (node: ts.Node): boolean => {
  if (isChoice(node.parent)) return isForAnEvent(node.parent);
  const place = ts.isJsxExpression(node.parent) ? node.parent.parent : ts.isPropertyAssignment(node.parent) ? node.parent : node;
  return (ts.isJsxAttribute(place) || ts.isObjectLiteralElement(place)) && EVENT_NAME.test(place.name?.getText() ?? '');
};

const typeQuestions = (checker: ts.TypeChecker) => {
  const known = new Map<ts.Type, boolean>();
  const has = (type: ts.Type, property: string) => checker.getPropertyOfType(type, property) !== undefined;
  const readsAsEffect = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(isEffect);
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return false;
    return has(type, EFFECT_PROPERTY) && !NOT_WAITING_TO_RUN.some((property) => has(type, property));
  };
  const isEffect = (type: ts.Type): boolean => {
    const answer = known.get(type) ?? readsAsEffect(type);
    known.set(type, answer);
    return answer;
  };
  const contentsOf = (type: ts.Type): readonly ts.Type[] =>
    checker.isArrayType(type) || checker.isTupleType(type) || HOLDS_ITS_RESULT.has(type.symbol?.name) ? checker.getTypeArguments(type as ts.TypeReference) : [];
  const holdsEffect = (type: ts.Type): boolean => isEffect(type) || (type.isUnion() ? type.types.some(holdsEffect) : contentsOf(type).some(isEffect));
  const answersOf = (type: ts.Type | undefined): ts.Type[] =>
    (type?.isUnion() ? type.types : type ? [type] : []).flatMap((one) => one.getCallSignatures()).map((signature) => checker.getReturnTypeOfSignature(signature));
  const ignoresTheAnswer = (wanted: ts.Type | undefined, handler: ts.Node) => {
    const answers = answersOf(wanted);
    const ignored = ts.TypeFlags.Void | ts.TypeFlags.Unknown | (isForAnEvent(handler) ? ts.TypeFlags.Any : 0);
    return answers.length > 0 && answers.every(({ flags }) => (flags & ignored) !== 0);
  };
  const wantedFor = (member: ts.MethodDeclaration | ts.ShorthandPropertyAssignment): ts.Type | undefined => {
    const wanted = ts.isObjectLiteralExpression(member.parent) ? checker.getContextualType(member.parent) : undefined;
    const property = wanted && checker.getPropertyOfType(checker.getNonNullableType(wanted), member.name.getText());
    return property && checker.getTypeOfSymbolAtLocation(property, member);
  };
  const givesEffect = (node: ts.Node) => answersOf(checker.getTypeAtLocation(node)).some(holdsEffect);
  return {
    isEffect: (node: ts.Expression) => isEffect(checker.getTypeAtLocation(node)),
    isLeftUnrun: (node: ts.Expression) => {
      const type = checker.getTypeAtLocation(node);
      return holdsEffect(type) || (ts.isNewExpression(node) && has(type, EFFECT_PROPERTY));
    },
    isIgnoredHandler: (node: ts.Expression) => givesEffect(node) && ignoresTheAnswer(checker.getContextualType(node), node),
    isIgnoredMember: (node: ts.MethodDeclaration | ts.ShorthandPropertyAssignment) => givesEffect(node.name) && ignoresTheAnswer(wantedFor(node), node),
  };
};

const unrunEffectsIn = (file: ts.SourceFile, checker: ts.TypeChecker): { node: ts.Node; problem: string }[] => {
  const { isEffect, isLeftUnrun, isIgnoredHandler, isIgnoredMember } = typeQuestions(checker);
  const found: { node: ts.Node; problem: string }[] = [];
  const visit = (node: ts.Node): void => {
    for (const dropped of droppedBy(node)) if (isLeftUnrun(dropped)) found.push({ node: dropped, problem: DROPPED });
    if (ts.isAwaitExpression(node) && !ts.isExpressionStatement(node.parent) && isEffect(node.expression)) found.push({ node, problem: DROPPED });
    for (const handler of handlersIn(node)) if (isIgnoredHandler(handler)) found.push({ node: handler, problem: IGNORED });
    if ((ts.isMethodDeclaration(node) || ts.isShorthandPropertyAssignment(node)) && isIgnoredMember(node)) found.push({ node, problem: IGNORED });
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

const programOf = (root: string): ts.Program => {
  const host: ts.ParseConfigFileHost = {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: ({ messageText }) => {
      throw new Error(ts.flattenDiagnosticMessageText(messageText, '\n'));
    },
  };
  const config = ts.getParsedCommandLineOfConfigFile(`${root}/tsconfig.json`, { noEmit: true, skipLibCheck: true }, host);
  if (!config) throw new Error(`No tsconfig.json in ${root}`);
  return ts.createProgram(config.fileNames, config.options);
};

export const unrunEffects = (root: string, only: readonly string[] = []): string[] => {
  const program = programOf(root);
  const checker = program.getTypeChecker();
  const own = program.getSourceFiles().filter((file) => !file.isDeclarationFile && !file.fileName.includes('/node_modules/'));
  const wanted = own.filter(({ fileName }) => only.length === 0 || only.includes(relative(root, fileName)));
  return wanted.flatMap((file) =>
    unrunEffectsIn(file, checker).map(
      ({ node, problem }) => `${relative(root, file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${problem}`,
    ),
  );
};
