import * as Effect from 'effect/Effect';
import type * as mupdf from 'mupdf';
import { CFB } from 'xlsx';

import { isRecord } from '../../convex/lib/json';
import { fileFormat } from '../../convex/scrapers/lib/fileFormat';
import { NEW_ENGLAND_ACCESS_TOKENS_URL } from '../../convex/scrapers/parse/wso/newEngland';
import { pdfDocument, pdfResource } from '../effects/pdf';
import { attempt, ScriptError } from '../effects/script-error';
import { documentsOf, withoutContacts } from './documents';
import { saveGolden } from './golden';
import type { TableRows } from './memory-convex';
import type { Exchange } from './network';

const GOOGLE_API_KEY = /AIza[\w-]{35}/g;
const CLUBS = 40;
const ONE_PIXEL = new Uint8Array([255]);

function replacePictures(document: mupdf.PDFDocument) {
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
}

const withoutPictures = Effect.fnUntraced(function* (pdf: Uint8Array) {
  const opened = yield* pdfDocument(pdf);
  const document = opened.asPDF();
  if (!document) return pdf;
  yield* attempt(() => replacePictures(document));
  const buffer = yield* pdfResource(() => document.saveToBuffer('garbage=compact,compress'));
  return yield* attempt(() => {
    const saved = buffer.asUint8Array();
    return saved.length < pdf.length ? Uint8Array.from(saved) : pdf;
  });
}, Effect.scoped);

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

const slimmed = Effect.fnUntraced(function* (exchange: Exchange) {
  const { response } = exchange;
  if (!response) return exchange;
  const format = fileFormat(response.body);
  if (format === 'xlsx') return yield* attempt(() => ({ ...exchange, response: { ...response, body: workbookWithoutContacts(response.body) } }));
  if (format !== 'pdf') {
    const text = Buffer.from(response.body).toString('latin1');
    const slim = format === null ? withPlaceholderContacts(text.replace(GOOGLE_API_KEY, 'redacted')) : text;
    return { ...exchange, response: { ...response, body: new Uint8Array(Buffer.from(slim, 'latin1')) } };
  }
  const body = yield* withoutPictures(Uint8Array.from(response.body));
  const slim = { ...exchange, response: { ...response, body } };
  const was = yield* documentsOf([exchange]);
  const is = yield* documentsOf([slim]);
  return JSON.stringify(was) === JSON.stringify(is) ? slim : exchange;
});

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

export const recordGolden = Effect.fnUntraced(function* (job: string, only: readonly string[] | null, recordedAt: string, seed: TableRows, exchanges: readonly Exchange[]) {
  if (exchanges.some(({ url }) => url === NEW_ENGLAND_ACCESS_TOKENS_URL)) return yield* new ScriptError({ message: 'New England answers with a site token, which a snapshot may not hold: name the other sources with --only' });
  const publicOf = WITHOUT_PERSONAL_DATA[job] ?? ((exchange: Exchange) => exchange);
  const kept: Exchange[] = [];
  for (const exchange of exchanges) {
    const redacted = yield* attempt(() => publicOf(exchange));
    kept.push(yield* slimmed(redacted));
  }
  yield* attempt(() => saveGolden(job, { job, only, recordedAt, seed, exchanges: kept }));
});

