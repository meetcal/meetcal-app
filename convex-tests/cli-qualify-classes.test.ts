import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLASS_ERAS } from '../convex/lib/referenceData';

const ROOT = join(__dirname, '..');

function quoted(list: string): string[] {
  return [...list.matchAll(/['"]([^'"]+)['"]/g)].flatMap((match) => match[1] ?? []);
}

function cliClasses(name: string): string[] {
  const source = readFileSync(join(ROOT, 'cli', 'src', 'commands', 'qualify.rs'), 'utf8');
  const list = new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\];`).exec(source)?.[1];
  if (list === undefined) throw new Error(`${name} not found in qualify.rs`);
  return quoted(list);
}

describe("the CLI's qualify classes", () => {
  const era = CLASS_ERAS[0];

  it.each([
    ['SENIOR_MEN', 'senior', 'Men'],
    ['SENIOR_WOMEN', 'senior', 'Women'],
    ['U17_MEN', '16-17', 'Men'],
    ['U17_WOMEN', '16-17', 'Women'],
    ['U15_MEN', '14-15', 'Men'],
    ['U15_WOMEN', '14-15', 'Women'],
  ] as const)('%s equals the current CLASS_ERAS %s %s list', (constant, group, gender) => {
    const expected = era?.[group][gender];
    expect(expected?.length).toBeGreaterThan(0);
    expect(cliClasses(constant)).toEqual(expected);
  });
});
