import type { PdfLine } from '../lib/pdf';
import { owlcmsXlsxResults } from './owlcms';

type Pages = readonly (readonly PdfLine[])[];

const RANKED_BOOKS = new Map([
  ['d364617e00df083289c577b2adad1d46d28f3524fe31fa1e2912985dc13e7be7', 55],
  ['2c471ac50684dfe2175d7e0728d8cf79c2a36ef9565bde0678df6d104caab648', 61],
  ['61fdc45d33ef61f5acdad9ded104dae513797b7cd6099cc5130603fc89868203', 59],
]);
const NORTHERN_2014 = '7bafdd35dad193063b1e4004ca0e9ecb8c6887e065ccbbc8a413a90f025c37a5';

const QUEBEC_GROUPS = new Map([
  ['bf84d33afb5e78eb7d3d9402957fde7afa66e74f4144651443e95a069fc226dc', 'M'],
  ['ff36cf60b78224a18b4050a5d920ffe1fb7fa4dea32615156c8391dd3ae856f5', 'F'],
  ['c9016fa4aedd2cc465910344a8fde6fc1e49ecbccc3bcbb1b039fbb70cab840c', 'M'],
]);

export function publishedGroup(hash: string, category: string) {
  const group = QUEBEC_GROUPS.get(hash);
  return group ? category.replace(/^(\d{2,3}\+?)kg$/, group + '$1') : category;
}

function placingKey(cells: string[], summary: boolean) {
  const weightClass = cells[summary ? 1 : 0];
  const snatch = cells[summary ? 6 : 9];
  const jerk = cells[summary ? 7 : 13];
  return JSON.stringify([weightClass, cells[2], cells[3], snatch === '-' ? '0' : snatch, jerk === '-' ? '0' : jerk, cells[summary ? 8 : 14]]);
}

function rankedOntario(pages: Pages, count: number) {
  const ranked = new Map<string, { group: string; weight: number } | null>();
  let group = '';
  for (const page of pages.slice(2)) {
    for (const line of page) {
      const heading = /^(Fe)?males Ranked by Sinclair$/i.exec(line.text);
      if (heading) group = heading[1] ? 'F' : 'M';
      const cells = line.runs.map((run) => run.text.trim());
      if (!group || cells.length !== 10 || !/^\d{4}$/.test(cells[3] ?? '')) continue;
      const key = placingKey(cells, true);
      ranked.set(key, ranked.has(key) ? null : { group, weight: Number(cells[5]) });
    }
  }
  const header = ['Cat', 'Name', 'YOB', 'Club', 'BWT', 1, 2, 3, 'Best', 1, 2, 3, 'Best', 'Total'];
  const entries = pages.slice(0, 2).flatMap((page) =>
    page.flatMap((line) => {
      const cells = line.runs.map((run) => run.text.trim());
      const [weightClass] = cells;
      if (!weightClass || cells.length !== 17 || !/^\d{4}$/.test(cells[3] ?? '')) return [];
      const division = ranked.get(placingKey(cells, false));
      if (!division) throw new Error('inconsistent Ontario Sinclair ranking');
      const category = weightClass === 'GUEST' ? division.group : division.group + weightClass;
      if (Number(cells[5]) !== division.weight) cells[5] = '';
      return [[category, ...cells.slice(2, 15)]];
    }),
  );
  const parsed = owlcmsXlsxResults([{ name: 'Ontario', rows: [header, ...entries] }]);
  if (parsed.results.length !== count) throw new Error('incomplete Ontario ranked book');
  return parsed;
}

function northernOntario(pages: Pages) {
  const header = ['Cat', 'Name', 'Club', 'YOB', 'BWT', 1, 2, 3, 1, 2, 3, 'Total'];
  let group = '';
  let category = '';
  const entries = pages.flatMap((page) =>
    page.flatMap((line) => {
      const heading = /^Session \d+ – (Fe)?males$/i.exec(line.text);
      if (heading) {
        group = heading[1] ? 'F' : 'M';
        category = '';
      }
      const cells = line.runs.map((run) => run.text.trim().replace(/^-+$/, '-'));
      if (!group || cells.length < 13 || cells.length > 14) return [];
      const weight = cells.length === 14 ? cells.shift() : null;
      if (!/^\d{2,3}(?:\.\d+)?$/.test(cells[3] ?? '')) return [];
      if (weight) category = group + weight.replace(/^\+(\d+)$/, '$1+');
      if (!category) throw new Error('missing Ontario session category');
      return [[category, ...cells.slice(0, 11)]];
    }),
  );
  const parsed = owlcmsXlsxResults([{ name: 'Ontario', rows: [header, ...entries] }]);
  if (parsed.results.length !== 10) throw new Error('incomplete Northern Ontario results');
  return parsed;
}

export function archivedOntario(hash: string, pages: Pages) {
  if (hash === NORTHERN_2014) return northernOntario(pages);
  const count = RANKED_BOOKS.get(hash);
  return count ? rankedOntario(pages, count) : null;
}
