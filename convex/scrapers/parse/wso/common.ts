import { recordHolder, recordLift, setHolder, type RecordHolder } from '../holder';

export type WsoRecord = {
  wso: string;
  ageCategory: string;
  gender: string;
  weightClass: string;
  snatchRecord: number | null;
  cjRecord: number | null;
  totalRecord: number | null;
  snatchBy?: RecordHolder;
  cjBy?: RecordHolder;
  totalBy?: RecordHolder;
};

export function sheetIdOf(url: string): string {
  return (url.split('/d/')[1] ?? '').split('/')[0] ?? '';
}

export const gvizCsvByGid = (sheetId: string, gid: string | number, headers?: number) =>
  `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv${headers === undefined ? '' : `&headers=${headers}`}&gid=${gid}`;

export const sheetExportCsvByGid = (sheetId: string, gid: string | number) => `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;

export const sheetHtmlViewUrl = (sheetId: string) => `https://docs.google.com/spreadsheets/d/${sheetId}/htmlview`;

export type SheetTab = { name: string; gid: string };

function unescapeJs(text: string): string {
  return text.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|(.))/g, (_, hex: string | undefined, unicode: string | undefined, char: string | undefined) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : unicode ? String.fromCharCode(parseInt(unicode, 16)) : (char ?? ''),
  );
}

export function sheetTabList(html: string): SheetTab[] {
  const tabs: SheetTab[] = [];
  for (const [, name = '', gid = ''] of html.matchAll(/\{name: "((?:[^"\\]|\\.)*)", pageUrl: "(?:[^"\\]|\\.)*", gid: "(\d+)"/g)) {
    tabs.push({ name: unescapeJs(name), gid });
  }
  return tabs;
}

export type TabRef = { gid: string } | { name: string };

const tabKey = (name: string) => name.replace(/\s+/g, ' ').trim().toLowerCase();

export function resolveTabs(list: readonly SheetTab[], refs: readonly TabRef[]): string[] {
  if (!list.length) throw new Error("the sheet's tab list is empty (its HTML view changed?)");
  const problems: string[] = [];
  const gids = refs.map((ref) => {
    if ('gid' in ref) {
      if (!list.some((tab) => tab.gid === ref.gid)) problems.push(`tab gid ${ref.gid} is not one of the sheet's visible tabs (hidden or deleted?)`);
      return ref.gid;
    }
    const matches = list.filter((tab) => tabKey(tab.name) === tabKey(ref.name));
    if (matches.length !== 1) problems.push(`${matches.length ? 'several tabs are' : 'no visible tab is'} named ${JSON.stringify(ref.name)}`);
    return matches[0]?.gid ?? '';
  });
  if (problems.length) throw new Error(`${problems.join('; ')} (visible: ${list.map((tab) => JSON.stringify(tab.name)).join(', ')})`);
  return gids;
}

export const gvizCsvFirstTab = (sheetId: string) => `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv`;

export function intOrNull(value: string): number | null {
  return recordLift(value);
}

export function blankRecord(wso: string, age: string, gender: string, weightClass = ''): WsoRecord {
  return { wso, ageCategory: age, gender, weightClass: weightClass, snatchRecord: null, cjRecord: null, totalRecord: null };
}

export type LiftName = 'snatch' | 'cj' | 'total';

export function setLift(record: WsoRecord, lift: LiftName, value: number | null, holder: RecordHolder | undefined): void {
  record[`${lift}Record`] = value;
  setHolder(record, `${lift}By`, holder);
}

export const plusLast = (weightClass: string) =>
  weightClass.includes('+') && !weightClass.endsWith('+') ? `${weightClass.replaceAll('+', '')}+` : weightClass;

export type Lift = { value: number | null; by?: RecordHolder };
export const NO_LIFT: Lift = { value: null };

export function columnDLift(row: readonly string[]): Lift {
  const value = intOrNull(row[3] ?? '');
  return { value, by: recordHolder(value, row[1], row[4], row[5], row[6]) };
}

export function liftsRecord(wso: string, age: string, gender: string, weightClass: string, lifts: { snatch: Lift; cj: Lift; total: Lift }): WsoRecord {
  const { snatch, cj, total } = lifts;
  return {
    wso,
    ageCategory: age,
    gender,
    weightClass: weightClass,
    snatchRecord: snatch.value,
    cjRecord: cj.value,
    totalRecord: total.value,
    ...(snatch.by && { snatchBy: snatch.by }),
    ...(cj.by && { cjBy: cj.by }),
    ...(total.by && { totalBy: total.by }),
  };
}

export function gidOf(url: string): string | null {
  return /[?&#]gid=(\d+)/.exec(url)?.[1] ?? null;
}
