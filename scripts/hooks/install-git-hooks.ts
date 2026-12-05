import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hooksDirectory } from '../check/change-scope';
import { GIT_HOOK_STAGES, withMeetcalHook } from './git-hooks';

const EXECUTABLE_MODE = 0o755;

if (process.env.CI) {
  console.log('[git-hooks] CI: not installing Git hooks');
} else {
  const directory = hooksDirectory();
  mkdirSync(directory, { recursive: true });
  for (const stage of GIT_HOOK_STAGES) {
    const path = join(directory, stage);
    const existing = existsSync(path) ? readFileSync(path, 'utf8') : null;
    const updated = withMeetcalHook(existing, stage);
    if (updated !== existing) writeFileSync(path, updated);
    chmodSync(path, EXECUTABLE_MODE);
    console.log(`[git-hooks] ${stage}: ${updated === existing ? 'current' : 'installed'} in ${path}`);
  }
}
