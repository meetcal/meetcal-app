import { ON_JUNIOR_2015, REGIONAL_BOOKS } from '../../lib/wchRegionalBooks';
import { ALBERTA_2005, BC_PROVINCIALS_2026, SK_JUNIOR_2020, verifiedEdition } from '../../lib/wchEditions';
import { ALBERTA_SHEETS, ALBERTA_WORKBOOK, WCH_BOOKS } from '../../lib/wchBookParts';
import type { PdfLine } from '../lib/pdf';
import type { ResultFile } from './wchListings';
import type { Cell, Sheet } from '../../lib/xlsx';
import { IWF_SENIOR_CLASSES_2025 } from '../../lib/weightClass';
import { owlcmsPdfResults, owlcmsXlsxResults, type OwlcmsResults } from './owlcms';
import { ontarioTemplateDate, yearOf } from './wchDates';
import { archivedOntario, publishedGroup } from './wchArchivedDivisions';
import { documentedDivision, hasSignedAttempts, verifiedAttemptPages } from './wchRegionalArchive';
import type { Header } from './wchColumns';

const BLUE_MOUNTAIN_2013 = '608a73d92941f7f927541103d1dbebf86cde73baf10433c8215d6e38d5d1156e';
const BC_MASTERS_2014 = '0775fe3cb9564a8ae147c54d552457be8dd00bdd2f1ba3ed3ec05bb51ea60f38';
const MASTERS_2014 = 'bdfd9eccc6e8330039c0f42c9a8d7bbbc003086039f6f34a7ec5689df7fd748f';
const JUNIOR_SUMMARY_2020 = '06cdb2fe1f3c991a6cb66506c3f8b536fbd2e71e8334cdbe2062ae71739ade01';

const NAME_ORDER = new Map<string, Header['names']>([
  ['cf38ed6ef60af47dfdccb32fb2c4162da967bc588a7c0a432708b3a55109ba63', 'firstLast'],
  ['2aa4539dececdd7f04a92456433fa454f860776556f4210886ca225aef1cce2e', 'firstLast'],
  ['bb02e99ea82847ee418abe439ab3c86ea65fc06a35fde05085de7ce41d9f9904', 'firstLast'],
  ['8158c7bc23d75c2837d25100f59fba574258f8b068a47dc9e392f8e9b13ba1dc', 'firstLast'],
  ['e999b5a86ba81e7caf63da5c1d04103d811b41f83b37c3e657f7028996832d27', 'lastFirst'],
]);

export type ParsedFile = { file: ResultFile; contentHash: string; parsed: OwlcmsResults };

function readGroups(pages: readonly (readonly PdfLine[])[], [page, line]: [number, number], signedAttempts: boolean): OwlcmsResults {
  const boundary = pages[page - 1];
  if (!boundary || (line && !/^(?:Dra\. )?Snatch Clean & Jerk(?: Total)?$/i.test(boundary[line]?.text ?? ''))) throw new Error('missing group boundary in Canadian results book');
  const groups = [
    { sex: 'F', pages: [...pages.slice(0, page - 1), boundary.slice(0, line)] },
    { sex: 'M', pages: [boundary.slice(line), ...pages.slice(page)] },
  ];
  const results = groups.flatMap((group) =>
    owlcmsPdfResults(group.pages, null, undefined, signedAttempts).results.map((row) => ({
      ...row,
      category: row.category.replace(/^(\d{2,3}\+?)kg$/, group.sex + '$1'),
    })),
  );
  return { title: null, date: null, results };
}

