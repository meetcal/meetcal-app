import { basename, extname } from 'node:path'
import { isLintedByOxlint } from '../../comment-policy.cjs'

export type CommentLanguage =
  | 'rust'
  | 'roc'
  | 'swift'
  | 'kotlin'
  | 'groovy'
  | 'c'
  | 'css'
  | 'jsonc'
  | 'shell'
  | 'toml'
  | 'yaml'
  | 'ruby'
  | 'hashLines'
  | 'ignoreFile'
  | 'xml'
  | 'html'
  | 'innoSetup'
  | 'python'
  | 'lean'
  | 'typeScriptOutsideOxlint'
  | 'javaScriptOutsideOxlint'
  | 'jsxOutsideOxlint'

const languageByExtension: Record<string, CommentLanguage> = {
  '.rs': 'rust',
  '.roc': 'roc',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.gradle': 'groovy',
  '.c': 'c',
  '.h': 'c',
  '.m': 'c',
  '.mm': 'c',
  '.css': 'css',
  '.json': 'jsonc',
  '.jsonc': 'jsonc',
  '.sh': 'shell',
  '.bash': 'shell',
  '.toml': 'toml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.podspec': 'ruby',
  '.rb': 'ruby',
  '.desktop': 'hashLines',
  '.properties': 'hashLines',
  '.xml': 'xml',
  '.plist': 'xml',
  '.manifest': 'xml',
  '.html': 'html',
  '.iss': 'innoSetup',
  '.py': 'python',
  '.lean': 'lean',
}

const ignoreFileNames = new Set(['.gitignore', '.npmrc', '.easignore', '.fingerprintignore', '.dockerignore', '.prettierignore'])

const languageOutsideOxlintByExtension: Record<string, CommentLanguage> = {
  '.ts': 'typeScriptOutsideOxlint',
  '.mts': 'typeScriptOutsideOxlint',
  '.cts': 'typeScriptOutsideOxlint',
  '.js': 'javaScriptOutsideOxlint',
  '.mjs': 'javaScriptOutsideOxlint',
  '.cjs': 'javaScriptOutsideOxlint',
  '.tsx': 'jsxOutsideOxlint',
  '.jsx': 'jsxOutsideOxlint',
}

export const commentLanguageOf = (path: string): CommentLanguage | null => {
  const name = basename(path)
  if (ignoreFileNames.has(name)) return 'ignoreFile'
  const javaScriptLanguage = languageOutsideOxlintByExtension[extname(name).toLowerCase()]
  if (javaScriptLanguage) return isLintedByOxlint(path) ? null : javaScriptLanguage
  return languageByExtension[extname(name).toLowerCase()] ?? null
}
