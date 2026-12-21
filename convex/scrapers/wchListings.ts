import {
  AB_ROOT_FOLDER_ID,
  BC_RESULTS_URL,
  checkedDriveFile,
  driveFolderFiles,
  driveFolderUrl,
  driveViewFormat,
  driveViewUrl,
  MASTERS_RESULTS_URL,
  MB_PAGE_API_URL,
  NS_RESULTS_CSV_URL,
  ON_RESULTS_URL,
  parseBcIndex,
  parseBcMeetPage,
  parseDriveFolder,
  parseMastersResults,
  parseMbPage,
  parseNsResults,
  parseOnResults,
  parseQcEvents,
  parseSkResults,
  QC_EVENTS_URL,
  SK_RESULTS_URL,
  uniqueByUrl,
  type ResultFile,
  type WchSource,
} from './parse/wchListings';
import { ON_CHALLENGES, ON_NATIONAL_PAGES, parseOnArchive, parseOnChallenges, parseWchArchive } from './parse/wchArchives';
import { regionalArchive } from './parse/wchRegionalArchive';
import { WCH_RECORDS_PAGE } from './parse/wchRecords';

export type { ResultFile, WchSource };

export type FetchText = (url: string) => Promise<string>;

export { WCH_SOURCES } from '../lib/wch';

export const MAX_BC_MEET_PAGES = 300;
export const MAX_DRIVE_FOLDERS = 60;
export const MAX_DRIVE_FILE_CHECKS = 80;
export const BC_PAGE_PAUSE_MS = 1_000;

function atMost<Item>(items: Item[], limit: number, what: string): Item[] {
  if (items.length > limit) throw new Error(`${what}: ${items.length} listed, more than the ${limit} read in one run`);
  return items;
}

export type ListOptions = { pause?: (ms: number) => Promise<void> };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function listBc(fetchText: FetchText, pause: (ms: number) => Promise<void>): Promise<ResultFile[]> {
  const pages = atMost(parseBcIndex(await fetchText(BC_RESULTS_URL)), MAX_BC_MEET_PAGES, 'bc meet pages');
  const files: ResultFile[] = [];
  for (const page of pages) {
    await pause(BC_PAGE_PAUSE_MS);
    files.push(...parseBcMeetPage(await fetchText(page), page));
  }
  return files;
}

async function listDriveTree(source: WchSource, rootId: string, fetchText: FetchText): Promise<ResultFile[]> {
  const folders: { id: string; title: string }[] = [{ id: rootId, title: '' }];
  const files: ResultFile[] = [];
  for (let at = 0; at < folders.length; at++) {
    atMost(folders, MAX_DRIVE_FOLDERS, `${source} Drive folders`);
    const folder = folders[at] ?? { id: rootId, title: '' };
    const listed = parseDriveFolder(await fetchText(driveFolderUrl(folder.id)));
    for (const entry of listed) if (entry.isFolder && !folders.some(({ id }) => id === entry.id)) folders.push({ id: entry.id, title: entry.title });
    files.push(...driveFolderFiles(source, listed, folder.title));
  }
  return files;
}

async function listSk(fetchText: FetchText): Promise<ResultFile[]> {
  const { files, driveFiles } = parseSkResults(await fetchText(SK_RESULTS_URL));
  const checked: ResultFile[] = [];
  for (const file of atMost(driveFiles, MAX_DRIVE_FILE_CHECKS, 'sk Drive files')) {
    const format = driveViewFormat(await fetchText(driveViewUrl(file.id)).catch(() => ''));
    if (format) checked.push(checkedDriveFile(file, format));
  }
  return [...files, ...checked];
}

async function listSource(source: WchSource, fetchText: FetchText, pause: (ms: number) => Promise<void>): Promise<ResultFile[]> {
  switch (source) {
    case 'bc':
      return await listBc(fetchText, pause);
    case 'ab':
      return await listDriveTree('ab', AB_ROOT_FOLDER_ID, fetchText);
    case 'sk':
      return await listSk(fetchText);
    case 'mb':
      return parseMbPage(await fetchText(MB_PAGE_API_URL));
    case 'on':
      return parseOnResults(await fetchText(ON_RESULTS_URL));
    case 'qc':
      return parseQcEvents(await fetchText(QC_EVENTS_URL));
    case 'ns':
      return parseNsResults(await fetchText(NS_RESULTS_CSV_URL));
    case 'masters':
      return parseMastersResults(await fetchText(MASTERS_RESULTS_URL));
    case 'regionalArchive':
      return regionalArchive();
    case 'national':
      return parseWchArchive(await fetchText(WCH_RECORDS_PAGE));
    case 'ontarioArchive':
      return (await Promise.all(ON_NATIONAL_PAGES.map(async (page) => parseOnArchive(await fetchText(page), page)))).flat();
    case 'clubChallenge':
      return parseOnChallenges(await fetchText(ON_CHALLENGES));
  }
}

export async function listFiles(source: WchSource, fetchText: FetchText, { pause = sleep }: ListOptions = {}): Promise<ResultFile[]> {
  const files = uniqueByUrl(await listSource(source, fetchText, pause));
  if (files.length === 0) throw new Error(`${source}: the results listing parsed to no files (layout changed?)`);
  return files;
}
