import type { PdfLine } from '../lib/pdf';
import type { ResultFile } from './wchListings';
import type { Sheet } from '../../lib/xlsx';
import { owlcmsPdfResults, owlcmsXlsxResults, type OwlcmsResults } from './owlcms';
import { ontarioTemplateDate, yearOf } from './wchDates';

function ontarioCompetitionDay(file: ResultFile, page: readonly PdfLine[] | undefined): string | null {
  if (file.source !== 'on' || file.date || !page) return null;
  const year = yearOf(file.title);
  if (!year || year < 2015 || year > 2020) return null;
  const heading = page.slice(0, 10).map((line) => line.text).join(' ');
  const date = /COMPETITION\s*:.*?SITE\s*:.*?CITY\s*:.*?DATE\s*:\s*(.*?)\s*ORGANIZER\s*:/i.exec(heading);
  return date?.[1] ? ontarioTemplateDate(date[1], year) : null;
}

export function readWchBook(file: ResultFile, pages: readonly (readonly PdfLine[])[]): OwlcmsResults {
  if (/combined results/i.test(file.title)) throw new Error('a combined results book holds several meets');
  const parsed = owlcmsPdfResults(pages, yearOf(file.title));
  return { ...parsed, date: parsed.date ?? ontarioCompetitionDay(file, pages[0]) };
}

export function readWchWorkbook(file: ResultFile, sheets: readonly Sheet[]): OwlcmsResults {
  if (/other comps without dedicated files/i.test(file.title)) throw new Error('an Alberta workbook of other competitions holds several meets');
  return owlcmsXlsxResults(sheets, yearOf(file.title));
}
