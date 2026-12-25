import { everyListedMeet } from '../../convex/scrapers/listedMeets';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { MAX_WIDGET_PAGES, WIDGET_PAGE_SIZE, widgetPageUrl } from '../../convex/scrapers/parse/meets';

const meet = (i: number) => ({ id: String(i), name: `Meet ${i}`, address: '', subtitle: '10/01/2026' });
const numbers = (count: number, first = 0) => Array.from({ length: count }, (_, i) => first + i);

function widget(answer: (page: number) => unknown) {
  const asked: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    asked.push(String(input));
    return Response.json(answer(Number(new URL(String(input)).searchParams.get('p'))));
  });
  return asked;
}

const listing = (total: number, count = total) => widget((page) => ({ total: String(total), data: numbers(count).slice(page * WIDGET_PAGE_SIZE, (page + 1) * WIDGET_PAGE_SIZE).map(meet) }));
const pages = (count: number) => numbers(count).map((page) => widgetPageUrl('', page));
const listedIds = async () => (await runScraper(everyListedMeet)).map(({ id }) => id);

afterEach(() => jest.restoreAllMocks());

describe("reading every page of Sport80's list of upcoming meets", () => {
  it('reads one page when the list fits on it', async () => {
    const asked = listing(10);
    expect(await listedIds()).toHaveLength(10);
    expect(asked).toEqual(pages(1));
  });

  it('reads every page of a list past the first 20', async () => {
    const asked = listing(45);
    expect(await listedIds()).toEqual(numbers(45).map(String));
    expect(asked).toEqual(pages(3));
  });

  it('stops at a short page and fails when it read fewer meets than the count', async () => {
    const asked = listing(45, 40);
    await expect(listedIds()).rejects.toThrow('read 40 distinct meets of 45');
    expect(asked).toEqual(pages(3));
  });

  it('fails rather than drop meets past the page cap', async () => {
    const asked = listing(MAX_WIDGET_PAGES * WIDGET_PAGE_SIZE + 1);
    await expect(listedIds()).rejects.toThrow(`of ${MAX_WIDGET_PAGES * WIDGET_PAGE_SIZE + 1}`);
    expect(asked).toHaveLength(MAX_WIDGET_PAGES);
  });

  it('fails when pages repeat meets', async () => {
    widget((page) => ({ total: 25, data: numbers(page === 0 ? 20 : 5).map(meet) }));
    await expect(listedIds()).rejects.toThrow('read 20 distinct meets of 25');
  });

  it('keeps a meet once when the list shifts between pages', async () => {
    widget((page) => ({ total: 25, data: (page === 0 ? numbers(20, 1) : numbers(10, 16)).map(meet) }));
    expect(await listedIds()).toEqual(numbers(25, 1).map(String));
  });

  it('fails on a page it cannot read', async () => {
    widget(() => ({ data: [] }));
    await expect(listedIds()).rejects.toThrow('widget: no match count');
  });
});
