import { spawnSync } from 'node:child_process';

export const parseProcessTable = (output: string): Map<number, number[]> => {
  const children = new Map<number, number[]>();
  for (const line of output.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (pid === undefined || ppid === undefined) continue;
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || pid <= 0) continue;
    children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }
  return children;
};

export const treeOf = (root: number, children: Map<number, number[]>): number[] => {
  const tree = [root];
  const seen = new Set(tree);
  for (const parent of tree) {
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      tree.push(child);
    }
  }
  return tree;
};

export const processTree = (root: number): number[] => {
  const result = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  if (result.status !== 0) return [root];
  return treeOf(root, parseProcessTable(result.stdout ?? ''));
};

export const signalProcesses = (pids: readonly number[], signal: NodeJS.Signals): void => {
  for (const pid of pids) {
    try {
      process.kill(pid, signal);
    } catch {
    }
  }
};
