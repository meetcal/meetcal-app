import { MARITIME_2014, NOVA_SCOTIA_2014, ON_JUNIOR_2015, QC_JUNIOR_2019, QC_SENIOR_2019, QC_YOUTH_2020, REGIONAL_BOOKS } from '../../lib/wchRegionalBooks';
import type { PdfLine } from '../lib/pdf';
import type { ResultFile } from './wchListings';

export const regionalArchive = (): ResultFile[] =>
  REGIONAL_BOOKS.map(({ url, title, date, hash }) => ({
    source: 'regionalArchive',
    format: 'pdf',
    url,
    title,
    date,
    expectedHash: hash,
  }));

const QUEBEC_TABLES = new Set([QC_SENIOR_2019.hash, QC_JUNIOR_2019.hash, QC_YOUTH_2020.hash]);

type Strikes = { left: number; right: number; pages: string[] };
const STRIKES = new Map<string, Strikes>([
  [
    ON_JUNIOR_2015,
    {
      left: 450,
      right: 817,
      pages: [
        '001110 000000 010000 000000 000010 000001 011011 001010 000000 000001 001011 011001 110101 111101 000001 100000 000000 001011 000000 110001 101100 001001',
        '000001 110001 011001 000010 001001 000000 000011 000000 010001 01100- 01100- 010001 110001 001001 000010 100011 000000 100011 101000 001000 000101 100000',
        '000000 111001 010011 110011 000010 000000 001001 001001 010001 000010 001000 001100 000000 011100',
      ],
    },
  ],
  [
    MARITIME_2014.hash,
    {
      left: 374,
      right: 704,
      pages: [
        '000000 000000 000000 001000 011100 000000 001011 000000 010001 010001 000000 000000 000000 011011 000000 000000 001000 00-000 001000 011011 000011 000000 100000 001010 100001 000001 100001 000011 010000 101000',
      ],
    },
  ],
  [
    NOVA_SCOTIA_2014.hash,
    {
      left: 368,
      right: 649,
      pages: [
        '000000 000000 001000 000000 011000 000001 000000 000000 010000',
        '001110 101011 000000 010100 001000 001000 111000 111000 001001 000001 000000 000000 010001 100001 100000 010001 000000 001000 001000 100010',
      ],
    },
  ],
]);
const ATTEMPT_COLUMNS = [0, 1, 2, 4, 5, 6];
const MISSED = '1';
const NO_ATTEMPT = '-';

function struckAttempts(page: readonly PdfLine[], masks: string, { left, right }: Strikes) {
  const marks = masks.split(' ');
  const total = page.flatMap((line) => line.runs).find((cell) => cell.text === 'TOTAL');
  let ordinal = 0;
  const output = page.map((line) => {
    const cells = line.runs.filter((r) => r.x >= left && r.x <= right);
    if (cells.length !== 9 || !cells.every((cell) => /^[0-9-]+$/.test(cell.text))) return line;
    const mask = marks[ordinal++];
    if (!mask || !/^[10-]{6}$/.test(mask)) throw new Error('unexpected Canadian attempt row');
    const runs = line.runs.map((run) => {
      if (run === cells[8] && run.text === '0' && total && line.runs.some((r) => r.text === 'DNF')) return { ...run, x: total.x };
      const flag = mask[ATTEMPT_COLUMNS.indexOf(cells.indexOf(run))];
      if (flag === NO_ATTEMPT) return { ...run, text: '-' };
      if (flag === MISSED) return { ...run, text: '-' + run.text };
      return run;
    });
    return { ...line, runs };
  });
  if (ordinal !== marks.length) throw new Error('incomplete Canadian attempt sheet');
  return output;
}

export function verifiedAttemptPages(hash: string, pages: readonly (readonly PdfLine[])[]) {
  const strikes = STRIKES.get(hash);
  if (strikes) {
    if (pages.length < strikes.pages.length) throw new Error('missing Canadian attempt pages');
    return pages.map((page, i) => {
      const masks = strikes.pages[i];
      return masks ? struckAttempts(page, masks, strikes) : page;
    });
  }
  if (!QUEBEC_TABLES.has(hash)) return pages;
  return pages.map((page) =>
    page.map((line) => ({
      ...line,
      runs: line.runs.map((run) => ({
        ...run,
        text: run.text === '-0-' || run.text === '---' ? '-' : run.text.replace(/^\*+(?=\d+$)/, ''),
      })),
    })),
  );
}

export const hasSignedAttempts = (hash: string) => STRIKES.has(hash) || QUEBEC_TABLES.has(hash);

export function documentedDivision(hash: string, category: string) {
  if (hash === QC_SENIOR_2019.hash) return 'SR ' + category;
  if (hash === QC_YOUTH_2020.hash) return 'YTH ' + category;
  return category;
}
