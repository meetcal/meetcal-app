import { getDocumentProxy } from 'unpdf';
import { squash } from '../../lib/normalize';

export type PdfLineOptions = {
  yTolerance?: number;
  xTolerance?: number;
  asDisplayed?: boolean;
  includeY?: boolean;
};

export type PdfRun = { text: string; x: number; end: number };

export type PdfLine = { text: string; runs: PdfRun[]; y?: number };

type PdfPage = Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>;

function runPlacer(page: PdfPage, asDisplayed: boolean): (transform: number[], width: number) => { x: number; y: number; end: number } {
  const placed = ([scaleX = 1, skewY = 0, , , x = 0, y = 0]: number[]) => ({ scaleX, skewY, x, y });
  if (!asDisplayed || page.rotate % 360 === 0) {
    return (t, width) => {
      const { x, y } = placed(t);
      return { x, y, end: x + width };
    };
  }
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = page.getViewport({ scale: 1 }).transform;
  const display = (x: number, y: number) => ({ x: a * x + c * y + e, y: -(b * x + d * y + f) });
  return (t, width) => {
    const run = placed(t);
    const scale = Math.hypot(run.scaleX, run.skewY) || 1;
    const start = display(run.x, run.y);
    const finish = display(run.x + (width * run.scaleX) / scale, run.y + (width * run.skewY) / scale);
    return { x: Math.min(start.x, finish.x), y: start.y, end: Math.max(start.x, finish.x) };
  };
}

export async function pdfRunLines(bytes: Uint8Array, options: PdfLineOptions = {}): Promise<PdfLine[][]> {
  const yTolerance = options.yTolerance ?? 3;
  const xTolerance = options.xTolerance ?? 3;
  const pdf = await getDocumentProxy(bytes);
  const pages: PdfLine[][] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const place = runPlacer(page, options.asDisplayed ?? false);
    const runs = content.items
      .filter((item): item is typeof item & { str: string; transform: number[]; width: number } => 'str' in item)
      .map((item) => ({ text: item.str, ...place(item.transform, item.width ?? 0) }))
      .filter((run) => run.text.trim().length > 0);
    runs.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: { y: number; runs: typeof runs }[] = [];
    for (const run of runs) {
      const line = lines.find((l) => Math.abs(l.y - run.y) <= yTolerance);
      if (line) line.runs.push(run);
      else lines.push({ y: run.y, runs: [run] });
    }
    pages.push(
      lines
        .sort((a, b) => b.y - a.y)
        .map((line) => {
          line.runs.sort((a, b) => a.x - b.x);
          let text = '';
          let end = -Infinity;
          for (const run of line.runs) {
            if (text && run.x - end > xTolerance) text += ' ';
            text += run.text;
            end = Math.max(end, run.end);
          }
          return { ...(options.includeY ? { y: line.y } : {}), text: squash(text), runs: line.runs.map((run) => ({ text: run.text, x: run.x, end: run.end })) };
        }),
    );
  }
  return pages;
}

export async function pdfLines(bytes: Uint8Array, options: PdfLineOptions = {}): Promise<string[][]> {
  return (await pdfRunLines(bytes, options)).map((page) => page.map((line) => line.text));
}
