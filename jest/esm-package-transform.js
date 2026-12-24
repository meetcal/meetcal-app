const ts = require('typescript');

const compilerOptions = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022,
  allowJs: true,
  removeComments: true,
  sourceMap: false,
};

module.exports = {
  process: (sourceText, sourcePath) => ({ code: ts.transpileModule(sourceText, { compilerOptions, fileName: sourcePath }).outputText }),
};
