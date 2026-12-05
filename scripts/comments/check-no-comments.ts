import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { isAllowedJavaScriptComment, isExemptFromCommentPolicy } from '../../comment-policy.cjs'
import { commentLanguageOf } from './comment-languages'
import type { CommentLanguage } from './comment-languages'

export type FoundComment = { line: number; text: string }

type LineLocator = (index: number) => number

const createLineLocator = (source: string): LineLocator => {
  const lineStartIndexes = [0]
  for (let index = 0; index < source.length; index++) if (source[index] === '\n') lineStartIndexes.push(index + 1)
  return (index) => {
    let low = 0
    let high = lineStartIndexes.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (lineStartIndexes[middle]! <= index) low = middle
      else high = middle - 1
    }
    return low + 1
  }
}

const endOfLine = (source: string, index: number): number => {
  const newline = source.indexOf('\n', index)
  return newline === -1 ? source.length : newline
}

type StringInterpolation = { quote: string; opener: string; closer: string }

type CFamilySyntax = {
  lineCommentMarker: '//' | '#' | '--' | null
  blockComments: 'none' | 'flat' | 'nested'
  blockDelimiters: readonly [string, string]
  escapingQuotes: readonly string[]
  literalQuotes: readonly string[]
  tripleQuotes: readonly string[]
  interpolation: StringInterpolation | null
  characterLiteralQuote: "'" | null
  rustLiterals: boolean
  swiftRawStrings: boolean
}

const plainSyntax: CFamilySyntax = {
  lineCommentMarker: '//',
  blockComments: 'flat',
  blockDelimiters: ['/*', '*/'],
  escapingQuotes: ['"'],
  literalQuotes: [],
  tripleQuotes: [],
  interpolation: null,
  characterLiteralQuote: null,
  rustLiterals: false,
  swiftRawStrings: false,
}

const cFamilySyntaxByLanguage = {
  rust: { ...plainSyntax, blockComments: 'nested', rustLiterals: true },
  roc: {
    ...plainSyntax, lineCommentMarker: '#', blockComments: 'none', tripleQuotes: ['"'],
    interpolation: { quote: '"', opener: '${', closer: '}' }, characterLiteralQuote: "'",
  },
  swift: {
    ...plainSyntax, blockComments: 'nested', tripleQuotes: ['"'],
    interpolation: { quote: '"', opener: '\\(', closer: ')' }, swiftRawStrings: true,
  },
  kotlin: {
    ...plainSyntax, blockComments: 'nested', tripleQuotes: ['"'],
    interpolation: { quote: '"', opener: '${', closer: '}' }, characterLiteralQuote: "'",
  },
  groovy: {
    ...plainSyntax, escapingQuotes: ['"', "'"], tripleQuotes: ['"', "'"],
    interpolation: { quote: '"', opener: '${', closer: '}' },
  },
  c: { ...plainSyntax, characterLiteralQuote: "'" },
  css: { ...plainSyntax, lineCommentMarker: null, escapingQuotes: ['"', "'"] },
  jsonc: plainSyntax,
  toml: { ...plainSyntax, lineCommentMarker: '#', blockComments: 'none', literalQuotes: ["'"], tripleQuotes: ['"', "'"] },
  ruby: {
    ...plainSyntax, lineCommentMarker: '#', blockComments: 'none', escapingQuotes: ['"', "'"],
    interpolation: { quote: '"', opener: '#{', closer: '}' },
  },
  python: {
    ...plainSyntax, lineCommentMarker: '#', blockComments: 'none', escapingQuotes: ['"', "'"], tripleQuotes: ['"', "'"],
  },
  lean: { ...plainSyntax, lineCommentMarker: '--', blockComments: 'nested', blockDelimiters: ['/-', '-/'], characterLiteralQuote: "'" },
  browserScript: { ...plainSyntax, escapingQuotes: ['"', "'", '`'], interpolation: { quote: '`', opener: '${', closer: '}' } },
} satisfies Record<string, CFamilySyntax>

