import { dirname, join } from 'node:path';
import ts from 'typescript';

type ModuleExports = { named: Map<string, string>; everythingFrom: string[] };
export type ReExports = ReadonlyMap<string, ModuleExports>;

export const moduleId = (path: string): string => path.replace(/\.(?:[cm]?[jt]sx?)$/, '').replace(/\/index$/, '');

export const importedModule = (specifier: string, importer: string): string => {
  if (specifier.startsWith('@/assets/')) return moduleId(specifier.slice(2));
  if (specifier.startsWith('@/')) return moduleId(`src/${specifier.slice(2)}`);
  return specifier.startsWith('.') ? moduleId(join(dirname(importer), specifier)) : specifier.replace(/^node:/, '');
};

const declaredNames = (statement: ts.Statement): string[] => {
  if (ts.isVariableStatement(statement)) return statement.declarationList.declarations.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));
  return (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name ? [statement.name.text] : [];
};

const exportsOf = (file: ts.SourceFile): ModuleExports => {
  const here = moduleId(file.fileName);
  const named = new Map(file.statements.flatMap(declaredNames).map((name) => [name, `${here}#${name}`]));
  const everythingFrom: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = importedModule(statement.moduleSpecifier.text, file.fileName);
    if (!statement.exportClause) everythingFrom.push(from);
    else if (ts.isNamedExports(statement.exportClause)) {
      for (const { name, propertyName } of statement.exportClause.elements) named.set(name.text, `${from}#${(propertyName ?? name).text}`);
    }
  }
  return { named, everythingFrom };
};

export const reExportsIn = (files: readonly ts.SourceFile[]): ReExports => new Map(files.map((file) => [moduleId(file.fileName), exportsOf(file)]));

const originOf = (module: string, name: string, reExports: ReExports, seen: readonly string[] = []): string | null => {
  const exported = reExports.get(module);
  if (!exported || seen.includes(module)) return null;
  const found = exported.named.get(name);
  if (found === `${module}#${name}`) return found;
  if (found !== undefined) {
    const [from = '', original = ''] = found.split('#');
    return originOf(from, original, reExports, [...seen, module]) ?? found;
  }
  for (const from of exported.everythingFrom) {
    const origin = originOf(from, name, reExports, [...seen, module]);
    if (origin !== null) return origin;
  }
  return null;
};

const isPackage = (module: string, reExports: ReExports) => !module.includes('/') && !reExports.has(module);

export const importedMeanings = (file: ts.SourceFile, reExports: ReExports): [string, string][] =>
  file.statements.flatMap((statement): [string, string][] => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return [];
    const from = importedModule(statement.moduleSpecifier.text, file.fileName);
    const whole = `${from}#*`;
    const { name: defaultName, namedBindings } = statement.importClause ?? {};
    const byDefault: [string, string][] = defaultName ? [[defaultName.text, isPackage(from, reExports) ? whole : `${from}#default`]] : [];
    if (!namedBindings) return byDefault;
    if (ts.isNamespaceImport(namedBindings)) return [...byDefault, [namedBindings.name.text, whole]];
    const byName = namedBindings.elements.map(({ name, propertyName }): [string, string] => {
      const imported = (propertyName ?? name).text;
      return [name.text, originOf(from, imported, reExports) ?? `${from}#${imported}`];
    });
    return [...byDefault, ...byName];
  });
