import { dirname, join } from 'node:path';
import ts from 'typescript';

export type SourceFile = { path: string; text: string };
export type NamedFunction = { path: string; line: number; name: string };
export type TwinGroup = readonly NamedFunction[];

const SMALLEST_BODY_TOKENS = 8;

const RUNTIMES = [
  ['app', /^src\//],
  ['convex', /^convex\//],
  ['tooling', /^(?:scripts|plugins)\//],
] as const;

const runtimeOf = (path: string) => RUNTIMES.find(([, pattern]) => pattern.test(path))?.[0] ?? null;

export const isTwinSource = (path: string): boolean =>
  /\.tsx?$/.test(path) && runtimeOf(path) !== null && !/\.test\.tsx?$|\.d\.ts$|\/_generated\/|\/test-support\//.test(path);

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;

const isFunctionNode = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

const namedFunctions = (file: ts.SourceFile): { name: string; node: FunctionNode }[] =>
  file.statements.flatMap((statement): { name: string; node: FunctionNode }[] => {
    if (ts.isFunctionDeclaration(statement) && statement.name) return [{ name: statement.name.text, node: statement }];
    if (!ts.isVariableStatement(statement)) return [];
    return statement.declarationList.declarations.flatMap(({ name, initializer }) =>
      isFunctionNode(initializer) && ts.isIdentifier(name) ? [{ name: name.text, node: initializer }] : [],
    );
  });

const namesDeclaredIn = (node: FunctionNode): Map<string, string> => {
  const placeholders = new Map<string, string>();
  const declare = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) {
      placeholders.set(name.text, `$${placeholders.size}`);
      return;
    }
    for (const element of name.elements) if (ts.isBindingElement(element)) declare(element.name);
  };
  const visit = (child: ts.Node) => {
    if (ts.isParameter(child) || ts.isVariableDeclaration(child)) declare(child.name);
    ts.forEachChild(child, visit);
  };
  ts.forEachChild(node, visit);
  return placeholders;
};

const comparedPart = (body: ts.ConciseBody): ts.Node => {
  if (!ts.isBlock(body) || body.statements.length !== 1) return body;
  const [only] = body.statements;
  return only && ts.isReturnStatement(only) && only.expression ? only.expression : body;
};

const isPropertyName = (node: ts.Identifier) => {
  const { parent } = node;
  if (ts.isBindingElement(parent)) return parent.propertyName === node;
  return (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isJsxAttribute(parent)) && parent.name === node;
};

const isShorthand = (node: ts.Identifier) => {
  const { parent } = node;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  return ts.isBindingElement(parent) && parent.name === node && !parent.propertyName && ts.isObjectBindingPattern(parent.parent);
};

const isLiteral = (node: ts.Expression) => ts.isLiteralExpression(node) || (ts.isPrefixUnaryExpression(node) && ts.isLiteralExpression(node.operand));

const isPunctuationThatChangesNothing = (child: ts.Node, siblings: readonly ts.Node[]) =>
  child.kind === ts.SyntaxKind.SemicolonToken || (child.kind === ts.SyntaxKind.CommaToken && child === siblings.at(-1));

const meaningfulChildren = (node: ts.Node, file: ts.SourceFile): ts.Node[] =>
  node.getChildren(file).filter((child, _, siblings) => !isPunctuationThatChangesNothing(child, siblings));

const withoutTypes = (node: ts.Node, file: ts.SourceFile): string => {
  if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return '';
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  if (node.getChildCount(file) === 0) return node.getText(file);
  return meaningfulChildren(node, file).map((child) => withoutTypes(child, file)).join(' ');
};

const valueOf = (node: ts.Expression): ts.Expression => (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node) ? valueOf(node.expression) : node);

const meaningOf = (name: string, initializer: ts.Expression, file: ts.SourceFile): string => {
  const value = valueOf(initializer);
  return isLiteral(value) || isFunctionNode(value) ? withoutTypes(value, file) : `${name}=${withoutTypes(value, file)}`;
};

const importedModule = (specifier: string, importer: string): string => {
  if (specifier.startsWith('@/')) return `src/${specifier.slice(2)}`;
  return specifier.startsWith('.') ? join(dirname(importer), specifier) : specifier;
};

