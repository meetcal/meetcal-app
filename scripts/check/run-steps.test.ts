import type { CheckStep } from './plan';
import { runSteps } from './run-steps';

const passes = (name: string): CheckStep => ({ name, command: ['true'] });
const fails = (name: string): CheckStep => ({ name, command: ['false'] });
const ran = async (steps: CheckStep[]) => (await runSteps(steps)).map(({ step, status }) => [step.name, status]);

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('runSteps', () => {
  it('goes on after a failed check, but not to a check that reads what it should have built', async () => {
    expect(await ran([fails('Build'), { ...passes('Browser tests'), reads: 'Build' }, passes('Lint')])).toEqual([['Build', 1], ['Lint', 0]]);
  });

  it('runs nothing after a failed install', async () => {
    expect(await ran([{ ...fails('Install'), installs: true }, passes('Lint')])).toEqual([['Install', 1]]);
    expect(await ran([{ ...passes('Install'), installs: true }, passes('Lint')])).toEqual([['Install', 0], ['Lint', 0]]);
  });
});
