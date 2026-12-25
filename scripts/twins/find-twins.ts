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

const isPropertyName = (node: ts.Identifier) => ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;

const tokenOf = (node: ts.Node, file: ts.SourceFile, placeholders: ReadonlyMap<string, string>): string => {
  const text = node.getText(file);
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text);
  return ts.isIdentifier(node) && !isPropertyName(node) ? (placeholders.get(text) ?? text) : text;
};

const bodyTokens = (node: FunctionNode, file: ts.SourceFile): string[] => {
  if (!node.body) return [];
  const placeholders = namesDeclaredIn(node);
  const tokens: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isTypeNode(child)) return;
    const children = child.getChildren(file);
    if (children.length > 0) {
      children.forEach(visit);
      return;
    }
    const token = tokenOf(child, file, placeholders);
    if (token !== '' && token !== ';') tokens.push(token);
  };
  visit(comparedPart(node.body));
  return tokens;
};

export const findTwins = (sources: readonly SourceFile[]): TwinGroup[] => {
  const byBody = new Map<string, NamedFunction[]>();
  for (const { path, text } of sources) {
    const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    for (const { name, node } of namedFunctions(file)) {
      const tokens = bodyTokens(node, file);
      if (tokens.length < SMALLEST_BODY_TOKENS) continue;
      const key = `${runtimeOf(path)} ${tokens.join(' ')}`;
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
      byBody.set(key, [...(byBody.get(key) ?? []), { path, line, name }]);
    }
  }
  return [...byBody.values()].filter((group) => group.length > 1);
};

export const twinId = ({ path, name }: NamedFunction): string => `${path}#${name}`;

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
