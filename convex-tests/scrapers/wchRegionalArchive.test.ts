import { ON_JUNIOR_2015, REGIONAL_BOOKS } from '../../convex/lib/wchRegionalBooks';
import { publishedEdition, verifiedEdition } from '../../convex/lib/wchEditions';
import type { PdfLine } from '../../convex/scrapers/lib/pdf';
import { archivedOntario, publishedGroup } from '../../convex/scrapers/parse/wchArchivedDivisions';
import { readWchBook } from '../../convex/scrapers/parse/wchBooks';
import {
  documentedDivision,
  hasSignedAttempts,
  regionalArchive,
  verifiedAttemptPages,
} from '../../convex/scrapers/parse/wchRegionalArchive';
import { categoryLabel } from '../../convex/scrapers/parse/owlcms';
import { itemAt } from '../../convex/lib/json';

const line = (cells: (number | string)[], left = 0): PdfLine => ({
  text: cells.join(' '),
  runs: cells.map((cell, i) => ({ text: String(cell), x: left + 25 * i, end: left + 25 * i + 15 })),
});

function archive(title: string) {
  const file = regionalArchive().find((book) => book.title.includes(title));
  if (!file?.expectedHash) throw new Error(title);
  return { file, hash: file.expectedHash };
}

describe('published regional results books', () => {
  it('requires the verified version and full result count and joins supplements to their established meets', () => {
    expect(regionalArchive()).toHaveLength(11);
    expect(new Set(REGIONAL_BOOKS.map((book) => book.hash)).size).toBe(REGIONAL_BOOKS.length);
    for (const { title, date, hash, url } of REGIONAL_BOOKS) {
      expect(url).toMatch(/^https:\/\//);
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
      expect(verifiedEdition(hash)).toBe(publishedEdition(title, date));
      expect(verifiedEdition(hash)?.hashes).toContain(hash);
    }
    const { file, hash } = archive('Junior du Québec');
    expect(verifiedEdition(hash)?.hashes.length).toBeGreaterThan(1);
    expect(verifiedEdition(archive('Gordon Kay').hash)?.hashes.length).toBeGreaterThan(1);
    expect(() => readWchBook(file, 'unrelated', [])).toThrow('has changed');
    expect(() => readWchBook(file, hash, [])).toThrow('expected 75 rows');
  });

  it('restores only the verified struck attempts and missing marks on a hash-matched complete sheet', () => {
    const { hash } = archive('Maritime');
    const page = Array.from({ length: 30 }, () => line([31, 32, 33, 32, 41, 42, 43, 43, 75], 380));
    expect(verifiedAttemptPages('other', [page])[0]).toBe(page);
    const [corrected] = verifiedAttemptPages(hash, [page]);
    expect(corrected?.[3]?.runs.map((r) => r.text)).toEqual(['31', '32', '-33', '32', '41', '42', '43', '43', '75']);
    expect(corrected?.[17]?.runs[2]?.text).toBe('-');
    expect(page[3]?.runs[2]?.text).toBe('33');
    expect(hasSignedAttempts(hash)).toBe(true);
    expect(hasSignedAttempts('other')).toBe(false);
    expect(() => verifiedAttemptPages(hash, [page.slice(1)])).toThrow('incomplete');
    expect(() => verifiedAttemptPages(hash, [[...page, itemAt(page, 0)]])).toThrow('unexpected');
    expect(() => verifiedAttemptPages(ON_JUNIOR_2015, [page])).toThrow('missing');
  });

  it('keeps the zero total in its own column when the book marks a DNF', () => {
    const row = line([50, 51, 53, 53, 61, 62, 63, 0, 0], 460);
    row.runs.push({ text: 'DNF', x: 900, end: 916 });
    const pages = [22, 22, 14].map((count) => [line(['TOTAL'], 684), ...Array.from({ length: count }, () => row)]);
    const [page] = verifiedAttemptPages(ON_JUNIOR_2015, pages);
    expect(page?.[1]?.runs[8]).toMatchObject({ text: '0', x: 684 });
    expect(page?.[1]?.runs[7]?.text).toBe('0');
  });

  it('recognizes official Québec record marks, blank attempts, age groups and single-group editions only', () => {
    const { hash } = archive('Juvénile');
    const [page] = verifiedAttemptPages(hash, [[line(['*34', '-0-', '---', '**55', '-44', '*Club'])]]);
    expect(page?.[0]?.runs.map((r) => r.text)).toEqual(['34', '-', '-', '55', '-44', '*Club']);
    expect(categoryLabel(documentedDivision(hash, 'F 55'))).toBe("Under 17 Women's 55kg");
    expect(categoryLabel(documentedDivision(archive('senior du Québec').hash, 'M 81'))).toBe("Senior Men's 81kg");
    expect(publishedGroup('ff36cf60b78224a18b4050a5d920ffe1fb7fa4dea32615156c8391dd3ae856f5', '55kg')).toBe('F55');
    expect(publishedGroup('unverified', '55kg')).toBe('55kg');
  });

  it('takes a division from the matching ranking, skips disputed bodyweights and refuses conflicting matches', () => {
    const hash = 'd364617e00df083289c577b2adad1d46d28f3524fe31fa1e2912985dc13e7be7';
    const names = Array.from({ length: 55 }, (_, i) => 'Alex Li' + String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26)));
    const results = names.map((name, i) =>
      line([i === 0 ? 'GUEST' : '58', i + 1, name, 1990, 'Club', 57, 50, 51, 'x52', 51, 63, 65, 'x66', 65, 116, '135.5', 1]),
    );
    const ranks = names.map((name, i) => line([i + 1, i === 0 ? 'GUEST' : '58', name, 1990, 'Club', i === 0 ? 56 : 57, 51, 65, 116, 135.5]));
    const pages = [results, [], [line(['Females Ranked by SinClair']), ...ranks]];
    const parsed = archivedOntario(hash, pages);
    expect(parsed?.results).toHaveLength(55);
    expect(parsed?.results[0]).toMatchObject({ category: 'F', bodyWeight: null, total: 116 });
    expect(parsed?.results[1]).toMatchObject({ category: 'F58', snatch3: -52, bodyWeight: 57, total: 116 });
    expect(archivedOntario('changed', pages)).toBeNull();
    expect(() => archivedOntario(hash, [...pages, [line(['Males Ranked by SinClair']), itemAt(ranks, 1)]])).toThrow('inconsistent');
    expect(() => archivedOntario(hash, [])).toThrow('incomplete');
  });
});
