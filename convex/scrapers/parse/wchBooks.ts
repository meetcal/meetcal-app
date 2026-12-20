import type { PdfLine } from '../lib/pdf';
import type { ResultFile } from './wchListings';
import type { Cell, Sheet } from '../../lib/xlsx';
import { owlcmsPdfResults, owlcmsXlsxResults, type OwlcmsResults } from './owlcms';
import { ontarioTemplateDate, yearOf } from './wchDates';
import { SK_JUNIOR_2020, verifiedEdition } from './wchEditions';
import type { Header } from './wchColumns';

type Part = { title: string; date: string | null; ranges: [number, number][]; menStart?: [number, number] };

const part = (first: number, last: number, title: string, date: string | null, ...otherPages: [number, number][]): Part => ({
  title,
  date,
  ranges: [[first, last], ...otherPages],
});

const WESTERNS = part(1, 3, '2019 Western Canadian Championships', '2019-03-30');
const JUNIORS: Part = { ...part(1, 2, '2018 Canadian Junior Championships', '2018-01-20', [6, 7]), menStart: [3, 0] };
const SENIORS: Part = { ...part(1, 7, '2015 Canadian Senior Championships', '2015-05-17'), menStart: [3, 17] };

const ALBERTA_2005 = 'b6b211649aa60fc481f580551ae414936f685c5edf8728c0d5023bce3be1de68';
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

const BOOKS = new Map<string, Part[]>([
  [
    'af99e00754bc6616e651093c703f041de3148b5be55b5c2f9c8849fd497711af',
    [
      WESTERNS,
      part(4, 6, '2019 Atlantic Cup', WESTERNS.date),
      part(7, 9, '2019 Ontario Championships', WESTERNS.date),
      part(10, 12, '2019 Classique Haltérophile Québécoise', WESTERNS.date),
    ],
  ],
  [
    'ad57759a9584f72b7e2adba737008d1014539c7411c21d0c0ac436d3014e70ae',
    [
      part(1, 4, '2019 Canadian Junior Championships', '2019-01-19'),
      part(6, 7, '2019 Hokkaido Cup', '2019-01-26'),
      part(8, 8, '2019 Gordon Kay Masters', '2019-02-09'),
      part(9, 10, '2019 Peak Power Cup', '2019-03-23'),
      part(11, 12, WESTERNS.title, WESTERNS.date),
      part(13, 13, '2019 Alberta High School Championships', '2019-04-17'),
      part(14, 14, '2019 Farm Strong Cup', '2019-04-13'),
      part(15, 20, '2019 Canadian Senior Championships', '2019-05-19'),
      part(22, 22, '2019 OPF Open', null),
      part(23, 24, '2019 Valhalla', null),
      part(25, 26, '2019 Alberta Junior Provincial Championships', '2019-11-17'),
      part(27, 28, '2019 Alberta Senior Provincial Championships', null),
    ],
  ],
  [
    '94a25044c518f9112a133dc8b9f4dc981e026e84099e22f09d4613566e35a829',
    [
      {
        ...JUNIORS,
        ranges: [
          [3, 4],
          [10, 11],
        ],
      },
      part(17, 17, '2018 Hokkaido Cup', '2018-01-27'),
      part(18, 18, '2018 Gordon Kay Masters', '2018-02-10'),
      part(19, 19, '2018 Peak Power Open', '2018-03-03'),
      part(20, 21, '2018 Western Canadian Weightlifting Championships', '2018-03-24'),
      part(55, 56, '2018 Farm Strong Open', '2018-04-14'),
      part(57, 57, '2018 Edmonton High Schools', '2018-04-18'),
      part(58, 65, '2018 Canadian Senior Championships', '2018-05-20'),
      part(66, 66, '2018 Olympic Power and Fitness', '2018-06-16'),
      part(67, 69, '2018 Valhalla', null),
      part(70, 71, '2018 Alberta Junior Provincial Championships', null),
      part(72, 73, '2018 Alberta Senior Provincial Championships', null),
    ],
  ],
  [
    '39f3a87a91a8a0cf3ec632734eb76fbfb40ca1fe3ffe22264e9838f24ba45190',
    [
      {
        ...JUNIORS,
        ranges: [
          [3, 4],
          [10, 11],
        ],
      },
    ],
  ],
  ['9ec86366ac6a1257db8a62eda1b32f57dc6cdfe23ec31943d78a64bb2c8ce992', [{ ...part(1, 3, '2015 Canadian Junior Championships', '2015-01-17'), menStart: [2, 7] }]],
  ['718eca6d378159c266e837a8e732db714c65290cba5a8fdfb09974dc7d605860', [part(2, 2, '2017 Canadian Masters Championships', '2017-05-13', [4, 4])]],
  ['5b06ae9e144ddc085de6e6b89efa3fe9681ab55a06fb14ceeb0be79e84997403', [JUNIORS]],
  ['5c04efdf83f9b04862abb5ed403de16a99949cb30295daf5c2249bae463fbbf1', [SENIORS]],
  ['847d713acfc748f0d5f3d03949b8d9580dc176667ca81ea9df1534ba708bbe50', [SENIORS]],
  ['9dd90b12c3eb2a3848df974c792e51a171dd4cde951190802e9fa96407b37cb6', [{ ...part(1, 3, '2013 Canadian Junior Championships', '2013-01-19'), menStart: [2, 0] }]],
]);

