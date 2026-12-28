import { unrunEffects } from './find-unrun-effects';

const problems = unrunEffects(process.cwd(), process.argv.slice(2));
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
console.log('Every Effect is run, returned or yielded.');
