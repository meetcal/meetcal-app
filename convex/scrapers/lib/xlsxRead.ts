import { Inflate } from 'pako';
import type { Cell, Sheet } from '../../lib/xlsx';

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
const MAX_ENTRIES = 2000;
export const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
const INFLATE_STEP_BYTES = 16 * 1024;

export const MAX_READ_SHEETS = 64;

type ZipEntry = { path: string; method: number; packedSize: number; localOffset: number };

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function endOfDirectory(bytes: Uint8Array): number {
  const data = view(bytes);
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at--) {
    if (data.getUint32(at, true) === END_OF_DIRECTORY) return at;
  }
  throw new Error('not an xlsx file: no zip directory');
}

function zipEntries(bytes: Uint8Array): ZipEntry[] {
  const data = view(bytes);
  const end = endOfDirectory(bytes);
  const count = data.getUint16(end + 10, true);
  if (count > MAX_ENTRIES) throw new Error(`xlsx file lists ${count} parts, over ${MAX_ENTRIES}`);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let at = data.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (data.getUint32(at, true) !== DIRECTORY_ENTRY) throw new Error('xlsx zip directory is damaged');
    const method = data.getUint16(at + 10, true);
    const packedSize = data.getUint32(at + 20, true);
    const nameLength = data.getUint16(at + 28, true);
    const extraLength = data.getUint16(at + 30, true);
    const commentLength = data.getUint16(at + 32, true);
    const localOffset = data.getUint32(at + 42, true);
    entries.push({ path: decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)), method, packedSize, localOffset });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function unpacked(bytes: Uint8Array, entry: ZipEntry): Uint8Array {
  const data = view(bytes);
  if (data.getUint32(entry.localOffset, true) !== LOCAL_HEADER) throw new Error(`xlsx part ${entry.path} is damaged`);
  const start = entry.localOffset + 30 + data.getUint16(entry.localOffset + 26, true) + data.getUint16(entry.localOffset + 28, true);
  const packed = bytes.subarray(start, start + entry.packedSize);
  if (entry.method === STORED) return packed;
  if (entry.method !== DEFLATED) throw new Error(`xlsx part ${entry.path} uses compression ${entry.method}`);
  return inflatedWithin(packed, entry.path);
}

function inflatedWithin(packed: Uint8Array, path: string): Uint8Array {
  const inflater = new Inflate({ raw: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  inflater.onData = (chunk) => {
    size += chunk.length;
    if (size <= MAX_UNPACKED_BYTES) chunks.push(chunk);
  };
  let at = 0;
  do {
    inflater.push(packed.subarray(at, at + INFLATE_STEP_BYTES), at + INFLATE_STEP_BYTES >= packed.length);
    at += INFLATE_STEP_BYTES;
  } while (at < packed.length && size <= MAX_UNPACKED_BYTES && !inflater.err);
  if (size > MAX_UNPACKED_BYTES) throw new Error(`xlsx part ${path} unpacks to over ${MAX_UNPACKED_BYTES} bytes`);
  if (inflater.err) throw new Error(`xlsx part ${path} is damaged: ${inflater.msg}`);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function xmlDecoded(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const textRuns = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((match) => xmlDecoded(match[1] ?? '')).join('');

function sharedStrings(xml: string | undefined): string[] {
  if (xml === undefined) return [];
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((match) => textRuns(match[1] ?? ''));
}

export function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/.exec(reference)?.[0] ?? '';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function cellValue(tag: string, body: string, strings: readonly string[]): Cell | null {
  const type = attribute(tag, 't');
  if (type === 'inlineStr') return textRuns(body);
  const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
  if (value === undefined) return null;
  if (type === 's') return strings[Number(value)] ?? '';
  if (type === 'str' || type === 'e') return xmlDecoded(value);
  if (type === 'b') return value === '1' ? 'TRUE' : 'FALSE';
  const number = Number(value);
  return Number.isFinite(number) ? number : xmlDecoded(value);
}

function sheetRows(xml: string, strings: readonly string[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const row of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    const rowNumber = Number(attribute(row[1] ?? '', 'r') ?? rows.length + 1);
    const cells: Cell[] = [];
    let next = 0;
    for (const cell of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const reference = attribute(cell[1] ?? '', 'r');
      const index = reference === undefined ? next : columnIndex(reference);
      next = index + 1;
      const value = cellValue(cell[1] ?? '', cell[2] ?? '', strings);
      if (value === null) continue;
      while (cells.length < index) cells.push('');
      cells[index] = value;
    }
    while (rows.length < rowNumber - 1) rows.push([]);
    rows.push(cells);
  }
  return rows;
}

function sheetTargets(workbookXml: string, relsXml: string): { name: string; path: string }[] {
  const targets = new Map<string, string>();
  for (const rel of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attribute(rel[1] ?? '', 'Id');
    const target = attribute(rel[1] ?? '', 'Target');
    if (id !== undefined && target !== undefined) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target}`);
  }
  return [...workbookXml.matchAll(/<sheet\b([^>]*)\/?>/g)].flatMap((sheet) => {
    const name = attribute(sheet[1] ?? '', 'name');
    const id = attribute(sheet[1] ?? '', 'r:id');
    const path = id === undefined ? undefined : targets.get(id);
    return name === undefined || path === undefined ? [] : [{ name: xmlDecoded(name), path }];
  });
}

function partReader(bytes: Uint8Array): (path: string) => string | undefined {
  const entries = new Map(zipEntries(bytes).map((entry) => [entry.path, entry]));
  const decoder = new TextDecoder();
  return (path) => {
    const entry = entries.get(path);
    return entry === undefined ? undefined : decoder.decode(unpacked(bytes, entry));
  };
}

const CREATED = /<dcterms:created\b[^>]*>(\d{4}-\d{2}-\d{2})/;

export function workbookCreatedDay(bytes: Uint8Array): string | null {
  return CREATED.exec(partReader(bytes)('docProps/core.xml') ?? '')?.[1] ?? null;
}

export function readWorkbook(bytes: Uint8Array): Sheet[] {
  const part = partReader(bytes);
  const workbookXml = part('xl/workbook.xml');
  const relsXml = part('xl/_rels/workbook.xml.rels');
  if (workbookXml === undefined || relsXml === undefined) throw new Error('not an xlsx file: no workbook part');
  const strings = sharedStrings(part('xl/sharedStrings.xml'));
  const targets = sheetTargets(workbookXml, relsXml);
  if (targets.length > MAX_READ_SHEETS) throw new Error(`xlsx file has ${targets.length} sheets, over ${MAX_READ_SHEETS}`);
  return targets.map(({ name, path }) => {
    const xml = part(path);
    if (xml === undefined) throw new Error(`xlsx sheet ${name} has no part at ${path}`);
    return { name, rows: sheetRows(xml, strings) };
  });
}

const EXCEL_EPOCH_DAY = Date.UTC(1899, 11, 30);
const DAY_MS = 24 * 60 * 60 * 1000;

export function excelDate(serial: number): string {
  return new Date(EXCEL_EPOCH_DAY + Math.round(serial) * DAY_MS).toISOString().slice(0, 10);
}
