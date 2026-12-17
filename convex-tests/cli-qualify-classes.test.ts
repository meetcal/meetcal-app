import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');

function quoted(list: string): string[] {
  return [...list.matchAll(/['"]([^'"]+)['"]/g)].flatMap((match) => match[1] ?? []);
}

function currentEra(): Record<string, Record<'Men' | 'Women', string[]>> {
  const source = readFileSync(join(ROOT, 'convex', 'lib', 'referenceData.ts'), 'utf8');
  const eras = source.slice(source.indexOf('const CLASS_ERAS'));
  const current = eras.slice(0, eras.indexOf('senior:', eras.indexOf('senior:') + 1));
  const groups: Record<string, Record<'Men' | 'Women', string[]>> = {};
  for (const match of current.matchAll(/(senior|'16-17'|'14-15'):\s*\{\s*Men:\s*\[([^\]]*)\],\s*Women:\s*\[([^\]]*)\]/g)) {
    groups[match[1]!.replaceAll("'", '')] = { Men: quoted(match[2]!), Women: quoted(match[3]!) };
  }
  return groups;
}

function cliClasses(name: string): string[] {
  const source = readFileSync(join(ROOT, 'cli', 'src', 'commands', 'qualify.rs'), 'utf8');
  const list = new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\];`).exec(source)?.[1];
  if (list === undefined) throw new Error(`${name} not found in qualify.rs`);
  return quoted(list);
}

describe("the CLI's qualify classes", () => {
  const era = currentEra();

  it.each([
    ['SENIOR_MEN', 'senior', 'Men'],
    ['SENIOR_WOMEN', 'senior', 'Women'],
    ['U17_MEN', '16-17', 'Men'],
    ['U17_WOMEN', '16-17', 'Women'],
    ['U15_MEN', '14-15', 'Men'],
    ['U15_WOMEN', '14-15', 'Women'],
  ] as const)('%s equals the current CLASS_ERAS %s %s list', (constant, group, gender) => {
    const expected = era[group]?.[gender];
    expect(expected?.length).toBeGreaterThan(0);
    expect(cliClasses(constant)).toEqual(expected);
  });
});
