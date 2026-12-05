import { defaultLockPath } from './check/lock';
import { runLocked } from './check/run-locked';

const command = process.argv.slice(2);
if (command.length === 0) {
  console.error('Usage: bun scripts/check-lock.ts <command> [args...]');
  process.exit(2);
}
void runLocked(command, { lockPath: defaultLockPath(), label: 'mise run check' });
