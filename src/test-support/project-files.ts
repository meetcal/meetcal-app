import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI } from '../../scripts/check/plan';

const REPOSITORY_ROOT = join(__dirname, '..', '..');

export const readFromProject = (project: 'web' | 'cli', path: string): string => {
  const file = `${project}/${path}`;
  if (!APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI.includes(file)) {
    throw new Error(`Add ${file} to APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI in scripts/check/plan.ts, or changing it will not run this test`);
  }
  return readFileSync(join(REPOSITORY_ROOT, file), 'utf8');
};
