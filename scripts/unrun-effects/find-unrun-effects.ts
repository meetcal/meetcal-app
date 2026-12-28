import { relative } from 'node:path';
import ts from 'typescript';

const EFFECT_PROPERTY = '~effect/Effect';
const EXIT_PROPERTY = '~effect/Exit';

const DROPPED = 'this Effect is made and dropped, so it never runs. yield* it, return it, or run it with Effect.runFork.';
const IGNORED = 'this handler gives back an Effect that its caller ignores, so it never runs. Run it with Effect.runFork.';

const isAssignment = (node: ts.Expression) =>
  ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;

const droppedBy = (node: ts.Node): ts.Expression | null => {
  if (ts.isVoidExpression(node) || ts.isAwaitExpression(node)) return node.expression;
  if (!ts.isExpressionStatement(node) || isAssignment(node.expression) || ts.isAwaitExpression(node.expression)) return null;
  return node.expression;
};

const handedOverBy = (node: ts.Node): readonly ts.Expression[] => {
  if (ts.isCallExpression(node)) return node.arguments;
  if (ts.isJsxExpression(node)) return node.expression ? [node.expression] : [];
  return ts.isPropertyAssignment(node) ? [node.initializer] : [];
};

const typeQuestions = (checker: ts.TypeChecker) => {
  const known = new Map<ts.Type, boolean>();
  const readsAsEffect = (type: ts.Type): boolean => {
    if (type.isUnion()) return type.types.some(isEffect);
    if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) return false;
    return checker.getPropertyOfType(type, EFFECT_PROPERTY) !== undefined && checker.getPropertyOfType(type, EXIT_PROPERTY) === undefined;
  };
  const isEffect = (type: ts.Type): boolean => {
    const answer = known.get(type) ?? readsAsEffect(type);
    known.set(type, answer);
    return answer;
  };
  const answersOf = (type: ts.Type | undefined): ts.Type[] =>
    (type?.isUnion() ? type.types : type ? [type] : []).flatMap((one) => one.getCallSignatures()).map((signature) => checker.getReturnTypeOfSignature(signature));
  const ignoresItsAnswer = (handler: ts.Expression) => {
    const wanted = answersOf(checker.getContextualType(handler));
    return wanted.length > 0 && wanted.every(({ flags }) => (flags & ts.TypeFlags.Void) !== 0);
  };
  return {
    isEffect: (node: ts.Expression) => isEffect(checker.getTypeAtLocation(node)),
    isIgnoredHandler: (node: ts.Expression) => answersOf(checker.getTypeAtLocation(node)).some(isEffect) && ignoresItsAnswer(node),
  };
};

const unrunEffectsIn = (file: ts.SourceFile, checker: ts.TypeChecker): { node: ts.Node; problem: string }[] => {
  const { isEffect, isIgnoredHandler } = typeQuestions(checker);
  const found: { node: ts.Node; problem: string }[] = [];
  const visit = (node: ts.Node): void => {
    const dropped = droppedBy(node);
    if (dropped && isEffect(dropped)) found.push({ node: dropped, problem: DROPPED });
    for (const handler of handedOverBy(node)) if (isIgnoredHandler(handler)) found.push({ node: handler, problem: IGNORED });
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
