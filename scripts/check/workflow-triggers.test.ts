import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKFLOWS = join(__dirname, '..', '..', '.github', 'workflows');
const NIGHTLY = 'ci.yml';
const SUITES_THE_NIGHTLY_CALLS = ['app-bundle.yml', 'cli-size.yml', 'cli.yml', 'duplicate-code.yml', 'web.yml', 'wire.yml'];

const sourceOf = (workflow: string) => readFileSync(join(WORKFLOWS, workflow), 'utf8');

const triggerBlock = (workflow: string): string => {
  const block = /^on:\n((?: {2}.*\n|\n)+)/m.exec(sourceOf(workflow))?.[1];
  if (block === undefined) throw new Error(`${workflow} does not list its triggers under "on:"`);
  return block;
};

const triggersOf = (workflow: string) => [...triggerBlock(workflow).matchAll(/^ {2}(\w+):/gm)].map(([, event]) => event ?? '').sort();

const workflows = readdirSync(WORKFLOWS);

describe('workflow triggers', () => {
  it('start nothing on a pull request or a push, except a CLI release on its tag', () => {
    const startedByCode = workflows.filter((workflow) => triggersOf(workflow).some((event) => !['schedule', 'workflow_call', 'workflow_dispatch'].includes(event)));
    expect(startedByCode).toEqual(['cli-release.yml']);
    expect(triggerBlock('cli-release.yml').trimEnd()).toBe('  push:\n    tags:\n      - "cli-v*"');
  });

  it('run full CI once a night, which GitHub schedules on the default branch only', () => {
    expect(triggersOf(NIGHTLY)).toEqual(['schedule', 'workflow_dispatch']);
    expect(triggerBlock(NIGHTLY)).toMatch(/- cron: "\d+ \d+ \* \* \*"/);
  });

  it('leave no suite out of the night: each callable workflow is called, and its result is reported', () => {
    const callable = workflows.filter((workflow) => triggersOf(workflow).includes('workflow_call'));
    expect(callable).toEqual(SUITES_THE_NIGHTLY_CALLS);
    const nightly = sourceOf(NIGHTLY);
    const called = [...nightly.matchAll(/uses: \.\/\.github\/workflows\/(\S+)/g)].map(([, workflow]) => workflow);
    expect(called.sort()).toEqual(callable);
    const jobs = [...(nightly.split(/^jobs:\n/m)[1] ?? '').matchAll(/^ {2}([\w-]+):$/gm)].map(([, job]) => job);
    const reported = /needs: \[(.+)\]/.exec(nightly)?.[1]?.split(', ') ?? [];
    expect([...reported, 'report'].sort()).toEqual(jobs.sort());
  });
});
