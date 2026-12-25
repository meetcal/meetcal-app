export type FileFormat = 'pdf' | 'xlsx' | 'xls';

export function fileFormat(bytes: Uint8Array): FileFormat | null {
  const magic = String.fromCharCode(...bytes.slice(0, 4));
  if (magic === '\xd0\xcf\x11\xe0' && bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1) return 'xls';
  if (magic === '%PDF') return 'pdf';
  if (magic === 'PK\u0003\u0004') return 'xlsx';
  return null;
}
