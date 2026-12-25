import { describeTwins, findTwins, isTwinSource, newTwins, staleTwins } from './find-twins';

const squash = { path: 'convex/a.ts', text: "export const squash = (value: string) => value.replace(/\\s+/g, ' ').trim();" };

const namesOf = (...sources: { path: string; text: string }[]) => findTwins(sources).map((group) => group.map(({ name }) => name));

describe('findTwins', () => {
  it('finds the same function under another name, with other parameter names, quotes and body style', () => {
    const clean = { path: 'convex/b.ts', text: 'function clean(text: string): string { return text.replace(/\\s+/g, " ").trim(); }' };
    expect(namesOf(squash, clean)).toEqual([['squash', 'clean']]);
  });

  it('keeps functions apart when a property or a constant differs', () => {
    const upper = { path: 'convex/b.ts', text: "const squash = (value: string) => value.replace(/\\s+/g, '-').trim();" };
    const start = { path: 'convex/c.ts', text: "const squash = (value: string) => value.replace(/\\s+/g, ' ').trimStart();" };
    expect(namesOf(squash, upper, start)).toEqual([]);
  });

  it.each([
    ['read different properties of their argument', "const a = ({ start }: Row) => start.replace(/x/g, ' ').trim();", "const b = ({ end }: Row) => end.replace(/x/g, ' ').trim();"],
    ['have different defaults', "const a = (list: string[], sep = ',') => list.filter(Boolean).join(sep).trim();", "const b = (list: string[], sep = ';') => list.filter(Boolean).join(sep).trim();"],
    ['use a file constant with another value', 'const LIMIT = 5;\nconst a = (list: string[]) => list.filter(Boolean).slice(0, LIMIT);', 'const LIMIT = 500;\nconst b = (list: string[]) => list.filter(Boolean).slice(0, LIMIT);'],
    ['return different shapes', "const a = (name: string) => ({ name: name.trim().replace('a', 'b') });", "const b = (club: string) => ({ club: club.trim().replace('a', 'b') });"],
    ['use a file list with other entries', "const KINDS = ['a', 'b'];\nconst a = (list: string[]) => list.filter((kind) => KINDS.includes(kind)).length;", "const KINDS = ['c'];\nconst b = (list: string[]) => list.filter((kind) => KINDS.includes(kind)).length;"],
    ['use a file constant that is cast', "const KIND = 'a' as const;\nconst a = (list: string[]) => list.filter((kind) => kind === KIND).length;", "const KIND = 'b' as const;\nconst b = (list: string[]) => list.filter((kind) => kind === KIND).length;"],
    ['use the same name imported from different modules', "import { LIMIT } from './x';\nconst a = (list: string[]) => list.filter(Boolean).slice(0, LIMIT);", "import { LIMIT } from './y';\nconst b = (list: string[]) => list.filter(Boolean).slice(0, LIMIT);"],
    ['set different JSX attributes', "const a = (text: string) => <Row title={text} size={4} color='red' />;", "const b = (text: string) => <Row label={text} size={4} color='red' />;"],
    ['return different shapes in shorthand', "const a = (name: string) => { log(name.trim()); return { name }; };", "const b = (club: string) => { log(club.trim()); return { club }; };"],
  ])('keeps functions apart when they %s', (_, first, second) => {
    expect(namesOf({ path: 'src/a.tsx', text: first }, { path: 'src/b.tsx', text: second })).toEqual([]);
  });

  it('still finds copies that share a default and a file constant of the same value', () => {
    const text = "const LIMIT = 5;\nconst first = ({ list }: Row, sep = ',') => list.slice(0, LIMIT).join(sep).trim();";
    expect(namesOf({ path: 'convex/a.ts', text }, { path: 'convex/b.ts', text: text.replace('first', 'top') })).toEqual([['first', 'top']]);
  });

  it('still finds copies whose shared list differs only in quotes and layout', () => {
    const list = "const KINDS = ['a', 'b'];\nconst first = (list: string[]) => list.filter((kind) => KINDS.includes(kind)).length;";
    const reformatted = list.replace("['a', 'b']", '[\n  "a",\n  "b",\n]').replace('first', 'top');
    expect(namesOf({ path: 'src/a.ts', text: list }, { path: 'src/b.ts', text: reformatted })).toEqual([['first', 'top']]);
  });

  it('still finds copies whose bodies differ only in a trailing comma or a semicolon', () => {
    const text = "const tidy = (s: string) => { return s.trim(); };\nconst first = (list: string[]) => ['a', 'b'].concat(list).map(tidy).join(',');";
    const reformatted = text.replace("['a', 'b']", "['a', 'b',]").replace('.trim();', '.trim()').replace('first', 'top');
    expect(namesOf({ path: 'src/a.ts', text }, { path: 'src/b.ts', text: reformatted })).toEqual([['first', 'top']]);
  });

  it('still finds copies that import the same value by another path or name', () => {
    const body = (limit: string) => `(list: string[]) => list.filter(Boolean).slice(0, ${limit});`;
    const first = { path: 'src/lib/a.ts', text: `import { LIMIT } from './x';\nconst first = ${body('LIMIT')}` };
    const top = { path: 'src/hooks/b.ts', text: `import { LIMIT as MOST } from '@/lib/x';\nconst top = ${body('MOST')}` };
    expect(namesOf(first, top)).toEqual([['first', 'top']]);
  });

  it.each([
    ['an index file', "import { cut } from './x';", "import { cut } from '@/lib/x/index';"],
    ['an extension', "import { cut } from './x';", "import { cut } from '@/lib/x.ts';"],
    ['a node: prefix', "import { cut } from 'path';", "import { cut } from 'node:path';"],
    ['an assets alias', "import { cut } from '@/assets/x';", "import { cut } from '../../assets/x';"],
    ['a default import', "import React from 'react';", "import * as React from 'react';"],
    ['a module that re-exports it by name', "import { cut } from './named';", "import { cut } from './x';"],
    ['a module that re-exports everything', "import { cut } from './all';", "import { cut } from './x';"],
    ['the file that declares it', "import { Cut as cut } from './b';", 'class Cut {}\nconst cut = Cut;'],
  ])('finds a copy that reaches the same import through %s', (spelling, first, second) => {
    const used = spelling === 'a default import' ? 'React' : 'cut';
    const copied = spelling === 'the file that declares it' ? 'Cut' : used;
    const body = (name: string) => `(list: string[]) => list.filter(Boolean).map((row) => new ${name}(row, 4));`;
    const modules = [
      { path: 'src/lib/x.ts', text: 'export const cut = 1;' },
      { path: 'src/lib/named.ts', text: "export { cut } from './x';" },
      { path: 'src/lib/all.ts', text: "export * from './x';" },
    ];
    const a = { path: 'src/lib/a.ts', text: `${first}\nconst a = ${body(used)}` };
    const b = { path: 'src/lib/b.ts', text: `${second}\nconst b = ${body(copied)}` };
    expect(namesOf(...modules, a, b)).toEqual([['a', 'b']]);
  });

  it('does not ask the app and Convex to share a function they cannot import from each other', () => {
    expect(namesOf(squash, { ...squash, path: 'src/lib/a.ts' })).toEqual([]);
  });

  it('ignores bodies too small to be worth sharing', () => {
    const text = 'const twice = (value: number) => value * 2;';
    expect(namesOf({ path: 'src/a.ts', text }, { path: 'src/b.ts', text })).toEqual([]);
  });
});

