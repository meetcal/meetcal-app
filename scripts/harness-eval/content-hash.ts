import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const hashOfFiles = (directory: string, names: readonly string[]): string => {
  const content = createHash('sha256');
  for (const name of names) if (lstatSync(join(directory, name)).isFile()) content.update(`${name}\0`).update(readFileSync(join(directory, name)));
  return content.digest('hex').slice(0, 12);
};

export const hashOfFolder = (directory: string): string => hashOfFiles(directory, readdirSync(directory, { recursive: true, encoding: 'utf8' }).sort());
