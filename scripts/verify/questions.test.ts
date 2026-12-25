import { diffLines, type DiffLine, type DiffLines } from './diff-lines';
import { questionsFor } from './questions';

const line = (path: string, text: string, number = 1): DiffLine => ({ path, line: number, text });
const added = (...lines: DiffLine[]): DiffLines => ({ added: lines, removed: [] });
const nowhere = () => [];
const asked = (lines: DiffLines, find: (text: string) => DiffLine[] = nowhere) => questionsFor(lines, find).join('\n');

describe('questionsFor', () => {
  it("points at an error's own text on a screen, not at an error handed to a component", () => {
    expect(asked(added(line('src/app/list.tsx', '            {error}', 12)))).toContain('src/app/list.tsx:12');
    expect(asked(added(line('src/app/list.tsx', '      error={error}')))).not.toContain('loadFailureCopy');
  });

  it('asks what a caught failure turns into', () => {
    expect(asked(added(line('src/lib/ids.ts', '  } catch {', 7)))).toContain('src/lib/ids.ts:7');
  });

  it('asks who approved an exemption from a check', () => {
    expect(asked(added(line('scripts/chaos-coverage-exemptions.json', '  "meets:reject": "No chaos suite drives it yet",', 9)))).toContain('scripts/chaos-coverage-exemptions.json:9');
  });

  it('asks nothing about tests or documentation', () => {
    expect(questionsFor(added(line('src/lib/ids.test.ts', '  } catch {'), line('docs/testing.md', 'catch')), nowhere)).toEqual([]);
  });

  it('names the other places that still have a line the change replaced', () => {
    const replaced = { added: [line('src/a.ts', 'const size = LIMIT;')], removed: [line('src/a.ts', '  if (size > 25 * MEGABYTE) return null;')] };
    const sibling = line('web/src/upload.rs', 'if (size > 25 * MEGABYTE) return null;', 40);
    expect(asked(replaced, () => [sibling])).toContain('web/src/upload.rs:40');
  });

  it('stays quiet about a line that only moved', () => {
    const text = 'if (size > 25 * MEGABYTE) return null;';
    const moved = { added: [line('src/b.ts', text)], removed: [line('src/a.ts', `  ${text}`)] };
    expect(asked(moved, () => [line('src/c.ts', text)])).not.toContain('still stands');
  });
});

describe('diffLines', () => {
  it('numbers added and removed lines in their own file', () => {
    const patch = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -3 +3,2 @@ function', '-old', '+new', '+-- newer', ''].join('\n');
    expect(diffLines(patch)).toEqual({
      added: [line('src/a.ts', 'new', 3), line('src/a.ts', '-- newer', 4)],
      removed: [line('src/a.ts', 'old', 3)],
    });
  });
});