export type ParsedFile = { file: ResultFile; contentHash: string; parsed: OwlcmsResults };

function readGroups(pages: readonly (readonly PdfLine[])[], [page, line]: [number, number]): OwlcmsResults {
  const boundary = pages[page - 1];
  if (!boundary || (line && !/^(?:Dra\. )?Snatch Clean & Jerk(?: Total)?$/i.test(boundary[line]?.text ?? ''))) throw new Error('missing group boundary in Canadian results book');
  const groups = [
    { sex: 'F', pages: [...pages.slice(0, page - 1), boundary.slice(0, line)] },
    { sex: 'M', pages: [boundary.slice(line), ...pages.slice(page)] },
  ];
  const results = groups.flatMap((group) =>
    owlcmsPdfResults(group.pages).results.map((row) => ({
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
  return { ...parsed, date: '2005-12-10', title: '2005 Alberta Junior and Senior Provincials' };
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

function singleBook(file: ResultFile, contentHash: string, pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  if (contentHash === MASTERS_2014) return canadianMasters2014(pages);
  if (contentHash === BLUE_MOUNTAIN_2013) return blueMountain2013(pages);
  if (contentHash === ALBERTA_2005) return alberta2005(pages);
  if (contentHash === BC_MASTERS_2014) {
    const corrected = pages.map((page, index) =>
      index === 0
        ? page.map((line) => (line.text.startsWith('Session 1 ') ? { ...line, runs: line.runs.map((r) => ({ ...r, text: r.text.replace(/\bMale\b/, 'Female') })) } : line))
        : page,
    );
    return owlcmsPdfResults(corrected, 2014);
  }
  const parsed = owlcmsPdfResults(pages, yearOf(file.title), NAME_ORDER.get(contentHash));
  parsed.date ??= ontarioCompetitionDay(file, pages[0]);
  if (contentHash === JUNIOR_SUMMARY_2020) parsed.results = parsed.results.map((row) => ({ ...row, category: row.category.replace(/^([MFW] )/i, 'JR $1') }));
  return parsed;
}

export function readWchBook(file: ResultFile, contentHash: string, pages: readonly (readonly PdfLine[])[]): ParsedFile[] {
  const parts = BOOKS.get(contentHash);
  if (!parts) {
    if (/combined results/i.test(file.title)) throw new Error('unrecognized combined results book needs event boundaries');
    return [{ file, contentHash, parsed: singleBook(file, contentHash, pages) }];
  }
  return parts.map(({ title, date, ranges, menStart }, index) => {
    const subset = ranges.flatMap(([start, end]) => {
      if (end > pages.length) throw new Error('incomplete Canadian results book');
      return pages.slice(start - 1, end);
    });
    const parsed = menStart ? readGroups(subset, menStart) : owlcmsPdfResults(subset, yearOf(title));
    const suffix = index === 0 ? '' : `#page=${ranges[0]?.[0]}`;
    return {
      file: { ...file, title, date, url: file.url + suffix },
      contentHash: contentHash + suffix,
      parsed: { ...parsed, title, date },
    };
  });
}

const ALBERTA_WORKBOOK = 'd9fdb3e95ea4ec042408672e86e0a81fead2474b044479fefd1f622fa2c8559d';

const ALBERTA_SHEETS: ReadonlyMap<string, [string, string | null]> = new Map([
  ['2013 sr Provs', ['2013 Alberta Senior Provincial Championships', null]],
  ['2013 peak power', ['2013 Peak Power', null]],
  ['2013 alberta cup', ['2013 Alberta Cup', null]],
  ['2013 ofp', ['2013 OFP', null]],
  ['2013 senior nats', ['2013 Canadian Senior Championships', '2013-05-19']],
  ['2013 lazaraus open', ['2013 Lazaraus Open', null]],
  ['2014 hokkaido', ['2014 Hokkaido Cup', null]],
  ['2014 peak power', ['2014 Peak Power', null]],
  ['2014 alberta cup', ['2014 Alberta Cup', null]],
  ['2014 ross shep', ['2014 Ross Shep', '2014-04-17']],
  ['2014 opf', ['2014 OPF', null]],
  ['2006 sr nats', ['2006 Canadian Senior Championships', null]],
]);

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
  return sheets.map(({ name, rows }, index) => {
    const known = ALBERTA_SHEETS.get(name);
    if (!known) throw new Error('unrecognized Alberta competition sheet');
    const [title, date] = known;
    const parsed = owlcmsXlsxResults([{ name, rows: rows.map((row) => albertaHeaders(name, row)) }], yearOf(title));
    const suffix = name === '2013 senior nats' ? '' : `#sheet=${index + 1}`;
    return {
      file: { ...file, title, date, url: file.url + suffix },
      contentHash: contentHash + suffix,
      parsed: { ...parsed, title, date },
    };
  });
}
