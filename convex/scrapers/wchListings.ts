import * as Effect from 'effect/Effect';
import { ON_RESULTS_URL, QC_EVENTS_URL, SK_RESULTS_URL, type WchSource } from '../lib/wch';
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
  parseBcIndex,
  parseBcMeetPage,
  parseDriveFolder,
  parseMastersResults,
  parseMbPage,
  parseNsResults,
  parseOnResults,
  parseQcEvents,
  parseSkResults,
  uniqueByUrl,
  type ResultFile,
} from './parse/wchListings';
import { ON_CHALLENGES, ON_NATIONAL_PAGES, parseOnArchive, parseOnChallenges, parseWchArchive } from './parse/wchArchives';
import { WCH_RECORDS_PAGE } from './parse/wchRecords';
import type { RequestError } from './lib/http';
import { parsing, SourceUnreadable } from './lib/sourceError';

export type { ResultFile, WchSource };

export type ReadText = (url: string) => Effect.Effect<string, RequestError>;

export const MAX_BC_MEET_PAGES = 300;
export const MAX_DRIVE_FOLDERS = 60;
export const MAX_DRIVE_FILE_CHECKS = 80;
export const BC_PAGE_PAUSE_MS = 1_000;

function atMost<Item>(items: Item[], limit: number, what: string): Item[] {
  if (items.length > limit) throw new Error(`${what}: ${items.length} listed, more than the ${limit} read in one run`);
  return items;
}

const listBc = Effect.fnUntraced(function* (readText: ReadText) {
  const index = yield* readText(BC_RESULTS_URL);
  const pages = yield* parsing(() => atMost(parseBcIndex(index), MAX_BC_MEET_PAGES, 'bc meet pages'));
  const files: ResultFile[] = [];
  for (const page of pages) {
    yield* Effect.sleep(BC_PAGE_PAUSE_MS);
    const html = yield* readText(page);
    files.push(...(yield* parsing(() => parseBcMeetPage(html, page))));
  }
  return files;
});

const listDriveTree = Effect.fnUntraced(function* (source: WchSource, rootId: string, readText: ReadText) {
  const folders: { id: string; title: string }[] = [{ id: rootId, title: '' }];
  const files: ResultFile[] = [];
  for (const folder of folders) {
    yield* parsing(() => atMost(folders, MAX_DRIVE_FOLDERS, `${source} Drive folders`));
    const html = yield* readText(driveFolderUrl(folder.id));
    const listed = yield* parsing(() => parseDriveFolder(html));
    for (const entry of listed) if (entry.isFolder && !folders.some(({ id }) => id === entry.id)) folders.push({ id: entry.id, title: entry.title });
    files.push(...(yield* parsing(() => driveFolderFiles(source, listed, folder.title))));
  }
  return files;
});

const listSk = Effect.fnUntraced(function* (readText: ReadText) {
  const html = yield* readText(SK_RESULTS_URL);
  const { files, driveFiles } = yield* parsing(() => parseSkResults(html));
  const checked: ResultFile[] = [];
  for (const file of yield* parsing(() => atMost(driveFiles, MAX_DRIVE_FILE_CHECKS, 'sk Drive files'))) {
    const view = yield* readText(driveViewUrl(file.id)).pipe(Effect.catch(() => Effect.succeed('')));
    const format = yield* parsing(() => driveViewFormat(view));
    if (format) checked.push(checkedDriveFile(file, format));
  }
  return [...files, ...checked];
});

function listSource(source: WchSource, readText: ReadText): Effect.Effect<ResultFile[], RequestError | SourceUnreadable> {
  const listedOn = (url: string, parse: (text: string) => ResultFile[]) => readText(url).pipe(Effect.flatMap((text) => parsing(() => parse(text))));
  switch (source) {
    case 'bc':
      return listBc(readText);
    case 'ab':
      return listDriveTree('ab', AB_ROOT_FOLDER_ID, readText);
    case 'sk':
      return listSk(readText);
    case 'mb':
      return listedOn(MB_PAGE_API_URL, parseMbPage);
    case 'on':
      return listedOn(ON_RESULTS_URL, parseOnResults);
    case 'qc':
      return listedOn(QC_EVENTS_URL, parseQcEvents);
    case 'ns':
      return listedOn(NS_RESULTS_CSV_URL, parseNsResults);
    case 'masters':
      return listedOn(MASTERS_RESULTS_URL, parseMastersResults);
    case 'national':
      return listedOn(WCH_RECORDS_PAGE, parseWchArchive);
    case 'ontarioArchive':
      return Effect.forEach(ON_NATIONAL_PAGES, (page) => listedOn(page, (html) => parseOnArchive(html, page)), { concurrency: 'unbounded' }).pipe(Effect.map((pages) => pages.flat()));
    case 'clubChallenge':
      return listedOn(ON_CHALLENGES, parseOnChallenges);
  }
}

export const listFiles = Effect.fnUntraced(function* (source: WchSource, readText: ReadText) {
  const files = uniqueByUrl(yield* listSource(source, readText));
  if (files.length === 0) return yield* new SourceUnreadable({ message: `${source}: the results listing parsed to no files (layout changed?)` });
  return files;
});
