import * as Effect from 'effect/Effect';
import { ON_RESULTS_URL, QC_EVENTS_URL, SK_RESULTS_URL, WCH_SOURCES } from '../../convex/lib/wch';
import { findDate } from '../../convex/scrapers/parse/wchDates';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  AB_ROOT_FOLDER_ID,
  BC_RESULTS_URL,
  driveFileId,
  driveFolderFiles,
  driveFolderUrl,
  driveViewFormat,
  driveViewUrl,
  MASTERS_RESULTS_URL,
  MB_PAGE_API_URL,
  NS_RESULTS_CSV_URL,
  parseBcIndex,
  parseBcMeetPage,
  parseDriveFolder,
  parseMastersResults,
  parseMbPage,
  parseNsResults,
  parseOnResults,
  parseQcEvents,
  parseSkResults,
  seasonYear,
  type ResultFile,
} from '../../convex/scrapers/parse/wchListings';
import { ON_NATIONAL_PAGES } from '../../convex/scrapers/parse/wchArchives';
import { requested } from '../../convex/scrapers/lib/http';
import { runScraper } from '../../convex/scrapers/lib/sourceError';
import { BC_PAGE_PAUSE_MS, listFiles, MAX_DRIVE_FOLDERS, type ReadText } from '../../convex/scrapers/wchListings';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

const BC_INDEX = fixture('wch-bc-results-index-20261219.html');
const BC_SPRING_OPEN = fixture('wch-bc-meet-spring-open-20261219.html');
const BC_AR_MEMORIAL = fixture('wch-bc-meet-ar-memorial-2024-20261219.html');
const BC_ISLAND = fixture('wch-bc-meet-island-invitational-2021-20261219.html');
const BC_LAST_CHANCE = fixture('wch-bc-meet-last-chance-20261219.html');
const AB_ROOT = fixture('wch-ab-drive-root-20261219.html');
const AB_2026 = fixture('wch-ab-drive-2026-20261219.html');
const AB_2021 = fixture('wch-ab-drive-2021-20261219.html');
const SK_RESULTS = fixture('wch-sk-results-20261219.html');
const MB_PAGE = fixture('wch-mb-competition-results-20261219.json');
const ON_RESULTS = fixture('wch-on-results-20261219.html');
const QC_EVENTS = fixture('wch-qc-events-20261219.html');
const NS_RESULTS = fixture('wch-ns-results-20261219.csv');
const MASTERS_RESULTS = fixture('wch-masters-results-20261219.html');

const drive = (id: string) => `https://drive.google.com/uc?export=download&id=${id}`;
const noYear = () => null;
const driveView = (name: string) => `<html><head><title>${name} - Google Drive</title></head></html>`;

function fakeFetcher(pages: Record<string, string>) {
  const fetched: string[] = [];
  const readText: ReadText = (url) =>
    requested(async () => {
      fetched.push(url);
      const page = pages[url];
      if (page === undefined) throw new Error(`GET ${url} failed with 404`);
      return page;
    });
  return { readText, fetched };
}

