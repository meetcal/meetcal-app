import { isRecord } from '../check/is-record';
import { checkSteps, planChecks, type CheckStep } from '../check/plan';

type RecordedCheck = { name: string; command: string; status: number; seconds: number };
export type GateRecord = { head: string; checks: RecordedCheck[]; finishedAt: string };

export const commandLine = ({ command, cwd }: CheckStep): string => `${cwd === undefined ? '' : `cd ${cwd} && `}${command.join(' ')}`;

export const requiredSteps = (changed: readonly string[]): CheckStep[] => {
  const scoped = planChecks(changed);
  const onlyDocumentation = !scoped.comments;
  return checkSteps(onlyDocumentation ? scoped : planChecks(changed, true));
};

const isRecordedCheck = (value: unknown): value is RecordedCheck =>
  isRecord(value) && typeof value.name === 'string' && typeof value.command === 'string' && Number.isInteger(value.status) && typeof value.seconds === 'number';

export const readGateRecord = (value: unknown): GateRecord | null => {
  if (!isRecord(value) || !Array.isArray(value.checks) || !value.checks.every(isRecordedCheck)) return null;
  const { head, finishedAt, checks } = value;
  return typeof head === 'string' && typeof finishedAt === 'string' ? { head, finishedAt, checks } : null;
};

const recordedAs = (record: GateRecord, step: CheckStep) => record.checks.find(({ name, command }) => name === step.name && command === commandLine(step));

const buildOf = ({ name, reads }: CheckStep) => reads ?? name;
const sharingABuild = (step: CheckStep, steps: readonly CheckStep[]) => steps.filter((other) => buildOf(other) === buildOf(step));

export const passedChecks = (record: GateRecord | null, head: string, required: readonly CheckStep[]): RecordedCheck[] =>
{
  if (record?.head !== head) return [];
  const passed = (step: CheckStep) => recordedAs(record, step)?.status === 0;
  if (!required.filter(({ installs }) => installs).every(passed)) return [];
  return required.filter((step) => !step.installs && sharingABuild(step, required).every(passed)).flatMap((step) => recordedAs(record, step) ?? []);
};

export const withoutCheck = (record: GateRecord, invalidated: string): GateRecord => {
  if (!record.checks.some(({ name }) => name === invalidated)) throw new Error(`${invalidated} is not recorded. Recorded: ${record.checks.map(({ name }) => name).join(', ')}`);
  return { ...record, checks: record.checks.filter(({ name }) => name !== invalidated) };
};

export const gateProblems = (record: GateRecord | null, head: string, required: readonly CheckStep[]): string[] => {
  if (record === null) return [`No gate run is recorded for ${head}`];
  if (record.head !== head) return [`The recorded gate run is for ${record.head}, not ${head}`];
  return required.flatMap((step) => {
    const recorded = recordedAs(record, step);
    if (recorded === undefined) return [`${step.name} has no result`];
    return recorded.status === 0 ? [] : [`${step.name} failed (${recorded.status})`];
  });
};
