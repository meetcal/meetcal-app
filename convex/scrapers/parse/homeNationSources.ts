import { isRecord } from '../../lib/json';
import { parseHtml } from '../lib/html';
import { britishGroups } from './bwlMasters';
import { BWL_RECORD_AGES } from './bwlRecords';
import { squash } from '../../lib/normalize';

export const WELSH_RECORDS = 'https://weightlifting.wales/welsh-lifting-records';
export const SCOTTISH_RECORDS = 'https://www.weightliftingscotland.com/rankings';
export const NI_RECORDS = 'https://niweightlifting.com/wp-json/wp/v2/media?search=record&per_page=100&_fields=title,date,source_url';

function onlyLink(links: Set<string>, source: string) {
  const [link] = links;
  if (links.size !== 1 || !link) throw new Error('expected one current record file for ' + source);
  return link;
}

export function welshRecordLinks(html: string) {
  const documents = parseHtml(html).querySelectorAll('.document');
  return britishGroups(BWL_RECORD_AGES).map(({ gender, ageCategory }) => {
    const young = ageCategory === 'U17' || ageCategory === 'U15';
    const label = gender === 'Women' ? (young ? 'GIRLS' : 'FEMALE') : young ? 'BOYS' : 'MALE';
    const title = [label, ageCategory.replace(/^U/, 'UNDER '), 'Weightlifting Records'].join(' ').toUpperCase();
    const links = new Set<string>();
    for (const doc of documents) {
      if (squash(doc.querySelector('.title')?.text ?? '').toUpperCase() !== title) continue;
      for (const anchor of doc.querySelectorAll('a[href]')) {
        const file = new URL(anchor.getAttribute('href') ?? '', WELSH_RECORDS);
        if (file.origin === 'https://d2n00kviw8ahc6.cloudfront.net' && /^\/docs\/uploads\/.*\.pdf$/i.test(file.pathname)) links.add(file.href);
      }
    }
    return { gender, ageCategory, url: onlyLink(links, 'Wales ' + title) };
  });
}

export function scottishRecordLinks(html: string) {
  const links = parseHtml(html)
    .querySelectorAll('a[href]')
    .flatMap((anchor) => {
      const href = anchor.getAttribute('href') ?? '';
      if (!href.includes('dn=')) return [];
      const file = new URL(href, SCOTTISH_RECORDS);
      if (file.origin !== new URL(SCOTTISH_RECORDS).origin || !/^\/_files\/ugd\/[^/]+\.xlsx?$/i.test(file.pathname)) return [];
      const label = squash(file.searchParams.get('dn') ?? '');
      if (!/\brecords\b/i.test(label) || /\b(university|historic|old|archive)\b/i.test(label)) return [];
      return [{ label, url: file.href }];
    });
  return [true, false].flatMap((masters) =>
    (['Men', 'Women'] as const).map((gender) => {
      const matchGender = gender === 'Men' ? /\bmale\b/i : /\bfemale\b/i;
      const matches = links.filter(({ label }) => matchGender.test(label) && /\bmasters?\b/i.test(label) === masters);
      return { gender, masters, url: onlyLink(new Set(matches.map((file) => file.url)), 'Scotland ' + gender + (masters ? ' Masters' : '')) };
    }),
  );
}

export function northernIrelandRecordLink(payload: unknown): string {
  if (!Array.isArray(payload)) throw new Error('unreadable Northern Ireland record library');
  const books = (payload as unknown[])
    .flatMap((file) => {
      if (!isRecord(file) || typeof file.source_url !== 'string' || typeof file.date !== 'string') return [];
      const url = new URL(file.source_url);
      if (url.origin !== 'https://niweightlifting.com' || !/^\/wp-content\/uploads\/\d{4}\/\d{2}\/NI-Records-New-Classes(?:-\d+)?\.xlsx$/i.test(url.pathname))
        return [];
      return [{ url: url.href, date: file.date }];
    })
    .sort((a, b) => b.date.localeCompare(a.date));
  return onlyLink(new Set(books.filter((b) => b.date === books[0]?.date).map((b) => b.url)), 'Northern Ireland');
}
