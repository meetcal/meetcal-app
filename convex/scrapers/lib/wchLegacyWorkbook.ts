'use node';

import { read } from 'xlsx';
import { MAX_READ_SHEETS } from './xlsxRead';
import type { Cell, Sheet } from '../../lib/xlsx';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 10_000;
const MAX_CELLS = 1_000_000;

export function readLegacyWorkbook(bytes: Uint8Array): Sheet[] {
  if (bytes.length > MAX_FILE_BYTES) throw new Error(`xls file larger than ${MAX_FILE_BYTES} bytes`);
  const workbook = read(bytes, {
    type: 'array',
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellText: false,
    sheetRows: MAX_ROWS + 1,
  });
  if (workbook.SheetNames.length > MAX_READ_SHEETS) throw new Error(`xls file has more than ${MAX_READ_SHEETS} sheets`);
  let cells = 0;
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const data = sheet?.['!data'] ?? [];
    if (data.length > MAX_ROWS || sheet?.['!fullref']) throw new Error(`xls sheet has more than ${MAX_ROWS} rows`);
    const rows: Cell[][] = [];
    for (const row of data) {
      if (!row) continue;
      cells += row.length;
      if (cells > MAX_CELLS) throw new Error(`xls file has more than ${MAX_CELLS} cells`);
      rows.push(
        Array.from(row, (cell) => {
          const value: unknown = cell?.v;
          return cell?.t !== 'e' && (typeof value === 'string' || typeof value === 'number') ? value : '';
        }),
      );
    }
    return { name, rows };
  });
}
