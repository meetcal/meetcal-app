import type { DiffLine, DiffLines } from './diff-lines';

const LINES_SHOWN = 4;
const MOST_PLACES_WORTH_NAMING = 4;
const MOST_REPLACED_LINES_SHOWN = 5;
const SHORTEST_TELLING_LINE = 24;

const isTest = (path: string) => /\.(?:test|spec)\.tsx?$|^src\/test-support\/|^convex-tests\/|\/tests\//.test(path);
const isProductCode = ({ path }: DiffLine) => /^(?:src|convex|web\/src|cli\/src|plugins)\//.test(path) && !isTest(path);

type Question = { ask: string; about: (line: DiffLine) => boolean };

const CHECK_EXCEPTIONS = /(?:exemptions|budgets|known-twins|floors|baseline)\.json$|\/budget\.ts$/;
const LOOSENS_A_CHECK =
  '  This changes what a check lets through. Unless the user approved that in this task, take it out and fix what the check found: a new mutation gets a chaos suite, a copy gets one source.';

const QUESTIONS: readonly Question[] = [
  {
    ask: "This shows an error's own text to people (\"TypeError: Network request failed\"). Say what happened with loadFailureCopy (src/lib/load-failure.ts), in the screen this was copied or moved from too.",
    about: ({ path, text }) => path.endsWith('.tsx') && /(?<!=)\{(?:error|\w+Error)(?:\??\.message)?\}/.test(text),
  },
  {
    ask: 'When this fails, does the code after it still know "could not read" from "nothing there"? A write that starts from the empty value erases what was stored, and a lookup that failed is not an item that was deleted.',
    about: ({ path, text }) => /\.tsx?$/.test(path) && /\bcatch\b/.test(text),
  },
  {
    ask: 'Is this limit taken before a filter? Rows thrown away afterwards use it up, and the wanted row is never read.',
    about: ({ path, text }) => path.startsWith('convex/') && /\.take\(|\.slice\(0,/.test(text),
  },
  {
    ask: 'How many items does this start at once for a national meet (1,500 entrants)? Convex allows 1,000 operations at a time.',
    about: ({ path, text }) => /^(?:convex|src)\//.test(path) && /Promise\.all\(/.test(text),
  },
  {
    ask: 'Two lifters share a name and a yearly meet keeps its name. What happens to the second one here?',
    about: ({ text }) => /new (?:Set|Map)\b.*\.(?:name|meet)\b|\.(?:set|has|get)\(\w+\.(?:name|meet)\)/.test(text),
  },
];

const located = ({ path, line, text }: DiffLine) => `    ${path}:${line}  ${text.trim().slice(0, 120)}`;

const shown = (lines: readonly DiffLine[]) => [
  ...lines.slice(0, LINES_SHOWN).map(located),
  ...(lines.length > LINES_SHOWN ? [`    and ${lines.length - LINES_SHOWN} more like it`] : []),
];

const questionsAboutAddedLines = (added: readonly DiffLine[]): string[] =>
  QUESTIONS.flatMap(({ ask, about }) => {
    const lines = added.filter((line) => isProductCode(line) && about(line));
    return lines.length === 0 ? [] : [[`  ${ask}`, ...shown(lines)].join('\n')];
  });

export type FindLine = (text: string) => DiffLine[];

const isTelling = (text: string) => text.length >= SHORTEST_TELLING_LINE && /\w\W+\w/.test(text) && !/^(?:import|export \*|\}|use )/.test(text);

const questionsAboutReplacedLines = ({ added, removed }: DiffLines, find: FindLine): string[] => {
  const moved = new Set(added.map(({ text }) => text.trim()));
  const replaced = new Set(removed.filter(isProductCode).map(({ text }) => text.trim()).filter((text) => isTelling(text) && !moved.has(text)));
  const siblings = [...replaced]
    .map((text) => ({ text, places: find(text).filter((place) => isProductCode(place) && place.text.trim() === text) }))
    .filter(({ places }) => places.length > 0 && places.length <= MOST_PLACES_WORTH_NAMING)
    .sort((a, b) => a.places.length - b.places.length || b.text.length - a.text.length);
  return siblings
    .slice(0, MOST_REPLACED_LINES_SHOWN)
    .map(({ text, places }) => [`  You replaced \`${text.slice(0, 100)}\`. The same line still stands here: does it need the same change?`, ...shown(places)].join('\n'));
};

const WHERE_ELSE =
  '  Where else is what you just changed or fixed? Search for what the code does, not only for the component or name you touched, since a copy often has another shape. AGENTS.md asks for every copy in this same change: fix them instead of offering to, and name in your report the search you ran and any place you left.';

const questionsAboutExceptions = (added: readonly DiffLine[]): string[] => {
  const lines = added.filter(({ path, text }) => CHECK_EXCEPTIONS.test(path) && /\w/.test(text));
  return lines.length === 0 ? [] : [[LOOSENS_A_CHECK, ...shown(lines)].join('\n')];
};

export const questionsFor = (lines: DiffLines, find: FindLine): string[] => [
  ...questionsAboutExceptions(lines.added),
  ...questionsAboutAddedLines(lines.added),
  ...questionsAboutReplacedLines(lines, find),
  ...([...lines.added, ...lines.removed].some(isProductCode) ? [WHERE_ELSE] : []),
];

export const askToRead = (questions: readonly string[]): string =>
  ['Read these lines before you report. No check can judge them; fix each one that has the problem:', ...questions].join('\n');