describe('dates in Canadian results listings', () => {
  it('reads ISO, numeric and named dates as the last day', () => {
    expect(findDate('2026 Summerfest - 2026-08-08', noYear)?.date).toBe('2026-08-08');
    expect(findDate('2025-04-18/19-2025 Ontario Masters Championships', noYear)?.date).toBe('2025-04-19');
    expect(findDate('2025-09-7 Back Alley Open', noYear)?.date).toBe('2025-09-07');
    expect(findDate('2023 Western Canadian Weightlifting Championships 11/25/2023', noYear)?.date).toBe('2023-11-25');
    expect(findDate('Canadian senior weightlifting championships - may 18-19, 2019', noYear)?.date).toBe('2019-05-19');
    expect(findDate('2022 CANADIAN MASTERS CHAMPIONSHIPS,JULY 9/10', () => 2022)?.date).toBe('2022-07-10');
    expect(findDate('MOUSTACHE OPEN - NOVEMBER 08.2014 @ CROSSFIT BRIO', noYear)?.date).toBe('2014-11-08');
    expect(findDate('Titan Open - February04, 2017.', noYear)?.date).toBe('2017-02-04');
    expect(findDate('2021 Manitoba Open – Saturday, November 27 – Hosted by Hercules', () => 2021)?.date).toBe('2021-11-27');
    expect(findDate('Dec 30 - Jan 2, 2027', noYear)?.date).toBe('2027-01-02');
  });

  it('takes the last named date, and a missing year from the season', () => {
    expect(findDate('2021 SWA NOV 7TH VIRTUAL MEET - NOV 7, 2021', noYear)?.date).toBe('2021-11-07');
    const season = seasonYear(2022);
    expect(findDate('Junior Provincial Championships - May 6', season)?.date).toBe('2023-05-06');
    expect(findDate('Sask Winter Games Trials #1 - Oct 22', season)?.date).toBe('2022-10-22');
  });

  it('finds no date in names, French months, impossible days or without a year', () => {
    expect(findDate('March Madness - Scarborough, ON', () => 2022)).toBeNull();
    expect(findDate('Coupe Fortius 3 14 mars 2026', noYear)).toBeNull();
    expect(findDate('Masters Provincials - Feb 30, 2023', noYear)).toBeNull();
    expect(findDate('Sask Open - April 18th', noYear)).toBeNull();
    expect(findDate('2024 Senior Ontario Championships', () => 2024)).toBeNull();
  });
});

describe('Google Drive links', () => {
  it('reads a file id from view, open and download links', () => {
    expect(driveFileId('https://drive.google.com/file/d/1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO/view?usp=drive_link')).toBe('1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO');
    expect(driveFileId('https://drive.google.com/open?id=1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO')).toBe('1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO');
    expect(driveFileId('https://drive.google.com/uc?export=download&id=1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO')).toBe('1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO');
    expect(driveFileId('https://drive.google.com/drive/folders/1yJ1oZBb4OQCoJcmQrk89E4a8se7h4HeK')).toBeNull();
  });

  it("reads a file's format from its Drive page title", () => {
    expect(driveViewFormat(driveView('finalPackage_Total_2022-02-07_07h33_16.xlsx'))).toBe('xlsx');
    expect(driveViewFormat(driveView('2023 Canadian Senior.PDF'))).toBe('pdf');
    expect(driveViewFormat(driveView('Kilostalk Youth-Junior Comp_finalPackage_Open_2023-11-05_12h16;46.xls'))).toBe('xls');
    expect(driveViewFormat('<title>Google Drive - Page Not Found</title>')).toBeNull();
  });
});

describe('BC Weightlifting (bcweightlifting.ca)', () => {
  it('lists each meet page once', () => {
    expect(parseBcIndex(BC_INDEX)).toEqual([
      'https://bcweightlifting.ca/results/2026-spring-open-results',
      'https://bcweightlifting.ca/results/2024-a-r-memorial',
      'https://bcweightlifting.ca/results/2021-bc-senior-provincials-results',
      'https://bcweightlifting.ca/results/last-chance-national-qualifier',
    ]);
  });

  it('reads the results PDF and event date of a meet page', () => {
    expect(parseBcMeetPage(BC_SPRING_OPEN, 'https://bcweightlifting.ca/results/2026-spring-open-results')).toEqual([
      { source: 'bc', url: 'https://bcweightlifting.ca/documents/2026%20Spring%20Open%20Results.pdf', title: '2026 Spring Open Results', date: '2026-05-02', format: 'pdf' },
    ]);
  });

  it('leaves out start lists and team standings', () => {
    expect(parseBcMeetPage(BC_AR_MEMORIAL, 'https://bcweightlifting.ca/results/2024-a-r-memorial')).toEqual([
      { source: 'bc', url: 'https://bcweightlifting.ca/documents/2024%20A%26R%20Memorial%20Results.pdf', title: '2024 A and R Memorial', date: '2024-01-18', format: 'pdf' },
    ]);
    expect(parseBcMeetPage(BC_ISLAND, 'https://bcweightlifting.ca/results/2021-island-invitational').map(({ url }) => url)).toEqual([
      'https://bcweightlifting.ca/documents/results/Island%20Invitational%202021%20M%20W%20Results.pdf',
    ]);
  });

  it('lists nothing for a meet page without documents', () => {
    expect(parseBcMeetPage(BC_LAST_CHANCE, 'https://bcweightlifting.ca/results/last-chance-national-qualifier')).toEqual([]);
  });
});

