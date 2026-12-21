import { fetchBytes, HttpStatusError } from '../../convex/scrapers/lib/http';
import { downloadWchFile, workbookHash } from '../../convex/scrapers/lib/wchDownload';

jest.mock('../../convex/scrapers/lib/http', () => ({
  ...jest.requireActual('../../convex/scrapers/lib/http'),
  fetchBytes: jest.fn(),
}));

it('recognizes the same Google Sheets data across exports without ignoring changed cells, sheets, or static files', () => {
  const exported = 'https://docs.google.com/spreadsheets/d/book/pub?output=xlsx';
  const sheet = { name: 'Results', rows: [['Last Name', 'Total'], ['Lee', 155]] };
  const hash = workbookHash(exported, [sheet], 'first');
  expect(workbookHash(exported, [sheet], 'second')).toBe(hash);
  expect(workbookHash(exported, [{ ...sheet, name: 'Other' }], 'first')).not.toBe(hash);
  expect(workbookHash(exported, [{ ...sheet, rows: [['Last Name', 'Total'], ['Lee', 156]] }], 'first')).not.toBe(hash);
  expect(workbookHash('https://example.org/file.xlsx', [sheet], 'first')).toBe('first');
});

const fetchFile = jest.mocked(fetchBytes);
const bytes = (text: string) => new TextEncoder().encode(text);
const drive = 'https://drive.google.com/uc?export=download&id=file';
const oldJunior = 'http://www.fedhaltero.qc.ca/wp-content/uploads/2018/01/CCJR_2018_Resultats.pdf';
const currentJunior = 'https://weightliftingcanada.ca/wp-content/uploads/2021/02/CCJR_2018_Resultats.pdf';

beforeEach(() => {
  fetchFile.mockReset();
});

it.each([
  [drive, 'Google Drive - Sign-in'],
  [drive, 'Sign in - Google Accounts'],
  ['https://docs.google.com/spreadsheets/d/abc/export?format=xlsx', 'Sign in - Google Accounts'],
  [drive, 'Google Drive - Virus scan warning'],
  ['https://www.fedhaltero.qc.ca/Uploads/old.xls', 'Fédération d’haltérophilie du Québec'],
])('recognizes an inaccessible document at %s from the page returned', async (url, title) => {
  fetchFile.mockResolvedValueOnce(bytes(`<!doctype html><html><title>${title}</title></html>`));
  await expect(downloadWchFile(url)).resolves.toHaveProperty('unavailable');
});

it.each([
  [drive, 404],
  ['https://docs.google.com/spreadsheets/d/abc/export?format=xlsx', 404],
  ['https://cdnmastersweightlifting.org/wp-content/uploads/2019/05/results.pdf', 403],
  ['https://example.org/results.pdf', 410],
] as const)('recognizes a retired document at %s', async (url, status) => {
  fetchFile.mockRejectedValueOnce(new HttpStatusError(url, status));
  await expect(downloadWchFile(url)).resolves.toHaveProperty('unavailable');
});

it.each([403, 429, 500, 503])('reports an unexpected HTTP %d', async (status) => {
  fetchFile.mockRejectedValueOnce(new HttpStatusError(drive, status));
  await expect(downloadWchFile(drive)).rejects.toMatchObject({ status });
});

it('keeps a maintenance page visible to the alert', async () => {
  fetchFile.mockResolvedValueOnce(bytes('<html><title>Temporarily unavailable</title></html>'));
  await expect(downloadWchFile(drive)).rejects.toThrow('not a PDF or workbook');
});

it('uses a current official copy in preference to an archived one', async () => {
  fetchFile.mockResolvedValueOnce(bytes('%PDF-1.5'));
  await expect(downloadWchFile(oldJunior)).resolves.toMatchObject({ format: 'pdf' });
  expect(fetchFile).toHaveBeenCalledTimes(1);
  expect(fetchFile).toHaveBeenCalledWith(currentJunior, expect.any(Number));
});

it('requires a byte-for-byte match when falling back to an archived public PDF', async () => {
  fetchFile.mockRejectedValueOnce(new HttpStatusError(currentJunior, 404)).mockResolvedValueOnce(bytes('%PDF-different'));
  await expect(downloadWchFile(oldJunior)).rejects.toThrow('differs');
  expect(fetchFile).toHaveBeenLastCalledWith(expect.stringContaining('https://web.archive.org/web/20200920134220id_/'), expect.any(Number));
});

it('does not request a snapshot for a private file or an outage', async () => {
  fetchFile.mockRejectedValueOnce(new HttpStatusError(drive, 404)).mockRejectedValueOnce(new HttpStatusError(currentJunior, 503));
  await expect(downloadWchFile(drive)).resolves.toHaveProperty('unavailable');
  await expect(downloadWchFile(oldJunior)).rejects.toMatchObject({ status: 503 });
  expect(fetchFile).toHaveBeenCalledTimes(2);
});