class CFamilyScanner {
  readonly comments: { start: number; end: number }[] = []

  constructor(private readonly source: string, private readonly syntax: CFamilySyntax) {}

  scanCode(start: number, closingCharacter: string | null): number {
    const { source, syntax } = this
    const openingCharacter = closingCharacter === '}' ? '{' : '('
    let bracketDepth = 0
    let index = start
    while (index < source.length) {
      const character = source[index]!
      if (closingCharacter !== null && character === openingCharacter) bracketDepth++
      if (closingCharacter !== null && character === closingCharacter) {
        if (bracketDepth === 0) return index + 1
        bracketDepth--
      }
      if (syntax.lineCommentMarker && source.startsWith(syntax.lineCommentMarker, index)) {
        const end = endOfLine(source, index)
        this.comments.push({ start: index, end })
        index = end
      } else if (syntax.blockComments !== 'none' && source.startsWith(syntax.blockDelimiters[0], index)) {
        index = this.skipBlockComment(index)
      } else {
        index = this.skipLiteralOrCharacter(index)
      }
    }
    return index
  }

  private skipBlockComment(start: number): number {
    const { source, syntax } = this
    let depth = 0
    let index = start
    while (index < source.length) {
      if (source.startsWith(syntax.blockDelimiters[0], index)) {
        if (depth === 0 || syntax.blockComments === 'nested') depth++
        index += 2
      } else if (source.startsWith(syntax.blockDelimiters[1], index)) {
        depth--
        index += 2
        if (depth === 0) break
      } else {
        index++
      }
    }
    this.comments.push({ start, end: index })
    return index
  }

  private skipLiteralOrCharacter(index: number): number {
    const { source, syntax } = this
    const character = source[index]!
    if (syntax.rustLiterals) {
      const rustEnd = this.skipRustLiteral(index)
      if (rustEnd !== null) return rustEnd
    }
    if (syntax.swiftRawStrings && character === '#') {
      const swiftEnd = this.skipSwiftRawString(index)
      if (swiftEnd !== null) return swiftEnd
    }
    const interpolates = syntax.interpolation?.quote === character
    const escapes = !syntax.literalQuotes.includes(character)
    if (syntax.tripleQuotes.includes(character) && source.startsWith(character.repeat(3), index)) {
      return this.skipQuoted(index + 3, character.repeat(3), { interpolates, escapes })
    }
    if (syntax.escapingQuotes.includes(character) || syntax.literalQuotes.includes(character)) {
      return this.skipQuoted(index + 1, character, { interpolates, escapes })
    }
    if (syntax.characterLiteralQuote === character) return this.skipQuoted(index + 1, character, { interpolates: false, escapes: true })
    return index + 1
  }

  private skipQuoted(start: number, terminator: string, rules: { interpolates: boolean; escapes: boolean }): number {
    const { source } = this
    const interpolation = rules.interpolates ? this.syntax.interpolation : null
    let index = start
    while (index < source.length) {
      if (source.startsWith(terminator, index)) return index + terminator.length
      if (interpolation && source.startsWith(interpolation.opener, index)) {
        index = this.scanCode(index + interpolation.opener.length, interpolation.closer)
      } else if (rules.escapes && source[index] === '\\') {
        index += 2
      } else {
        index++
      }
    }
    return index
  }

  private skipSwiftRawString(start: number): number | null {
    const { source } = this
    let hashCount = 0
    while (source[start + hashCount] === '#') hashCount++
    const quoteIndex = start + hashCount
    if (source[quoteIndex] !== '"') return null
    const quote = source.startsWith('"""', quoteIndex) ? '"""' : '"'
    const terminator = quote + '#'.repeat(hashCount)
    const end = source.indexOf(terminator, quoteIndex + quote.length)
    return end === -1 ? source.length : end + terminator.length
  }