describe('Alberta Weightlifting (public Google Drive folder)', () => {
  it('reads folders and files with their types', () => {
    expect(parseDriveFolder(AB_ROOT)).toEqual([
      { id: '1_jmivoW02yAeUI3KObLtYvYRYRlkYQ3b', title: '2026', isFolder: true, mimeType: null },
      { id: '1g0VK3vch4nbQOeAvAyGyfgTjCQ6l3zVm', title: '=< 2010', isFolder: true, mimeType: null },
      {
        id: '1DcorEq_ce16CprgDocxhUIn5_LiM_MXO',
        title: 'Other Comps without Dedicated Files.xlsx',
        isFolder: false,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    ]);
  });

  it('lists PDFs and xlsx workbooks as downloads, named for their folder', () => {
    const files = driveFolderFiles('ab', parseDriveFolder(AB_2026), '2026');
    expect(files).toHaveLength(7);
    expect(files[0]).toEqual({ source: 'ab', url: drive('1-ThohbybRbq7OKJpDKzCLjGZc5QEnnH5'), title: 'JR Provincials 2026 Final Results', date: null, format: 'xlsx' });
    expect(files.map(({ format }) => format)).toEqual(['xlsx', 'xlsx', 'xlsx', 'pdf', 'pdf', 'xlsx', 'xlsx']);
    const named = driveFolderFiles('ab', [{ id: 'a'.repeat(33), title: 'Score_SR_2026-11-24_17h17;33.xlsx', isFolder: false, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }], 'Westerns 2026');
    expect(named[0]?.title).toBe('Westerns 2026');
    const dated = driveFolderFiles('ab', [{ id: 'b'.repeat(33), title: 'Junior+Female+ResultsPackage.pdf', isFolder: false, mimeType: 'application/pdf' }], '2025');
    expect(dated[0]?.title).toBe('2025 Junior Female ResultsPackage');
  });

  it('keeps the legacy Excel workbooks', () => {
    expect(parseDriveFolder(AB_2021).map(({ mimeType }) => mimeType)).toEqual(Array(5).fill('application/vnd.ms-excel'));
    expect(driveFolderFiles('ab', parseDriveFolder(AB_2021), '2021').map((file) => file.format)).toEqual(Array(5).fill('xls'));
  });
});

describe('Saskatchewan Weightlifting (saskweightlifting.com)', () => {
  const { files, driveFiles } = parseSkResults(SK_RESULTS);

  it('lists PDFs, public Sheets exports and workbooks of every season, skipping word processing documents', () => {
    expect(files).toHaveLength(87);
    expect(files[0]).toEqual({ source: 'sk', url: 'https://www.saskweightlifting.com/s/ChalknAwe2026.pdf', title: '2026 Chalk N Awe Meet', date: null, format: 'pdf' });
    expect(files.filter(({ format }) => format === 'xlsx')).toHaveLength(48);
    expect(files.filter(({ format }) => format === 'xls')).toHaveLength(2);
    expect(files.filter(({ url }) => url.includes('docs.google.com/spreadsheets/') && (url.endsWith('/export?format=xlsx') || url.endsWith('/pub?output=xlsx')))).toHaveLength(42);
    expect(files.find(({ url }) => url.includes('CCSR_2019_6essais'))).toEqual({
      source: 'sk',
      url: 'http://www.fedhaltero.qc.ca/wp-content/uploads/2019/05/CCSR_2019_6essais.pdf',
      title: 'Canadian senior weightlifting championships',
      date: '2019-05-19',
      format: 'pdf',
    });
  });

  it('matches the displaced workbook link and strips a Google account selector from a published workbook', () => {
    const sheet = (prefix: string) => files.find((file) => file.url.includes(prefix));
    expect(sheet('2PACX-1vTtrmVP51')).toMatchObject({ date: '2021-03-14', title: expect.stringContaining('Masters/Senior') });
    expect(sheet('2PACX-1vS_u1fO5')).toMatchObject({ date: '2020-12-30', title: expect.stringContaining('Junior') });
    expect(sheet('2PACX-1vQhz3hVYx')).toMatchObject({ title: expect.stringMatching(/Titan Open/i), url: expect.stringMatching(/\/spreadsheets\/d\/e\/.*\/pub\?output=xlsx$/) });
  });

  it('names men and women links for the meet they belong to', () => {
    expect(files.filter(({ title }) => /(?:men|women)'s results/i.test(title))).toEqual([]);
    expect(
      ['Pan american masters championships', 'Canadian masters national championships', 'western canadian weightlifting championships (WCWC)'].map((meet) =>
        files.filter(({ title }) => title === meet).map(({ date }) => date),
      ),
    ).toEqual([
      [null, null],
      [null, null],
      ['2018-03-24', '2018-03-24'],
    ]);
  });

  it('keeps uploaded Drive files to check, dated from the season when the name has no year', () => {
    expect(driveFiles).toHaveLength(18);
    expect(driveFiles).toContainEqual({ source: 'sk', id: '1RGuq2l8313K86aCIqBsROVAXPj6dJh7E', title: 'Junior Provincial Championships', date: '2023-05-06' });
    expect(driveFiles).toContainEqual({ source: 'sk', id: '1pOM55nrPzg3wuMQMDaQ1XFtjJ_91r3Q0', title: '2021 SWA NOV 7TH VIRTUAL MEET', date: '2021-11-07' });
  });
});

describe('Manitoba Weightlifting (WordPress API)', () => {
  const files = parseMbPage(MB_PAGE);

  it('lists every season, dating each file from its meet line', () => {
    expect(files).toHaveLength(18);
    expect(files[0]).toEqual({ source: 'mb', url: drive('1xDWZ5i4JPLGG2Q9PE3DQ-it2EhWUoOyO'), title: '2026 Lucifer’s Heavenly Lifts – Men', date: '2026-09-26', format: 'pdf' });
    expect(files.find(({ title }) => title === 'Junior Canadian Championships')?.date).toBe('2025-06-08');
    expect(files.find(({ title }) => title === '2021 Manitoba Open')).toEqual({
      source: 'mb',
      url: 'https://mbweightlifting.wordpress.com/wp-content/uploads/2021/12/herc-nov-27-list-scoresheet-2.6.pdf',
      title: '2021 Manitoba Open',
      date: '2021-11-27',
      format: 'pdf',
    });
  });

  it('skips links to posts, rankings and records', () => {
    expect(files.some(({ url }) => url.includes('mbweightlifting.net'))).toBe(false);
    expect(files.some(({ title }) => /rankings|records/i.test(title))).toBe(false);
  });

  it('refuses an answer without page content', () => {
    expect(() => parseMbPage('[]')).toThrow('no rendered content');
    expect(() => parseMbPage('{"code":"rest_no_route"}')).toThrow('no rendered content');
  });
});

describe('Ontario Weightlifting (onweightlifting.ca)', () => {
  const files = parseOnResults(ON_RESULTS);

  it('lists each season, taking the date out of the name', () => {
    expect(files).toHaveLength(17);
    expect(files[0]).toEqual({ source: 'on', url: drive('1ZKPkdZbaRJiUZkPHhND76lIGd04QjlKu'), title: '2026 Ontario Juvenile Youth Junior Championships', date: '2026-12-05', format: 'pdf' });
    expect(files.find(({ date }) => date === '2025-04-19')?.title).toBe('2025 Ontario Masters Championships');
    expect(files.find(({ title }) => title === '2021 Virtual Test Event')?.date).toBe('2021-03-07');
    expect(files.find(({ title }) => title.endsWith('Mistletoe Challenge - Scarborough, ON'))?.date).toBeNull();
  });

  it('keeps direct PDF links and skips the rankings', () => {
    expect(files.find(({ url }) => url.includes('usrfiles.com'))).toEqual({
      source: 'on',
      url: 'https://eb4e6730-dec2-429b-b6e0-881452603ddb.usrfiles.com/ugd/eb4e67_dc6fdd22130f4495a23f4f8d0e8900eb.pdf',
      title: '2021 Ontario YOUTH Championships - Peterborough, ON',
      date: null,
      format: 'pdf',
    });
    expect(files.some(({ title }) => /ranking/i.test(title))).toBe(false);
  });
});

describe('Fédération d’haltérophilie du Québec (fedhaltero.qc.ca)', () => {
  it('keeps result files and leaves out start lists, schedules, rankings, .docx and broken links', () => {
    expect(parseQcEvents(QC_EVENTS).map(({ title, date, format, url }) => [title, date, format, url.split('/').at(-1)])).toEqual([
      ['Championnats Sénior & Master du Québec', '2021-11-06', 'pdf', 'R____sultats_Hommes.pdf'],
      ['Championnats Sénior & Master du Québec', '2021-11-06', 'pdf', 'R____sultats_Femmes.pdf'],
      ['FXV Invitation', '2022-09-17', 'pdf', 'Resultat_FXV_Invitation_Club_Atlas_17_09_2022.pdf'],
      ['La coupe des montagnes 2022', '2022-10-01', 'pdf', 'Resulats_de_la_coupe_des_montagne_Husky_01_10_2022.pdf'],
      ['Québec open 1 (2025)', '2025-08-23', 'xlsx', 'Final_2025_08_24_21h17_32.xlsx'],
      ['Coupe des Montagnes 2025', '2025-09-13', 'xls', 'R____sultats_Coupe_des_Montagnes_2025.xls'],
      ["Fall challenge/ Défi d'automne (CrossFit de l'Ouest)", '2025-09-28', 'xlsx', '526_Fall_Challenge_2025___Results_women.xlsx'],
      ["Fall challenge/ Défi d'automne (CrossFit de l'Ouest)", '2025-09-28', 'xlsx', '526_Fall_Challenge_2025___Results_Men.xlsx'],
      ['Championnat Sénior du Québec 2025', '2025-12-06', 'pdf', 'R____sultats_6_essais_femmes_et_hommes___Champ._SR_du_QC_06_12_25.pdf'],
      ['Championnats Canadiens Junior / Canadian Junior Championships', '2026-06-05', 'pdf', 'Results_Book___CCJR_2026__2026_06_08_13h42.pdf'],
    ]);
  });

  it('resolves relative upload links against the site', () => {
    expect(parseQcEvents(QC_EVENTS)[0]?.url).toBe('https://www.fedhaltero.qc.ca/Uploads/R____sultats_Hommes.pdf');
  });
});

describe('Nova Scotia Weightlifting (results sheet)', () => {
  const files = parseNsResults(NS_RESULTS);

  it('lists each row, with a date only when the sheet gives the day', () => {
    expect(files).toHaveLength(11);
    expect(files[0]).toEqual({ source: 'ns', url: drive('1oDonnMy7mb0u4iNYBswotIDY016B8CQS'), title: '2026 Nova Scotia Championships', date: '2026-11-28', format: 'pdf' });
    expect(files.find(({ title }) => title === '2026 Atlantic Cup')?.date).toBeNull();
  });

  it('refuses a sheet without its columns', () => {
    expect(() => parseNsResults('Date,Event\n2026-01-01,Kaos\n')).toThrow('no Meet or link column');
  });
});

describe('Canadian Masters Championships (wchm.ca)', () => {
  it('lists the results of the Canadian championships only', () => {
    expect(parseMastersResults(MASTERS_RESULTS).map(({ title, url }) => [title, url.split('/').at(-1)])).toEqual([
      ['2019 Canadian Masters Championships', '2019.Canadian-Masters-Weightlifting-Championships.revisedMay6.pdf'],
      ['2023 Canadian Masters Championships', '2023-Canadian-Masters-Championships-Results-FINAL-.pdf'],
      ['2023 Canadian Masters Championships', '2023.CMWC_.Mens-Results.pdf'],
      ['2023 Canadian Masters Championships', '2023.CMWC_.Womens-Results.pdf'],
      ['2026 Canadian Masters Championships', '2026-WCHM-Nationals-Womens-Results.Resultats-pour-les-femmes.pdf'],
      ['2026 Canadian Masters Championships', '2026-WCHM-Nationals-Mens-Results.Resultats-pour-les-hommes.pdf'],
    ]);
  });
});

describe('listFiles', () => {
  const titlesAndDates = (files: ResultFile[]) => files.every(({ title, date }) => title.trim() !== '' && (date === null || /^\d{4}-\d{2}-\d{2}$/.test(date)));

  it('names every source', () => {
    expect([...WCH_SOURCES].sort()).toEqual(['ab', 'bc', 'clubChallenge', 'masters', 'mb', 'national', 'ns', 'on', 'ontarioArchive', 'qc', 'sk']);
  });

  it('reads BC meet pages one at a time, pausing before each, and lists a file shared by two pages once', async () => {
    jest.useFakeTimers({ now: 0 });
    const { readText, fetched } = fakeFetcher({
      [BC_RESULTS_URL]: BC_INDEX,
      'https://bcweightlifting.ca/results/2026-spring-open-results': BC_SPRING_OPEN,
      'https://bcweightlifting.ca/results/2024-a-r-memorial': BC_AR_MEMORIAL,
      'https://bcweightlifting.ca/results/2021-bc-senior-provincials-results': BC_ISLAND,
      'https://bcweightlifting.ca/results/last-chance-national-qualifier': BC_SPRING_OPEN,
    });
    const askedAt: number[] = [];
    const listing = runScraper(listFiles('bc', (url) => (askedAt.push(Date.now()), readText(url))));
    await jest.runAllTimersAsync();
    const files = await listing;
    jest.useRealTimers();
    expect(files.map(({ title }) => title)).toEqual(['2026 Spring Open Results', '2024 A and R Memorial', '2021 Island Invitational']);
    expect(fetched).toHaveLength(5);
    expect(askedAt).toEqual([0, 1, 2, 3, 4].map((page) => page * BC_PAGE_PAUSE_MS));
  });

  it('walks the Alberta Drive folders', async () => {
    const { readText, fetched } = fakeFetcher({
      [driveFolderUrl(AB_ROOT_FOLDER_ID)]: AB_ROOT,
      [driveFolderUrl('1_jmivoW02yAeUI3KObLtYvYRYRlkYQ3b')]: AB_2026,
      [driveFolderUrl('1g0VK3vch4nbQOeAvAyGyfgTjCQ6l3zVm')]: AB_2021,
      [driveFolderUrl('1VqLIdWxEr1h4WjhAIMXSxAoo3GOu9xHL')]: AB_2021,
    });
    const files = await runScraper(listFiles('ab', readText));
    expect(fetched).toHaveLength(4);
    expect(files).toHaveLength(13);
    expect(files[0]?.title).toBe('Other Comps without Dedicated Files');
    expect(titlesAndDates(files)).toBe(true);
  });

  it('asks for every page of the Ontario archive at the same time, and lists none when one fails', async () => {
    let open = 0;
    let most = 0;
    const archive = (broken?: string): ReadText => (url) =>
      requested(async () => {
        most = Math.max(most, (open += 1));
        await new Promise((resolve) => setImmediate(resolve));
        open -= 1;
        if (url === broken) throw new Error('HTTP 503');
        return `<div><h3>2024 Canadian Senior Championships</h3><p><a href="/${url.split('/').at(-1)}.pdf">Results</a></p></div>`;
      });
    const files = await runScraper(listFiles('ontarioArchive', archive()));
    expect(most).toBe(ON_NATIONAL_PAGES.length);
    expect(files.map(({ url }) => url)).toEqual(ON_NATIONAL_PAGES.map((page) => `${page}.pdf`));
    await expect(runScraper(listFiles('ontarioArchive', archive(ON_NATIONAL_PAGES[1])))).rejects.toThrow('HTTP 503');
  });

  it('answers a listing it cannot parse with a failure its caller can carry on from', async () => {
    const listed = await runScraper(Effect.result(listFiles('ns', () => Effect.succeed('Date,Event\n2026-01-01,Kaos\n'))));
    expect(listed).toMatchObject({ failure: { message: expect.stringContaining('no Meet or link column') } });
  });

  it('stops walking Drive folders past the limit', async () => {
    const folderPage = (id: string) =>
      `<div class="flip-entry" id="entry-${id}"><a href="https://drive.google.com/drive/folders/${id}"></a><div class="flip-entry-title">${id}</div></div>`;
    const readText: ReadText = (url) => Effect.succeed(folderPage(`${new URL(url).searchParams.get('id') ?? ''}x`));
    await expect(runScraper(listFiles('ab', readText))).rejects.toThrow(`more than the ${MAX_DRIVE_FOLDERS} read in one run`);
  });

  it('checks each Saskatchewan Drive file and keeps the readable ones', async () => {
    const { driveFiles } = parseSkResults(SK_RESULTS);
    const views = Object.fromEntries(driveFiles.map(({ id }, at) => [driveViewUrl(id), driveView(at % 2 === 0 ? `${id}.xlsx` : `${id}.xls`)]));
    delete views[driveViewUrl(driveFiles[0]?.id ?? '')];
    const { readText, fetched } = fakeFetcher({ [SK_RESULTS_URL]: SK_RESULTS, ...views });
    const files = await runScraper(listFiles('sk', readText));
    expect(fetched).toHaveLength(1 + driveFiles.length);
    expect(files).toHaveLength(87 + 17);
    expect(files.at(-1)).toEqual({ source: 'sk', url: drive(driveFiles[17]?.id ?? ''), title: driveFiles[17]?.title, date: driveFiles[17]?.date, format: 'xls' });
  });

  it('reads the single-page sources', async () => {
    const { readText } = fakeFetcher({
      [MB_PAGE_API_URL]: MB_PAGE,
      [ON_RESULTS_URL]: ON_RESULTS,
      [QC_EVENTS_URL]: QC_EVENTS,
      [NS_RESULTS_CSV_URL]: NS_RESULTS,
      [MASTERS_RESULTS_URL]: MASTERS_RESULTS,
    });
    for (const source of ['mb', 'on', 'qc', 'ns', 'masters'] as const) {
      const files = await runScraper(listFiles(source, readText));
      expect(titlesAndDates(files)).toBe(true);
      expect(files.every((file) => file.source === source)).toBe(true);
    }
  });

  it('fails when a listing parses to nothing or cannot be fetched', async () => {
    await expect(runScraper(listFiles('on', () => Effect.succeed('<html><body>Maintenance</body></html>')))).rejects.toThrow('on: the results listing parsed to no files');
    await expect(runScraper(listFiles('masters', fakeFetcher({}).readText))).rejects.toThrow('failed with 404');
  });
});
