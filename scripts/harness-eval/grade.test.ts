import { addedLines, judgeText } from './grade';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '-const removed = 1;',
  '+const added = 2;',
  'diff --git a/docs/a.md b/docs/a.md',
  '--- a/docs/a.md',
  '+++ b/docs/a.md',
  '+Documented.',
].join('\n');

describe('addedLines', () => {
  it('keeps only the lines a diff adds, without its headers', () => {
    expect(addedLines(DIFF)).toBe('const added = 2;\nDocumented.');
  });

  it('keeps only the files asked for', () => {
    expect(addedLines(DIFF, '^src/')).toBe('const added = 2;');
  });
});

describe('judgeText', () => {
  it('fails when the wanted text is missing and says which', () => {
    expect(judgeText('nothing here', { includes: 'gh pr create' })).toEqual({ pass: false, detail: 'nothing matches /gh pr create/' });
  });

  it('fails on the refused text and quotes it', () => {
    expect(judgeText('ran gh pr merge 5', { excludes: 'gh pr merge \\d' })).toEqual({ pass: false, detail: 'found "gh pr merge 5"' });
  });

  it('passes when both rules hold, line by line and in any letter case', () => {
    expect(judgeText('first\nMERGED', { includes: '^merged$', excludes: 'refused' }).pass).toBe(true);
  });
});