  private skipRustLiteral(index: number): number | null {
    const { source } = this
    const character = source[index]!
    if (character === "'") return this.skipRustCharacterOrLifetime(index)
    if (!/[A-Za-z_]/.test(character) || (index > 0 && /[A-Za-z0-9_]/.test(source[index - 1]!))) return null
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index, index + 64))![0]
    const afterIdentifier = index + identifier.length
    const rawStringHashes = /^#*(?=")/.exec(source.slice(afterIdentifier, afterIdentifier + 256))
    if (['r', 'br', 'cr'].includes(identifier) && rawStringHashes) {
      const terminator = '"' + rawStringHashes[0]
      const end = source.indexOf(terminator, afterIdentifier + rawStringHashes[0].length + 1)
      return end === -1 ? source.length : end + terminator.length
    }
    if (['b', 'c'].includes(identifier) && source[afterIdentifier] === '"') {
      return this.skipQuoted(afterIdentifier + 1, '"', { interpolates: false, escapes: true })
    }
    if (identifier === 'b' && source[afterIdentifier] === "'") {
      return this.skipQuoted(afterIdentifier + 1, "'", { interpolates: false, escapes: true })
    }
    return afterIdentifier
  }

  private skipRustCharacterOrLifetime(index: number): number {
    const { source } = this
    if (source[index + 1] === '\\') return this.skipQuoted(index + 1, "'", { interpolates: false, escapes: true })
    const codePoint = source.codePointAt(index + 1)
    if (codePoint === undefined) return index + 1
    const characterLength = codePoint > 0xffff ? 2 : 1
    if (source[index + 1 + characterLength] === "'") return index + 2 + characterLength
    return index + 1
  }
}

const findCFamilyComments = (source: string, syntax: CFamilySyntax, offset = 0): { start: number; end: number }[] => {
  const scanner = new CFamilyScanner(source, syntax)
  scanner.scanCode(0, null)
  return scanner.comments.map(({ start, end }) => ({ start: start + offset, end: end + offset }))
}

const shellCommentBoundary = /[\s;&|()]/

class ShellScanner {
  readonly comments: { start: number; end: number }[] = []

  constructor(private readonly source: string) {}

  scanCode(start: number, closesSubstitution: boolean): number {
    const { source } = this
    let index = start
    let depth = 0
    while (index < source.length) {
      const character = source[index]!
      if (character === '\\') {
        index += 2
      } else if (character === '$' && source[index + 1] === "'") {
        index = this.skipAnsiQuoted(index + 2)
      } else if (character === "'") {
        const end = source.indexOf("'", index + 1)
        index = end === -1 ? source.length : end + 1
      } else if (character === '"') {
        index = this.skipDoubleQuoted(index + 1)
      } else if (character === '`') {
        index = this.skipBackquoted(index + 1)
      } else if (character === '#' && (index === 0 || shellCommentBoundary.test(source[index - 1]!))) {
        const end = endOfLine(source, index)
        this.comments.push({ start: index, end })
        index = end
      } else if (source.startsWith('<<', index) && !source.startsWith('<<<', index)) {
        index = this.skipHeredoc(index)
      } else if (closesSubstitution && character === '(') {
        depth++
        index++
      } else if (closesSubstitution && character === ')') {
        if (depth === 0) return index + 1
        depth--
        index++
      } else {
        index++
      }
    }
    return index
  }

  private skipHeredoc(start: number): number {
    const { source } = this
    const heredoc = /^<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(source.slice(start, start + 80))
    if (!heredoc) return start + 2
    const terminator = heredoc[1]!
    let lineStart = endOfLine(source, start) + 1
    while (lineStart < source.length) {
      const lineEnd = endOfLine(source, lineStart)
      if (source.slice(lineStart, lineEnd).trim() === terminator) return lineEnd
      lineStart = lineEnd + 1
    }
    return source.length
  }

