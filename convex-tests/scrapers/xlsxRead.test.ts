import { deflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { deflateRaw, Inflate } from 'pako';
import { MAX_UNPACKED_BYTES, readWorkbook } from '../../convex/scrapers/lib/xlsxRead';

type Part = { path: string; text?: string; packed?: Uint8Array };

function zip(parts: readonly Part[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const part of parts) {
    const name = encoder.encode(part.path);
    const packed = part.packed ?? deflateRaw(encoder.encode(part.text ?? ''));
    const local = new Uint8Array(30 + name.length + packed.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(8, 8, true);
    localView.setUint32(18, packed.length, true);
    localView.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(packed, 30 + name.length);
    const entry = new Uint8Array(46 + name.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(10, 8, true);
    entryView.setUint32(20, packed.length, true);
    entryView.setUint16(28, name.length, true);
    entryView.setUint32(42, offset, true);
    entry.set(name, 46);
    locals.push(local);
    directory.push(entry);
    offset += local.length;
  }
  const directorySize = directory.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, parts.length, true);
  endView.setUint16(10, parts.length, true);
  endView.setUint32(12, directorySize, true);
  endView.setUint32(16, offset, true);
  const out = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const chunk of [...locals, ...directory, end]) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

const WORKBOOK = '<workbook><sheets><sheet name="Results" r:id="rId1"/></sheets></workbook>';
const RELS = '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>';

describe('readWorkbook', () => {
  it('reads a sheet out of the zip it unpacks', () => {
    const sheet = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Total</t></is></c><c r="B1"><v>112</v></c></row></sheetData></worksheet>';
    const bytes = zip([
      { path: 'xl/workbook.xml', text: WORKBOOK },
      { path: 'xl/_rels/workbook.xml.rels', text: RELS },
      { path: 'xl/worksheets/sheet1.xml', text: sheet },
    ]);
    expect(readWorkbook(bytes)).toEqual([{ name: 'Results', rows: [['Total', 112]] }]);
  });

  it('stops unpacking a part once it passes the size limit, without reading the rest of it', () => {
    const tail = randomBytes(1024 * 1024);
    const bomb = new Uint8Array(deflateRawSync(Buffer.concat([Buffer.alloc(MAX_UNPACKED_BYTES + 1), tail])));
    const bytes = zip([
      { path: 'xl/workbook.xml', packed: bomb },
      { path: 'xl/_rels/workbook.xml.rels', text: RELS },
    ]);
    const pushes = jest.spyOn(Inflate.prototype, 'push');
    expect(() => readWorkbook(bytes)).toThrow(`xlsx part xl/workbook.xml unpacks to over ${MAX_UNPACKED_BYTES} bytes`);
    const fed = pushes.mock.calls.reduce((sum, [chunk]) => sum + (chunk instanceof Uint8Array ? chunk.length : 0), 0);
    expect(fed).toBeLessThan(bomb.length / 4);
    pushes.mockRestore();
  });

  it('names an empty compressed part as damaged', () => {
    const bytes = zip([{ path: 'xl/workbook.xml', packed: new Uint8Array(0) }]);
    expect(() => readWorkbook(bytes)).toThrow('xlsx part xl/workbook.xml is damaged');
  });

  it('names a part whose compressed bytes are damaged', () => {
    const bytes = zip([{ path: 'xl/workbook.xml', packed: new Uint8Array([0xff, 0xff, 0xff, 0xff]) }]);
    expect(() => readWorkbook(bytes)).toThrow('xlsx part xl/workbook.xml is damaged');
  });
});
