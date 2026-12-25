import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HIDDEN_FEDERATIONS } from '../convex/lib/federations';

const ROOT = join(__dirname, '..');
const CLIENTS = ['src', 'plugins'];
const SOURCE = /\.(?:ts|tsx|js|swift)$/;
const TEST = /\.test\.[jt]sx?$/;

function namesAHiddenFederation(source: string): boolean {
  return HIDDEN_FEDERATIONS.some((federation) => new RegExp(`(['"\`])${federation}\\1`).test(source));
}

const clientFiles = CLIENTS.flatMap((folder) =>
  readdirSync(join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .map((file) => join(folder, file))
    .filter((file) => SOURCE.test(file) && !TEST.test(file)),
);

describe('the federations Convex hides by default', () => {
  it('are named by no file of the app or Siri, so hiding one stays the server’s rule', () => {
    expect(clientFiles.length).toBeGreaterThan(100);
    expect(clientFiles.filter((file) => namesAHiddenFederation(readFileSync(join(ROOT, file), 'utf8')))).toEqual([]);
  });

  it('are found in any quotes, and only as a whole string', () => {
    expect(["fetchRecords(gender, 'BWL')", 'let hidden = ["WCH"]'].map(namesAHiddenFederation)).toEqual([true, true]);
    expect(["'BWLPQ'", 'BWL'].map(namesAHiddenFederation)).toEqual([false, false]);
  });
});
