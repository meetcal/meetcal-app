import { setHolder, type RecordHolder } from './holder';

export const LIFT_NAMES = ['snatch', 'cj', 'total'] as const;
export type LiftName = (typeof LIFT_NAMES)[number];

export type RecordGroup = { ageCategory: string; gender: string };
export type RecordClassName = RecordGroup & { weightClass: string };

export type RecordClass<Lift extends number | null = number | null> = RecordClassName & Record<`${LiftName}Record`, Lift> & Partial<Record<`${LiftName}By`, RecordHolder>>;

export type ReadLift = { value: number | null; by?: RecordHolder | undefined };
export type ReadLifts = Record<LiftName, ReadLift>;

export const SPELLINGS_OF_LIFTS: Readonly<Record<LiftName, readonly string[]>> = {
  snatch: ['snatch', 'arraché'],
  cj: ['cj', 'cleanjerk', 'cleanandjerk', 'épauléjeté'],
  total: ['total'],
};

export function liftNamed(label: string): LiftName | null {
  const letters = label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return LIFT_NAMES.find((lift) => SPELLINGS_OF_LIFTS[lift].includes(letters)) ?? null;
}

export function liftOf(record: RecordClass, lift: LiftName): ReadLift {
  return { value: record[`${lift}Record`], by: record[`${lift}By`] };
}

export function setLift(record: RecordClass, lift: LiftName, value: number | null, holder: RecordHolder | undefined): void {
  record[`${lift}Record`] = value;
  setHolder(record, `${lift}By`, holder);
}

export const NO_LIFTS: ReadLifts = { snatch: { value: null }, cj: { value: null }, total: { value: null } };

export function recordClass<Name extends RecordClassName>(name: Name, lifts: ReadLifts = NO_LIFTS): Name & RecordClass {
  const record: Name & RecordClass = { ...name, snatchRecord: null, cjRecord: null, totalRecord: null };
  for (const lift of LIFT_NAMES) setLift(record, lift, lifts[lift].value, lifts[lift].by);
  return record;
}
