import type { PdfLine } from '../lib/pdf';

type Page = readonly PdfLine[];

const ROW_TOLERANCE = 2;
const PAGE_WIDTH = 612;

function alignedLine(page: Page, y: number): PdfLine | undefined {
  const matching = page.filter((row) => row.y !== undefined && Math.abs(row.y - y) <= ROW_TOLERANCE);
  return matching.length === 1 ? matching[0] : undefined;
}

function joinedLine(names: PdfLine, lifts: Page, totals: Page): PdfLine | null {
  if (names.y === undefined) return null;
  const attempts = alignedLine(lifts, names.y);
  const total = alignedLine(totals, names.y);
  if (!attempts || !total) return null;
  const parts = [names, attempts, total];
  const runs = parts.flatMap((part, index) => part.runs.map((run) => ({ text: run.text, x: run.x + PAGE_WIDTH * index, end: run.end + PAGE_WIDTH * index })));
  return { text: parts.map((part) => part.text).join(' '), runs };
}

export function resultPages(pages: readonly Page[]): readonly Page[] {
  const third = pages.length / 3;
  if (
    !Number.isInteger(third) ||
    !pages[0]?.[0]?.text.match(/Last Name First Name.*Born$/i) ||
    !pages[third]?.[0]?.text.match(/^Snatch Clean&Jerk$/i) ||
    !pages[third * 2]?.[1]?.text.match(/^Total\b/i)
  )
    return pages;
  return pages.slice(0, third).map((page, index) => {
    const attempts = pages[third + index] ?? [];
    const totals = pages[third * 2 + index] ?? [];
    return page.flatMap((line) => {
      const joined = joinedLine(line, attempts, totals);
      return joined ? [joined] : [];
    });
  });
}
