import * as mupdf from 'mupdf';
import { CFB } from 'xlsx';

import { isRecord } from '../../convex/lib/json';
import { fileFormat } from '../../convex/scrapers/lib/fileFormat';
import { NEW_ENGLAND_ACCESS_TOKENS_URL } from '../../convex/scrapers/parse/wso/newEngland';
import { documentsOf, withoutContacts } from './documents';
import { saveGolden } from './golden';
import type { TableRows } from './memory-convex';
import type { Exchange } from './network';

const GOOGLE_API_KEY = /AIza[\w-]{35}/g;
const CLUBS = 40;
const ONE_PIXEL = new Uint8Array([255]);

function withoutPictures(pdf: Uint8Array): Uint8Array {
  const document = mupdf.Document.openDocument(pdf, 'application/pdf').asPDF();
  if (!document) return pdf;
  for (let number = 1; number < document.countObjects(); number++) {
    const object = document.newIndirect(number);
    if (!object.isStream() || object.get('Subtype').toString() !== '/Image') continue;
    for (const key of ['Filter', 'DecodeParms', 'SMask', 'Mask', 'Decode']) object.delete(key);
    object.put('Width', 1);
    object.put('Height', 1);
    object.put('BitsPerComponent', 8);
    object.put('ColorSpace', document.newName('DeviceGray'));
    object.writeRawStream(ONE_PIXEL);
  }
  const saved = document.saveToBuffer('garbage=compact,compress').asUint8Array();
  return saved.length < pdf.length ? Uint8Array.from(saved) : pdf;
}

const isText = (body: Uint8Array) => fileFormat(body) === null;
const isPdf = (body: Uint8Array) => Buffer.from(body.subarray(0, 4)).toString('latin1') === '%PDF';

const withPlaceholderContacts = (text: string) => withoutContacts(text, 'someone@example.com', '555-555-5555');

function workbookWithoutContacts(body: Uint8Array): Uint8Array {
  const archive = CFB.read(Buffer.from(body), { type: 'buffer' });
  const strings = CFB.find(archive, '/xl/sharedStrings.xml');
  if (!strings) return body;
  const text = Buffer.from(strings.content).toString('utf8');
  const slim = withPlaceholderContacts(text);
  if (slim === text) return body;
  strings.content = Buffer.from(slim);
  return Uint8Array.from(Buffer.from(CFB.write(archive, { type: 'buffer', fileType: 'zip', compression: true })));
}

async function slimmed(exchange: Exchange): Promise<Exchange> {
  const { response } = exchange;
  if (!response) return exchange;
  if (fileFormat(response.body) === 'xlsx') return { ...exchange, response: { ...response, body: workbookWithoutContacts(response.body) } };
  if (!isPdf(response.body)) {
    const text = Buffer.from(response.body).toString('latin1');
    const slim = isText(response.body) ? withPlaceholderContacts(text.replace(GOOGLE_API_KEY, 'redacted')) : text;
    return { ...exchange, response: { ...response, body: new Uint8Array(Buffer.from(slim, 'latin1')) } };
  }
  const slim = { ...exchange, response: { ...response, body: withoutPictures(Uint8Array.from(response.body)) } };
  const [was, is] = [await documentsOf([exchange]), await documentsOf([slim])];
  return JSON.stringify(was) === JSON.stringify(is) ? slim : exchange;
}

function anonymousStartList(exchange: Exchange): Exchange {
  if (!exchange.response) return exchange;
  const answer: unknown = JSON.parse(new TextDecoder().decode(exchange.response.body));
  if (!isRecord(answer) || !Array.isArray(answer.data)) return exchange;
  const page = Number(new URL(exchange.url).searchParams.get('p') ?? 0);
  const rows: unknown[] = answer.data;
  const data = rows.filter(isRecord).map(({ weightlifting_age, gender, weight_class, entry_total }, index) => {
    const number = page * 100 + index + 1;
    return { id: number, member_id: String(9_000_000 + number), first_name: 'Lifter', last_name: `Number${number}`, weightlifting_age, club: `Club ${number % CLUBS}`, gender, weight_class, entry_total };
  });
  return { ...exchange, response: { ...exchange.response, body: new TextEncoder().encode(JSON.stringify({ ...answer, data })) } };
}

function listingWithoutContacts(exchange: Exchange): Exchange {
  if (!exchange.response) return exchange;
  const answer: unknown = JSON.parse(new TextDecoder().decode(exchange.response.body));
  if (!isRecord(answer) || !Array.isArray(answer.data)) return exchange;
  const rows: unknown[] = answer.data;
  const data = rows.filter(isRecord).map(({ id, is_event, name, subtitle, address, actions }) => ({ id, is_event, name, subtitle, address, actions }));
  return { ...exchange, response: { ...exchange.response, body: new TextEncoder().encode(JSON.stringify({ ...answer, data })) } };
}

const WITHOUT_PERSONAL_DATA: Readonly<Record<string, (exchange: Exchange) => Exchange>> = { entries: anonymousStartList, 'meet-sync': listingWithoutContacts };

export async function recordGolden(job: string, only: readonly string[] | null, recordedAt: string, seed: TableRows, exchanges: readonly Exchange[]): Promise<void> {
  if (exchanges.some(({ url }) => url === NEW_ENGLAND_ACCESS_TOKENS_URL)) throw new Error('New England answers with a site token, which a snapshot may not hold: name the other sources with --only');
  const publicOf = WITHOUT_PERSONAL_DATA[job] ?? ((exchange: Exchange) => exchange);
  const kept: Exchange[] = [];
  for (const exchange of exchanges) kept.push(await slimmed(publicOf(exchange)));
  saveGolden(job, { job, only, recordedAt, seed, exchanges: kept });
}

