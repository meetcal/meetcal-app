import { describeTwins, newTwins, staleTwins } from './find-twins';
import { KNOWN_TWINS_PATH, knownTwins, repositoryTwins } from './repository-twins';

const root = process.cwd();
const touched = new Set(process.argv.slice(2));
const groups = repositoryTwins(root);
const known = knownTwins(root);
const copies = newTwins(groups, known)
  .filter((group) => touched.size === 0 || group.some(({ path }) => touched.has(path)))
  .map(describeTwins);
const stale = touched.size === 0 ? staleTwins(groups, known).map((ids) => `${ids} are no longer all copies: update ${KNOWN_TWINS_PATH}`) : [];
for (const problem of [...copies, ...stale]) console.error(problem);
if (copies.length + stale.length > 0) process.exit(1);
console.log('No new function is a copy of another.');