const importedMeanings = (file: ts.SourceFile): [string, string][] =>
  file.statements.flatMap((statement): [string, string][] => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const from = importedModule(statement.moduleSpecifier.text, file.fileName);
    const { name: defaultName, namedBindings } = statement.importClause ?? {};
    const byDefault: [string, string][] = defaultName ? [[defaultName.text, `${from}#default`]] : [];
    if (!namedBindings) return byDefault;
    if (ts.isNamespaceImport(namedBindings)) return [...byDefault, [namedBindings.name.text, `${from}#*`]];
    return [...byDefault, ...namedBindings.elements.map(({ name, propertyName }): [string, string] => [name.text, `${from}#${(propertyName ?? name).text}`])];
  });

const fileLevelMeanings = (file: ts.SourceFile): Map<string, string> => {
  const meanings = new Map<string, string>(importedMeanings(file));
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) meanings.set(statement.name.text, withoutTypes(statement, file));
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (ts.isIdentifier(name) && initializer) meanings.set(name.text, meaningOf(name.text, initializer, file));
    }
  }
  return meanings;
};

type Names = { placeholders: ReadonlyMap<string, string>; meanings: ReadonlyMap<string, string> };

const tokenOf = (node: ts.Node, file: ts.SourceFile, { placeholders, meanings }: Names): string => {
  const text = node.getText(file);
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  if (!ts.isIdentifier(node) || isPropertyName(node)) return text;
  const meaning = placeholders.get(text) ?? meanings.get(text) ?? text;
  return isShorthand(node) ? `${text}:${meaning}` : meaning;
};

const changesTheMeaning = ({ name, initializer, dotDotDotToken }: ts.ParameterDeclaration) =>
  !ts.isIdentifier(name) || initializer !== undefined || dotDotDotToken !== undefined;

const bodyTokens = (node: FunctionNode, file: ts.SourceFile, meanings: ReadonlyMap<string, string>): string[] => {
  if (!node.body) return [];
  const names = { placeholders: namesDeclaredIn(node), meanings };
  const tokens: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isTypeNode(child)) return;
    if (child.getChildCount(file) > 0) {
      meaningfulChildren(child, file).forEach(visit);
      return;
    }
    const token = tokenOf(child, file, names);
    if (token !== '') tokens.push(token);
  };
  visit(comparedPart(node.body));
  if (tokens.length < SMALLEST_BODY_TOKENS) return [];
  node.parameters.filter(changesTheMeaning).forEach(visit);
  return tokens;
};

export const findTwins = (sources: readonly SourceFile[]): TwinGroup[] => {
  const byBody = new Map<string, NamedFunction[]>();
  for (const { path, text } of sources) {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const meanings = fileLevelMeanings(file);
    for (const { name, node } of namedFunctions(file)) {
      const tokens = bodyTokens(node, file, meanings);
      if (tokens.length === 0) continue;
      const key = `${runtimeOf(path)} ${tokens.join(' ')}`;
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      byBody.set(key, [...(byBody.get(key) ?? []), { path, line, name }]);
    }
  }
  return [...byBody.values()].filter((group) => group.length > 1);
};

const twinId = ({ path, name }: NamedFunction): string => `${path}#${name}`;

export const newTwins = (groups: readonly TwinGroup[], known: readonly (readonly string[])[]): TwinGroup[] => {
  const knownTogether = known.map((ids) => new Set(ids));
  return groups.filter((group) => !knownTogether.some((ids) => group.every((twin) => ids.has(twinId(twin)))));
};

export const staleTwins = (groups: readonly TwinGroup[], known: readonly (readonly string[])[]): string[] => {
  const existing = new Set(groups.map((group) => group.map(twinId).sort().join(', ')));
  return known.map((ids) => [...ids].sort().join(', ')).filter((ids) => !existing.has(ids));
};

export const describeTwins = (group: TwinGroup): string =>
  `The same function is written ${group.length} times: ${group.map(({ path, line, name }) => `${name} (${path}:${line})`).join(', ')}. Keep one and import it; move it to a shared module when neither file should import the other.`;