describe('newTwins', () => {
  const groups = findTwins([squash, { ...squash, path: 'convex/b.ts' }]);

  it('passes a group that is known and reports it once another file joins it', () => {
    const known = [['convex/a.ts#squash', 'convex/b.ts#squash']];
    expect(newTwins(groups, known)).toEqual([]);
    expect(newTwins(findTwins([squash, { ...squash, path: 'convex/b.ts' }, { ...squash, path: 'convex/c.ts' }]), known)).toHaveLength(1);
  });

  it('names every copy with its file and line', () => {
    expect(groups.map(describeTwins)[0]).toContain('squash (convex/a.ts:1), squash (convex/b.ts:1)');
  });
});

describe('isTwinSource', () => {
  it('reads product code and tooling, not tests, declarations or generated files', () => {
    expect(['src/lib/a.ts', 'scripts/a.ts'].every(isTwinSource)).toBe(true);
    expect(['src/lib/a.test.ts', 'convex/_generated/api.ts', 'src/a.d.ts', 'web/a.ts'].some(isTwinSource)).toBe(false);
  });
});

describe('staleTwins', () => {
  it('names a known group whose copies are no longer all there', () => {
    const groups = findTwins([squash, { ...squash, path: 'convex/b.ts' }]);
    expect(staleTwins(groups, [['convex/b.ts#squash', 'convex/a.ts#squash']])).toEqual([]);
    expect(staleTwins(groups, [['convex/a.ts#squash', 'convex/gone.ts#squash']])).toEqual(['convex/a.ts#squash, convex/gone.ts#squash']);
  });
});
