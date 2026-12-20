export const WCH_FEDERATION = 'WCH';

export const WCH_SOURCES = ['bc', 'ab', 'sk', 'mb', 'on', 'qc', 'ns', 'masters', 'national', 'ontarioArchive', 'clubChallenge'] as const;
export type WchSource = (typeof WCH_SOURCES)[number];

export const WCH_ID_PREFIX = 'wch-';

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

function fnv1a(text: string): string {
  let hash = FNV_OFFSET;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export const meetTitleKey = (title: string): string =>
  title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export const wchEventId = (title: string, date: string): string => `${WCH_ID_PREFIX}${date.replaceAll('-', '')}-${fnv1a(meetTitleKey(title))}`;