function canadianMasters2014(pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  const firstPage = pages[14];
  if (pages.length !== 18 || !firstPage?.[2]?.text.includes('Nat. Group Age Category') || !pages.slice(0, 3).every((page) => page[2]?.text.endsWith('- CANADA')))
    throw new Error('missing Canadian rankings or Masters attempt columns');
  const header = ['First Name', 'Last Name', 'Cat.', 'B.W.', 'Team', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total'];
  const rows = pages.slice(14).flatMap((page) =>
    page.flatMap((line) => {
      const cells = line.runs.map((run) => run.text.trim());
      const nation = cells[7];
      if (nation !== 'CAN' && nation !== 'CANo') return [];
      const [, , , , sex, first, last, , group, , weightClass, bodyWeight] = cells;
      if (!first || !last || !weightClass || !bodyWeight || !group || !/^[MW][3-9][05]$/.test(group) || sex !== (group.startsWith('M') ? 'm' : 'f') || cells.length < 23)
        throw new Error('incomplete Canadian Masters row');
      const category = group + ' ' + weightClass.replace(/^\+(\d+)$/, '$1+');
      return [[first, last, category, bodyWeight, nation, ...cells.slice(14, 23)]];
    }),
  );
  return owlcmsXlsxResults([{ name: 'Canada', rows: [header, ...rows] }]);
}

function alberta2005(pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  const lines = pages[0];
  if (!lines?.[3]?.text.includes('CAT WEIGHT 1 2 3 1 2 3 WEIGHT') || lines[11]?.text !== 'Men') throw new Error('missing Alberta provincial headers');
  const header = ['Y o B', 'Name', 'Club', 'Cat', 'BWT', 1, 2, 3, 1, 2, 3, 'Total'];
  const rows = lines.flatMap((line, index) => {
    const [born, name, club, category, body, ...cells] = line.runs.map((run) => run.text.trim());
    if (!born || !/^\d{2}$/.test(born) || !name || !club || !category || !body) return [];
    const values = cells.flatMap((cell) => cell.split(/\s+/));
    const age = values[7] === 'JR' ? 'JR ' : '';
    const sex = index < 11 ? 'F' : 'M';
    return [[born, name, club, age + sex + ' ' + category, body, ...values.slice(0, 7)]];
  });
  const parsed = owlcmsXlsxResults([{ name: 'Alberta', rows: [header, ...rows] }]);
  return { ...parsed, date: ALBERTA_2005.date, title: ALBERTA_2005.title };
}

function ontarioCompetitionDay(file: ResultFile, page: readonly PdfLine[] | undefined): string | null {
  if (file.source !== 'on' || file.date || !page) return null;
  const year = yearOf(file.title);
  if (!year || year < 2015 || year > 2020) return null;
  const heading = page.slice(0, 10).map((line) => line.text).join(' ');
  const date = /COMPETITION\s*:.*?SITE\s*:.*?CITY\s*:.*?DATE\s*:\s*(.*?)\s*ORGANIZER\s*:/i.exec(heading);
  return date?.[1] ? ontarioTemplateDate(date[1], year) : null;
}

function blueMountain2013(pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  const header = ['Name', 'Cat.', 'BDW', 1, 2, 3, 1, 2, 3, 'Total'];
  const sheets = pages.map((page) => {
    const heading = page.findIndex((line) => /^LOT NAME (?:Age|YOB) Province CLASS BDW SN SN SN C&J C&J C&J TOTAL /.test(line.text));
    if (heading < 0) throw new Error('missing Blue Mountain session columns');
    const rows = page.slice(heading + 1).map((line) => {
      const [lotName, , category, body, ...scores] = line.runs.map((run) => run.text.trim());
      const values = scores.flatMap((cell) => cell.split(/\s+/));
      if (!lotName || !category || !body || values.length !== 9) throw new Error('incomplete Blue Mountain results row');
      return [lotName.replace(/^\d+\s+/, ''), category, body, ...values.slice(0, 7)];
    });
    return { name: 'Scores', rows: [...page.slice(0, heading).map((line) => [line.text]), header, ...rows] };
  });
  return owlcmsXlsxResults(sheets);
}

function bcJuniorClass(text: string): string {
  const weight = /^JR (\d{2,3}\+?)$/.exec(text.trim())?.[1];
  if (!weight) return text;
  const men = IWF_SENIOR_CLASSES_2025.Men.some((value) => value === weight);
  const women = IWF_SENIOR_CLASSES_2025.Women.some((value) => value === weight);
  if (men === women) throw new Error('unrecognized BC provincial junior class');
  return 'JR ' + (men ? 'M ' : 'F ') + weight;
}

function singleBook(file: ResultFile, contentHash: string, pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  const ontario = archivedOntario(contentHash, pages);
  if (ontario) return ontario;
  if (contentHash === MASTERS_2014) return canadianMasters2014(pages);
  if (contentHash === BLUE_MOUNTAIN_2013) return blueMountain2013(pages);
  if (verifiedEdition(contentHash) === ALBERTA_2005) return alberta2005(pages);
  if (verifiedEdition(contentHash) === BC_PROVINCIALS_2026) {
    const corrected = pages.map((page) => page.map((line) => ({ ...line, runs: line.runs.map((run) => ({ ...run, text: bcJuniorClass(run.text) })) })));
    return owlcmsPdfResults(corrected, 2026);
  }
  if (contentHash === BC_MASTERS_2014) {
    const corrected = pages.map((page, index) =>
      index === 0
        ? page.map((line) => (line.text.startsWith('Session 1 ') ? { ...line, runs: line.runs.map((r) => ({ ...r, text: r.text.replace(/\bMale\b/, 'Female') })) } : line))
        : page,
    );
    return owlcmsPdfResults(corrected, 2014);
  }
  const parsed = owlcmsPdfResults(pages, yearOf(file.title), NAME_ORDER.get(contentHash), hasSignedAttempts(contentHash));
  const book = REGIONAL_BOOKS.find(({ hash }) => hash === contentHash);
  if (book) {
    if (parsed.results.length !== book.count) throw new Error(`expected ${book.count} rows in ${book.title}, found ${parsed.results.length}`);
    for (const row of parsed.results) row.category = documentedDivision(contentHash, row.category);
  } else {
    for (const row of parsed.results) row.category = publishedGroup(contentHash, row.category);
  }
  parsed.date ??= ontarioCompetitionDay(file, pages[0]);
  if (contentHash === JUNIOR_SUMMARY_2020) parsed.results = parsed.results.map((row) => ({ ...row, category: row.category.replace(/^([MFW] )/i, 'JR $1') }));
  return parsed;
}

export function readWchBook(file: ResultFile, contentHash: string, pages: readonly (readonly PdfLine[])[]): ParsedFile[] {
  if (file.expectedHash && file.expectedHash !== contentHash) throw new Error('archived Canadian result document has changed');
  pages = verifiedAttemptPages(contentHash, pages);
  const parts = WCH_BOOKS.get(contentHash);
  if (!parts) {
    if (/combined results/i.test(file.title)) throw new Error('unrecognized combined results book needs event boundaries');
    return [{ file, contentHash, parsed: singleBook(file, contentHash, pages) }];
  }
  return parts.map(({ title, date, ranges, menStart, suffix }) => {
    const subset = ranges.flatMap(([start, end]) => {
      if (end > pages.length) throw new Error('incomplete Canadian results book');
      return pages.slice(start - 1, end);
    });
    const parsed = menStart ? readGroups(subset, menStart, hasSignedAttempts(contentHash)) : owlcmsPdfResults(subset, yearOf(title));
    if (contentHash === ON_JUNIOR_2015 && parsed.results.length !== 58) throw new Error('incomplete Canadian Junior results');
    return {
      file: { ...file, title, date, url: file.url + suffix },
      contentHash: contentHash + suffix,
      parsed: { ...parsed, title, date },
    };
  });
}

function albertaHeaders(name: string, row: readonly Cell[]): readonly Cell[] {
  if (name === '2006 sr nats') return row.map((cell) => (typeof cell === 'string' ? (cell.split('\n')[0] ?? '') : cell));
  if (name === '2014 hokkaido' && row[1] === 'Sex/   Cat') return ['', 'Cat', ...row.slice(2)];
  if (name === '2014 opf')
    return row[0] === 'Class' ? ['', '', ...row.slice(1).map((cell) => (cell === 'Wt. Cat.' ? 'Cat' : cell === 'Bwt.' ? 'Bwt' : cell))] : ['', '', ...row.slice(2)];
  if (name === '2013 peak power' && row[0] === 'Memb.') return [...row.slice(0, 9), 1, 2, 3, 'Snatch', 1, 2, 3, 'C & J', 'Total'];
  if (row.includes('Last Name') && row.includes('C & J')) {
    const labels = [...row];
    labels[labels.indexOf('C & J') + 1] = 'Total';
    return labels;
  }
  return row;
}

export function readWchWorkbook(file: ResultFile, contentHash: string, sheets: readonly Sheet[]): ParsedFile[] {
  if (contentHash !== ALBERTA_WORKBOOK) {
    if (/other comps without dedicated files/i.test(file.title)) throw new Error('unrecognized Alberta workbook needs event boundaries');
    if (verifiedEdition(contentHash) === SK_JUNIOR_2020) {
      sheets = sheets.filter((sheet) => sheet.name === 'Female YJR' || sheet.name === 'Male YJRM');
      if (sheets.length !== 2) throw new Error('missing Saskatchewan Junior results tabs');
    }
    return [{ file, contentHash, parsed: owlcmsXlsxResults(sheets, yearOf(file.title)) }];
  }
  return sheets.map(({ name, rows }) => {
    const known = ALBERTA_SHEETS.get(name);
    if (!known) throw new Error('unrecognized Alberta competition sheet');
    const { title, date, suffix } = known;
    const parsed = owlcmsXlsxResults([{ name, rows: rows.map((row) => albertaHeaders(name, row)) }], yearOf(title));
    return {
      file: { ...file, title, date, url: file.url + suffix },
      contentHash: contentHash + suffix,
      parsed: { ...parsed, title, date },
    };
  });
}