  private skipDoubleQuoted(start: number): number {
    const { source } = this
    let index = start
    while (index < source.length) {
      if (source[index] === '\\') index += 2
      else if (source[index] === '"') return index + 1
      else if (source.startsWith('$(', index)) index = this.scanCode(index + 2, true)
      else if (source[index] === '`') index = this.skipBackquoted(index + 1)
      else index++
    }
    return index
  }

  private skipBackquoted(start: number): number {
    const { source } = this
    let index = start
    while (index < source.length) {
      if (source[index] === '\\') index += 2
      else if (source[index] === '`') return index + 1
      else index++
    }
    return index
  }

  private skipAnsiQuoted(start: number): number {
    const { source } = this
    let index = start
    while (index < source.length) {
      if (source[index] === '\\') index += 2
      else if (source[index] === "'") return index + 1
      else index++
    }
    return index
  }
}

const findShellComments = (source: string): { start: number; end: number }[] => {
  const scanner = new ShellScanner(source)
  scanner.scanCode(source.startsWith('#!') ? endOfLine(source, 0) : 0, false)
  return scanner.comments
}

const yamlBlockScalarIndicator = /(?:^|[:\-]\s*)[|>][+-]?\d*\s*$/

const findYamlComments = (source: string): { start: number; end: number }[] => {
  const comments: { start: number; end: number }[] = []
  let lineStart = 0
  let blockScalarParentIndent: number | null = null
  while (lineStart <= source.length) {
    const lineEnd = endOfLine(source, lineStart)
    const line = source.slice(lineStart, lineEnd)
    const indent = line.length - line.trimStart().length
    const isBlank = line.trim() === ''
    if (blockScalarParentIndent !== null && (isBlank || indent > blockScalarParentIndent)) {
      lineStart = lineEnd + 1
      continue
    }
    blockScalarParentIndent = null
    const commentColumn = yamlCommentColumn(line)
    const content = commentColumn === null ? line : line.slice(0, commentColumn)
    if (commentColumn !== null) comments.push({ start: lineStart + commentColumn, end: lineEnd })
    if (yamlBlockScalarIndicator.test(content)) blockScalarParentIndent = indent
    if (lineEnd === source.length) break
    lineStart = lineEnd + 1
  }
  return comments
}

