export type DiffLine = { path: string; line: number; text: string };
export type DiffLines = { added: DiffLine[]; removed: DiffLine[] };

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

const pathIn = (header: string) => header.slice(4).replace(/^[ab]\//, '');

export const diffLines = (patch: string): DiffLines => {
  const lines: DiffLines = { added: [], removed: [] };
  let oldPath = '';
  let newPath = '';
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const text of patch.split('\n')) {
    const hunk = HUNK.exec(text);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      inHunk = true;
    } else if (text.startsWith('diff --git ')) inHunk = false;
    else if (!inHunk && text.startsWith('--- ')) oldPath = pathIn(text);
    else if (!inHunk && text.startsWith('+++ ')) newPath = pathIn(text);
    else if (inHunk && text.startsWith('-')) lines.removed.push({ path: oldPath, line: oldLine++, text: text.slice(1) });
    else if (inHunk && text.startsWith('+')) lines.added.push({ path: newPath, line: newLine++, text: text.slice(1) });
  }
  return lines;
};