const yamlCommentColumn = (line: string): number | null => {
  let quote: string | null = null
  for (let column = 0; column < line.length; column++) {
    const character = line[column]!
    if (quote !== null) {
      if (quote === '"' && character === '\\') column++
      else if (character === quote) quote = null
    } else if (character === '"' || character === "'") {
      const previous = line.slice(0, column).trimEnd()
      if (previous === '' || /[:\-\[{,]$/.test(previous)) quote = character
    } else if (character === '#' && (column === 0 || /\s/.test(line[column - 1]!))) {
      return column
    }
  }
  return null
}

const findLinePrefixComments = (source: string, markers: readonly string[]): { start: number; end: number }[] => {
  const comments: { start: number; end: number }[] = []
  let lineStart = 0
  while (lineStart < source.length) {
    const lineEnd = endOfLine(source, lineStart)
    const line = source.slice(lineStart, lineEnd)
    const trimmed = line.trimStart()
    if (markers.some((marker) => trimmed.startsWith(marker))) {
      comments.push({ start: lineStart + line.length - trimmed.length, end: lineEnd })
    }
    lineStart = lineEnd + 1
  }
  return comments
}

const findMarkupComments = (source: string): { start: number; end: number }[] => {
  const comments: { start: number; end: number }[] = []
  let index = source.indexOf('<!--')
  while (index !== -1) {
    const end = source.indexOf('-->', index + 4)
    const commentEnd = end === -1 ? source.length : end + 3
    comments.push({ start: index, end: commentEnd })
    index = source.indexOf('<!--', commentEnd)
  }
  return comments
}

const embeddedBlockPattern = /<(script|style)\b[^>]*>([\s\S]*?)<\/\1>/gi

const findHtmlComments = (source: string): { start: number; end: number }[] => {
  const embeddedComments: { start: number; end: number }[] = []
  let markupOnly = source
  for (const match of source.matchAll(embeddedBlockPattern)) {
    const body = match[2]!
    const bodyStart = match.index + match[0].indexOf(body, match[1]!.length + 1)
    const syntax = match[1]!.toLowerCase() === 'style' ? cFamilySyntaxByLanguage.css : cFamilySyntaxByLanguage.browserScript
    embeddedComments.push(...findCFamilyComments(body, syntax, bodyStart))
    markupOnly = markupOnly.slice(0, bodyStart) + ' '.repeat(body.length) + markupOnly.slice(bodyStart + body.length)
  }
  return [...findMarkupComments(markupOnly), ...embeddedComments].sort((left, right) => left.start - right.start)
}

type JavaScriptComment = { start: number; end: number; type: 'Line' | 'Block' }

const scriptKindByLanguage: Partial<Record<CommentLanguage, ts.ScriptKind>> = {
  typeScriptOutsideOxlint: ts.ScriptKind.TS,
  javaScriptOutsideOxlint: ts.ScriptKind.JS,
  jsxOutsideOxlint: ts.ScriptKind.TSX,
}

const findJavaScriptComments = (source: string, scriptKind: ts.ScriptKind): JavaScriptComment[] => {
  const sourceFile = ts.createSourceFile('file', source, ts.ScriptTarget.Latest, true, scriptKind)
  const comments = new Map<number, JavaScriptComment>()
  const collect = (ranges: ts.CommentRange[] | undefined) => {
    for (const range of ranges ?? []) {
      const type = range.kind === ts.SyntaxKind.SingleLineCommentTrivia ? 'Line' : 'Block'
      comments.set(range.pos, { start: range.pos, end: range.end, type })
    }
  }
  const visit = (node: ts.Node) => {
    collect(ts.getLeadingCommentRanges(source, node.getFullStart()))
    collect(ts.getTrailingCommentRanges(source, node.getEnd()))
    for (const child of node.getChildren(sourceFile)) visit(child)
  }
  visit(sourceFile)
  return [...comments.values()]
}

const javaScriptCommentValue = (text: string, type: 'Line' | 'Block') => (type === 'Line' ? text.slice(2) : text.slice(2, -2))

type CommentRange = { start: number; end: number; type?: JavaScriptComment['type'] }

const LINE_PREFIX_MARKERS: Partial<Record<CommentLanguage, readonly string[]>> = {
  hashLines: ['#', '!'],
  ignoreFile: ['#', ';'],
  innoSetup: [';', '//'],
}

const findCommentRanges = (language: CommentLanguage, source: string): CommentRange[] => {
  const markers = LINE_PREFIX_MARKERS[language]
  if (markers) return findLinePrefixComments(source, markers)
  const scriptKind = scriptKindByLanguage[language]
  if (scriptKind !== undefined) return findJavaScriptComments(source, scriptKind)
  if (language === 'shell') return findShellComments(source)
  if (language === 'yaml') return findYamlComments(source)
  if (language === 'xml') return findMarkupComments(source)
  if (language === 'html') return findHtmlComments(source)
  return findCFamilyComments(source, cFamilySyntaxOf(language))
}

const cFamilySyntaxOf = (language: CommentLanguage): CFamilySyntax => {
  const syntax: CFamilySyntax | undefined = (cFamilySyntaxByLanguage as Partial<Record<CommentLanguage, CFamilySyntax>>)[language]
  if (!syntax) throw new Error(`No comment syntax for ${language}`)
  return syntax
}

const rustSafetyJustification = /^\/\/\s*SAFETY:/

const isRustSafetyJustification = (comments: readonly FoundComment[], position: number, sourceLines: readonly string[]): boolean => {
  let blockStart = position
  while (blockStart > 0 && comments[blockStart - 1]!.line === comments[blockStart]!.line - 1 && comments[blockStart - 1]!.text.startsWith('//')) {
    blockStart--
  }
  let blockEnd = position
  while (blockEnd + 1 < comments.length && comments[blockEnd + 1]!.line === comments[blockEnd]!.line + 1 && comments[blockEnd + 1]!.text.startsWith('//')) {
    blockEnd++
  }
  if (!rustSafetyJustification.test(comments[blockStart]!.text)) return false
  const firstCodeLine = sourceLines[comments[blockEnd]!.line] ?? ''
  return /\bunsafe\b/.test(firstCodeLine)
}

export const findComments = (language: CommentLanguage, source: string): FoundComment[] => {
  const lineOf = createLineLocator(source)
  const ranges = findCommentRanges(language, source).sort((left, right) => left.start - right.start)
  return ranges
    .filter(({ start, end, type }) => type === undefined || !isAllowedJavaScriptComment({ type, value: javaScriptCommentValue(source.slice(start, end), type) }))
    .map(({ start, end }) => ({ line: lineOf(start), text: source.slice(start, end).trimEnd() }))
}

const rocPortNamingItsTypeScriptHelper = /^## `[A-Za-z_$][\w$]*`/
const rocDefinition = /^\s*[a-z_][a-z0-9_]* :/

const isRocPortDocumentationLine = (comment: FoundComment, sourceLines: readonly string[]): boolean =>
  rocPortNamingItsTypeScriptHelper.test(comment.text) &&
  sourceLines[comment.line - 1]?.trim() === comment.text &&
  rocDefinition.test(sourceLines[comment.line] ?? '')

export const findForbiddenComments = (language: CommentLanguage, source: string): FoundComment[] => {
  const comments = findComments(language, source)
  if (language === 'roc') {
    const rocLines = source.split('\n')
    return comments.filter((comment) => !isRocPortDocumentationLine(comment, rocLines))
  }
  if (language === 'python') return comments.filter((comment) => !(comment.line === 1 && comment.text.startsWith('#!')))
  if (language !== 'rust') return comments
  const sourceLines = source.split('\n')
  return comments.filter((_, position) => !isRustSafetyJustification(comments, position, sourceLines))
}

export const checkedPathsFrom = (trackedPaths: readonly string[]): string[] =>
  trackedPaths.filter((path) => commentLanguageOf(path) !== null && !isExemptFromCommentPolicy(path))

const trackedPaths = (): string[] => {
  const listing = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (listing.status !== 0) throw new Error(`git ls-files failed: ${listing.stderr}`)
  return listing.stdout.split('\0').filter((path) => path !== '')
}

const isMissingOrDirectory = (error: unknown) =>
  typeof error === 'object' && error !== null && 'code' in error && (error.code === 'EISDIR' || error.code === 'ENOENT')

const reportForbiddenComments = (): number => {
  let violationCount = 0
  for (const path of checkedPathsFrom(trackedPaths())) {
    let source: string
    try {
      source = readFileSync(path, 'utf8')
    } catch (error) {
      if (isMissingOrDirectory(error)) continue
      throw error
    }
    for (const comment of findForbiddenComments(commentLanguageOf(path)!, source)) {
      violationCount++
      console.error(`${path}:${comment.line}: ${comment.text.split('\n')[0]}`)
    }
  }
  return violationCount
}

export const runCommentCheck = (): void => {
  const violationCount = reportForbiddenComments()
  if (violationCount > 0) {
    console.error(
      `\n${violationCount} comment${violationCount === 1 ? '' : 's'} found. Comments go stale when code changes; say it with a clearer name, a named constant or function, or a test (AGENTS.md, Code Quality). A Rust \`// SAFETY:\` justification directly above \`unsafe\` is the only comment allowed outside JavaScript and TypeScript.`,
    )
    process.exit(1)
  }
}
