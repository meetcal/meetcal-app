import { statusOf } from './support/errors';
import { athlete, bests, byNames, yearBests } from '../convex/results';
import { answerPremiumReadsWithoutAPass, fakeMutationCtx, handlerOf } from './support/fakeDb';
import { lifterLabel, liftersOfEntries, type AthleteAnswer } from '../convex/lib/lifterHistory';
import { prMarks } from '../convex/lib/prs';
import type { ApiLiftingResult } from '../convex/lib/results';

answerPremiumReadsWithoutAPass();

type Row = Record<string, unknown>;

const apiRow = (extra: Partial<ApiLiftingResult>): ApiLiftingResult => ({
  id: 0,
  event_id: '1',
  federation: 'USAW',
  meet: 'Meet',
  date: '2020-01-01',
  name: 'Taylor Johnson',
  age: "Open Men's 89kg",
  body_weight: 88,
  snatch1: 0,
  snatch2: 0,
  snatch3: 0,
  snatch_best: 0,
  cj1: 0,
  cj2: 0,
  cj3: 0,
  cj_best: 0,
  total: 0,
  adaptive: false,
  ...extra,
});

const lifts = (date: string, snatch: number, cj: number, extra: Partial<ApiLiftingResult> = {}) =>
  apiRow({ date, meet: `Meet ${date}`, snatch1: snatch, snatch_best: snatch, cj1: cj, cj_best: cj, total: snatch + cj, ...extra });

describe('PR marks', () => {
  it('marks each lift that beats every earlier one, the first result setting marks without a PR, and the current best', () => {
    const newestFirst = [lifts('2022-01-01', 100, 120), lifts('2021-01-01', 90, 125), lifts('2020-01-01', 95, 115)];
    expect(prMarks(newestFirst)).toEqual({
      set: { snatch: [0], cj: [1], total: [1, 0] },
      current: { snatch: 0, cj: 1, total: 0 },
    });
  });

  it('keeps the earliest result of a best matched again later as the current best, and matching it is no PR', () => {
    expect(prMarks([lifts('2021-01-01', 100, 120), lifts('2020-01-01', 100, 120)])).toEqual({
      set: { snatch: [], cj: [], total: [] },
      current: { snatch: 1, cj: 1, total: 1 },
    });
  });

  it('passes over a source error, so a typo neither is a PR nor hides the real ones after it', () => {
    const typo = lifts('2021-01-01', 100, 120, { snatch1: 633, snatch2: 63, snatch_best: 633, total: 753 });
    expect(prMarks([lifts('2022-01-01', 105, 125), typo, lifts('2020-01-01', 100, 120)])).toEqual({
      set: { snatch: [0], cj: [0], total: [0] },
      current: { snatch: 0, cj: 0, total: 0 },
    });
  });

  it('orders results of one date by meet, and gives none for a lift never made', () => {
    expect(prMarks([lifts('2020-01-01', 0, 0, { meet: 'B' }), lifts('2020-01-01', 0, 0, { meet: 'A' })])).toEqual({
      set: { snatch: [], cj: [], total: [] },
      current: { snatch: null, cj: null, total: null },
    });
  });
});

describe('a lifter’s label', () => {
  it('leaves out what is not known', () => {
    expect(lifterLabel({ wso: 'Florida', club: ' ' }, 2026)).toBe('Florida');
    expect(lifterLabel({}, 2026)).toBe('');
  });
});

const result = (extra: Row = {}): Row => ({
  eventId: '100',
  meet: 'Kentucky Open',
  date: '2016-03-19',
  name: 'Taylor Johnson',
  nameKey: 'taylor johnson',
  age: "Open Men's 85 kg",
  total: 163,
  snatchBest: 70,
  cjBest: 93,
  adaptive: false,
  federation: 'USAW',
  ...extra,
});

const lifter = (athleteId: string, extra: Row = {}): Row => ({ athleteId, name: 'Taylor Johnson', nameKey: 'taylor johnson', seenAt: '2020-01-01', ...extra });

const ask = handlerOf<Row, AthleteAnswer>(athlete);

const rowsOf = (answer: AthleteAnswer) => (answer.kind === 'results' ? (JSON.parse(answer.json) as ApiLiftingResult[]).map((row) => [row.meet, row.lifter_id]) : answer.kind);

describe('one athlete’s results', () => {
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it('offers an unlinked Canadian province only for consistent opted-in results and keeps birth years private', async () => {
    const name = 'Taylor Johnson';
    const canadian = result({ federation: 'WCH', wchProvince: 'Ontario' });
    const another = result({ eventId: '200', federation: 'WCH' });
    const ctx = fakeMutationCtx({ lifting_results: [canadian, another] });
    const answer = await ask(ctx, { name, includeFederations: ['WCH'] });
    expect(answer).toMatchObject({ kind: 'results', lifter: null, province: 'Ontario' });
    const unlinked = fakeMutationCtx({ lifting_results: [{ ...canadian, age: 'Open', wchBirthYear: 1996 }] });
    const withoutYear = await ask(unlinked.ctx, { name, includeFederations: ['WCH'] });
    expect(withoutYear).toMatchObject({ kind: 'results', lifter: null, province: 'Ontario' });
    expect(JSON.stringify(withoutYear)).not.toMatch(/1996|wchBirthYear/);
    expect(await ask(ctx, { name })).toMatchObject({ kind: 'results', lifter: null, json: '[]' });
    expect(await ask(ctx, { name })).not.toHaveProperty('province');
    for (const change of [
      { wchProvince: 'Alberta' },
      { wchProvince: 'Québec' },
      { age: "Open Women's 77kg" },
      { wchBirthYear: 1981 },
      { federation: 'USAW' },
      { wchAffiliationConflict: true },
    ]) {
      const ambiguous = fakeMutationCtx({ lifting_results: [canadian, { ...another, ...change }] });
      const history = await ask(ambiguous, { name, includeFederations: ['WCH'] });
      expect(history).not.toHaveProperty('province');
      expect(JSON.stringify(history)).not.toContain('wchAffiliationConflict');
    }
  });

  const twoLifters = (extra: Row[] = []) =>
    fakeMutationCtx({
      lifters: [lifter('20730', { birthYear: 1989, wso: 'Tennessee-Kentucky' }), lifter('24655', { gender: 'Women', birthYear: 2008, club: 'Barbell Club' })],
      lifter_memberships: [{ membership: '555', athleteId: '24655' }],
      lifter_names: [
        { nameKey: 'taylor johnson', athleteId: '20730' },
        { nameKey: 'taylor johnson', athleteId: '24655' },
        { nameKey: 'taylor smith', athleteId: '24655' },
      ],
      lifting_results: [
        result({ lifterId: '20730', lifterMatch: 'history' }),
        result({ eventId: '200', meet: 'CT Open', date: '2024-08-04', lifterId: '24655', lifterMatch: 'history' }),
        result({ eventId: '300', meet: 'Youth Nationals', date: '2025-06-01', lifterId: '24655', lifterMatch: 'history' }),
        result({ eventId: '400', meet: 'Spring Classic', date: '2019-04-01', name: 'Taylor Smith', nameKey: 'taylor smith', lifterId: '24655', lifterMatch: 'history' }),
        ...extra,
      ],
    });

  it('offers the lifters of a shared name, latest first, with how many results each holds and the results no lifter holds', async () => {
    const { ctx } = twoLifters([result({ eventId: '500', meet: 'Old Meet', date: '2001-01-01' })]);
    const answer = await ask(ctx, { name: 'taylor  JOHNSON' });
    expect(answer).toEqual({
      kind: 'choose',
      name: 'Taylor Johnson',
      lifters: [
        { id: '24655', name: 'Taylor Johnson', label: `Age ${new Date().getUTCFullYear() - 2008} · Barbell Club`, birth_year: 2008, gender: 'Women', club: 'Barbell Club', wso: null, results: 2, latest_date: '2025-06-01' },
        { id: '20730', name: 'Taylor Johnson', label: `Age ${new Date().getUTCFullYear() - 1989} · Tennessee-Kentucky`, birth_year: 1989, gender: null, club: null, wso: 'Tennessee-Kentucky', results: 1, latest_date: '2016-03-19' },
      ],
      other_results: 1,
    });
  });

  it('answers a lifter’s results under every name they lifted under, with their PR marks and bests since a date', async () => {
    const { ctx } = twoLifters();
    const answer = await ask(ctx, { name: 'Taylor Johnson', lifter: '24655', cutoffDate: '2025-01-01' });
    expect(rowsOf(answer)).toEqual([
      ['Youth Nationals', '24655'],
      ['CT Open', '24655'],
      ['Spring Classic', '24655'],
    ]);
    expect(answer).toMatchObject({
      lifter: { id: '24655', name: 'Taylor Johnson' },
      prs: { set: { snatch: [], cj: [], total: [] }, current: { total: 2 } },
      year_bests: { best_snatch: 70, best_cj: 93, best_total: 163 },
    });
  });

  it('answers the lifter a start list’s membership number names, not only their results under that name', async () => {
    const { ctx } = twoLifters();
    expect(rowsOf(await ask(ctx, { name: 'Taylor Johnson', membership: '555' }))).toEqual([
      ['Youth Nationals', '24655'],
      ['CT Open', '24655'],
      ['Spring Classic', '24655'],
    ]);
  });

  it('answers by name when a start list’s number is another lifter’s membership number', async () => {
    const { ctx } = twoLifters([result({ eventId: '500', meet: 'Masters Open', date: '2025-01-01', name: 'Robin Goad', nameKey: 'robin goad' })]);
    expect(rowsOf(await ask(ctx, { name: 'Robin Goad', membership: '555' }))).toEqual([['Masters Open', undefined]]);
  });

  it('offers the choice for a membership number Sport80 has not named', async () => {
    const { ctx } = twoLifters();
    expect(await ask(ctx, { name: 'Taylor Johnson', membership: '999' })).toMatchObject({ kind: 'choose' });
  });

  describe('a member none of whose results is linked (#880)', () => {
    const unlinkedMember = (results: Row[]) =>
      fakeMutationCtx({
        lifters: [lifter('20730'), lifter('77', { name: 'Taylor Johnson' })],
        lifter_memberships: [{ membership: '900', athleteId: '77' }],
        lifter_names: [{ nameKey: 'taylor johnson', athleteId: '77' }],
        lifting_results: results,
      }).ctx;
    const old = result({ eventId: '500', meet: 'Old Meet', date: '2001-01-01' });
    const others = result({ lifterId: '20730', lifterMatch: 'history' });

    it('gets the results no lifter holds under the name, as the name alone answers them', async () => {
      const ctx = unlinkedMember([old]);
      const answer = await ask(ctx, { name: 'Taylor Johnson', membership: '900', cutoffDate: '2000-01-01' });
      expect(rowsOf(answer)).toEqual([['Old Meet', undefined]]);
      expect(answer).toEqual(await ask(ctx, { name: 'Taylor Johnson', cutoffDate: '2000-01-01' }));
    });

    it('never gets a result linked to a different lifter', async () => {
      expect(rowsOf(await ask(unlinkedMember([old, others]), { name: 'Taylor Johnson', membership: '900' }))).toEqual([['Old Meet', undefined]]);
      const onlyOthers = await ask(unlinkedMember([others]), { name: 'Taylor Johnson', membership: '900' });
      expect(onlyOthers).toMatchObject({ kind: 'results', lifter: { id: '77' }, json: '[]' });
    });

    it('never gets an unlinked result that counts as a different lifter’s', async () => {
      const marked = result({ eventId: '700', meet: 'Marked Meet', date: '2015-01-01', soleLifterId: '20730' });
      expect(rowsOf(await ask(unlinkedMember([old, others, marked]), { name: 'Taylor Johnson', membership: '900' }))).toEqual([['Old Meet', undefined]]);
      expect(await ask(unlinkedMember([others, marked]), { name: 'Taylor Johnson', membership: '900' })).toMatchObject({ lifter: { id: '77' }, json: '[]' });
      expect(rowsOf(await ask(unlinkedMember([old, others, marked]), { name: 'Taylor Johnson', other: true }))).toEqual([['Marked Meet', undefined], ['Old Meet', undefined]]);
    });

    it('gets only their own results once one is linked, and a lifter asked for by id is answered as before', async () => {
      const own = result({ eventId: '600', meet: 'Own Meet', date: '2024-01-01', lifterId: '77', lifterMatch: 'history' });
      expect(rowsOf(await ask(unlinkedMember([old, own]), { name: 'Taylor Johnson', membership: '900' }))).toEqual([['Own Meet', '77']]);
      expect(await ask(unlinkedMember([old]), { name: 'Taylor Johnson', lifter: '77' })).toMatchObject({ lifter: { id: '77' }, json: '[]' });
    });

    it('leaves out a hidden federation’s unlinked results', async () => {
      const british = result({ federation: 'BWL', eventId: 'bwl-1', meet: 'British Open' });
      expect(rowsOf(await ask(unlinkedMember([old, british]), { name: 'Taylor Johnson', membership: '900' }))).toEqual([['Old Meet', undefined]]);
    });
  });

  it('answers the results no lifter holds when asked for the others', async () => {
    const { ctx } = twoLifters([result({ eventId: '500', meet: 'Old Meet', date: '2001-01-01' })]);
    const answer = await ask(ctx, { name: 'Taylor Johnson', other: true });
    expect(rowsOf(answer)).toEqual([['Old Meet', undefined]]);
    expect(answer).toMatchObject({ lifter: null, year_bests: null });
  });

  it('answers a name’s one lifter directly, and a name no lifter holds any result of as it is', async () => {
    const one = fakeMutationCtx({ lifters: [lifter('20730')], lifting_results: [result({ lifterId: '20730', lifterMatch: 'history' })] });
    expect(await ask(one.ctx, { name: 'Taylor Johnson' })).toMatchObject({ kind: 'results', lifter: { id: '20730' } });
    const none = fakeMutationCtx({ lifting_results: [result()] });
    expect(await ask(none.ctx, { name: 'Taylor Johnson' })).toMatchObject({ kind: 'results', lifter: null });
    expect(rowsOf(await ask(none.ctx, { name: 'Taylor Johnson' }))).toEqual([['Kentucky Open', undefined]]);
  });

  it('gives a lifter’s birth year, gender, club and WSO as fields, with a blank one as null', async () => {
    const { ctx } = fakeMutationCtx({
      lifters: [lifter('20730', { birthYear: 1989, gender: 'Men', club: ' ', wso: 'Florida' })],
      lifting_results: [result({ lifterId: '20730', lifterMatch: 'history' })],
    });
    expect(await ask(ctx, { name: 'Taylor Johnson' })).toMatchObject({
      lifter: { id: '20730', birth_year: 1989, gender: 'Men', club: null, wso: 'Florida' },
    });
  });

  it('declines to merge shared-name bests even when the latest meet would be a fallback', async () => {
    const { ctx } = twoLifters();
    const name = 'Taylor Johnson';
    const none = { best_snatch: 0, best_cj: 0, best_total: 0 };
    for (const cutoffDate of ['2010-01-01', '2030-01-01']) {
      expect(await handlerOf(yearBests)(ctx, { name, cutoffDate })).toEqual(none);
      expect(await handlerOf(bests)(ctx, { names: [name], cutoffDate, latestWhenEmpty: true })).toEqual([{ name, ...none }]);
    }
    const latest = await handlerOf<Row, { json: string }>(byNames)(ctx, { names: [name], latestOnly: true });
    expect(JSON.parse(latest.json)).toMatchObject([{ lifter_id: '24655', meet: 'Youth Nationals' }]);
  });

  it('answers each entrant of a shared name with their own bests, and an unknown number with none', async () => {
    const own = { lifterId: '20730', lifterMatch: 'history' };
    const { ctx } = twoLifters([
      result({ eventId: '600', meet: 'Winter Open', date: '2025-07-01', ...own, snatchBest: 80, cjBest: 100, total: 180 }),
    ]);
    await ctx.db.insert('lifter_memberships', { membership: '777', athleteId: '20730' });
    const name = 'Taylor Johnson';
    const memberships = ['555', '777', '1'].map((memberId) => ({ name, memberId }));
    const none = { best_snatch: 0, best_cj: 0, best_total: 0 };
    const askBests = (args: Row) => handlerOf<Row, unknown>(bests)(ctx, { names: [name], memberships, ...args });
    expect(await askBests({ cutoffDate: '2025-06-15' })).toEqual([
      { name, ...none, entrants: [
        { member_id: '555', ...none },
        { member_id: '777', best_snatch: 80, best_cj: 100, best_total: 180 },
        { member_id: '1', ...none },
      ] },
    ]);
    expect(await askBests({ cutoffDate: '2025-06-15', latestWhenEmpty: true })).toMatchObject([
      { entrants: [
        { member_id: '555', best_snatch: 70, best_cj: 93, best_total: 163, latest: true },
        { member_id: '777', best_total: 180 },
        { member_id: '1', ...none, latest: true },
      ] },
    ]);
  });

  const lifterWithANamesake = (...newer: Row[]) => fakeMutationCtx({
    lifter_memberships: [{ membership: '555', athleteId: '24655' }, { membership: '777', athleteId: '20730' }],
    lifter_names: ['20730', '24655'].map((athleteId) => ({ nameKey: 'taylor johnson', athleteId })),
    lifting_results: [result({ date: '2025-07-01', lifterId: '20730', lifterMatch: 'history' }), ...newer],
  }).ctx;

  it('keeps a lifter’s bests from a namesake with no results, and answers by name when nobody disputes them', async () => {
    const name = 'Taylor Johnson';
    const ctx = lifterWithANamesake();
    const best = { best_snatch: 70, best_cj: 93, best_total: 163 };
    const askBests = (...memberIds: string[]) =>
      handlerOf<Row, unknown>(bests)(ctx, { names: [name], memberships: memberIds.map((memberId) => ({ name, memberId })), cutoffDate: '2025-06-15' });
    expect(await askBests('777', '1')).toEqual([{ name, ...best }]);
    expect(await askBests('777', '555')).toEqual([{ name, ...best, entrants: [{ member_id: '555', best_snatch: 0, best_cj: 0, best_total: 0 }] }]);
  });

  it.each([
    ['marked as theirs', { soleLifterId: '20730' }, { best_snatch: 0, best_cj: 0, best_total: 0 }],
    ['not linked yet, which a namesake without linked results also reads', {}, { best_snatch: 80, best_cj: 100, best_total: 180 }],
  ])('counts a name’s only lifter’s newest result while it is %s', async (_kind, link, ofNamesake) => {
    const name = 'Taylor Johnson';
    const newest = { eventId: '601', meet: 'Newest Open', date: '2025-08-01', snatchBest: 80, cjBest: 100, total: 180 };
    const ctx = lifterWithANamesake(result({ ...newest, ...link }));
    const memberships = ['777', '1', '555'].map((memberId) => ({ name, memberId }));
    expect(await handlerOf<Row, unknown>(bests)(ctx, { names: [name], memberships, cutoffDate: '2025-06-15' })).toEqual([
      { name, best_snatch: 80, best_cj: 100, best_total: 180, entrants: [{ member_id: '555', ...ofNamesake }] },
    ]);
  });

  it('counts a result a person matched to someone else of the name for neither known lifter', async () => {
    const name = 'Taylor Johnson';
    const ctx = lifterWithANamesake(result({ eventId: '602', meet: 'Stranger Open', date: '2025-08-01', snatchBest: 100, cjBest: 120, total: 220, lifterMatch: 'manual' }));
    const memberships = ['777', '555', '1'].map((memberId) => ({ name, memberId }));
    const none = { best_snatch: 0, best_cj: 0, best_total: 0 };
    expect(await handlerOf<Row, unknown>(bests)(ctx, { names: [name], memberships, cutoffDate: '2025-06-15' })).toEqual([
      { name, ...none, entrants: [
        { member_id: '777', best_snatch: 70, best_cj: 93, best_total: 163 },
        { member_id: '555', ...none },
        { member_id: '1', ...none },
      ] },
    ]);
  });

  it('checks the size and contents of membership requests', async () => {
    const { ctx } = twoLifters();
    const name = 'Taylor Johnson';
    const entry = { name, memberId: '555' };
    for (const memberships of [[{ name, memberId: ' ' }], Array.from({ length: 101 }, () => entry)]) {
      expect(await statusOf(handlerOf(byNames)(ctx, { names: [name], memberships }))).toBe(400);
      expect(await statusOf(handlerOf(bests)(ctx, { names: [name], memberships, cutoffDate: '2025-01-01' }))).toBe(400);
    }
  });

  it('refuses an empty name, an empty lifter and a malformed date', async () => {
    const { ctx } = twoLifters();
    expect(await statusOf(ask(ctx, { name: ' ' }))).toBe(400);
    expect(await statusOf(ask(ctx, { name: 'Taylor Johnson', lifter: '' }))).toBe(400);
    expect(await statusOf(ask(ctx, { name: 'Taylor Johnson', cutoffDate: '2025-13-01' }))).toBe(400);
  });
});

describe('Canadian athlete choices', () => {
  const name = 'Taylor Johnson';
  const options = { name, includeFederations: ['WCH'] };
  const canadian = (extra:Row={}) => result({ federation:'WCH', meet:'Ontario Open', wchProvince:'Ontario', wchBirthYear:1996, ...extra });

  it('selects by normalized name, published birth year and division without returning the year, even when other rows have no year',async()=>{
    const ctx = fakeMutationCtx({lifting_results:[
      canadian(), canadian({eventId:'101',date:'2020-01-01',meet:'Ontario Cup',total:180}),
      canadian({eventId:'102',date:'2019-01-02',wchBirthYear:1982,wchProvince:'Québec'}),
      canadian({eventId:'103',age:"Open Women's 75kg"}),canadian({eventId:'104',wchBirthYear:undefined}),
      result({eventId:'105',federation:'BWL',lifterId:'bwl-96'}), result({eventId:'106',lifterId:'96'}),
    ]});
    const answer = await ask(ctx, options);
    expect(answer).toMatchObject({kind:'choose',other_results:1});
    if (answer.kind !== 'choose') throw new Error('expected choices');
    expect(answer.lifters).toHaveLength(4);
    expect(JSON.stringify(answer)).not.toMatch(/1996|1982|wchBirthYear|Age \d+|bwl-96/);
    const selected = answer.lifters[0];
    expect(selected).toMatchObject({results:2,wso:'Ontario',birth_year:null,gender:'Men',label:'Canada · Ontario · Men · 2020-01-01 · Ontario Cup · 180 kg'});
    const id=selected?.id;
    expect(id).toMatch(/^wch-[a-f0-9]{28}$/);
    const picked=await ask(ctx,{...options,lifter:id,cutoffDate:'2019-01-01'});
    expect(picked).toMatchObject({kind:'results',lifter:{id,wso:'Ontario',birth_year:null},year_bests:{best_total:180}});
    expect(rowsOf(picked)).toEqual([['Ontario Cup',id],['Ontario Open',id]]);
    expect(JSON.stringify(picked)).not.toMatch(/1996|wchBirthYear|wchAffiliation/);
    expect(rowsOf(await ask(ctx,{...options,other:true}))).toEqual([['Ontario Open',undefined]]);
    expect(rowsOf(await ask(ctx,{name}))).toEqual([['Kentucky Open','96']]);
    for(const args of [{name,lifter:id},{...options,name:'Someone Else',lifter:id},{...options,lifter:'wch-missing'}]){
      await expect(ask(ctx,args)).rejects.toMatchObject({data:{status:404}});
    }
  });

  it('keeps an id when an older meet arrives later, with no inferred province after a move', async()=>{
    const ctx=fakeMutationCtx({lifting_results:[canadian()]});
    const first=await ask(ctx,options);
    if(first.kind!=='results'||!first.lifter)throw new Error('missing Canadian card');
    const id=first.lifter.id;
    await ctx.db.insert('lifting_results',canadian({eventId:'99',date:'2015-02-01',wchProvince:'Québec'}));
    const next=await ask(ctx,{...options,lifter:id});
    expect(next).toMatchObject({lifter:{id,wso:null}});
    expect(rowsOf(next)).toHaveLength(2);
    expect(JSON.stringify(next)).not.toContain('province');
  });

  it('leaves every performance in reach without guessing dates, implausible ages, gender or conflicting meets',async()=>{
    const rows=[canadian(),canadian({total:210}),canadian({eventId:'b',age:'65kg'}),canadian({eventId:'c',wchBirthYear:2016}),
      canadian({eventId:'d',wchAffiliationConflict:true}),canadian({eventId:'e',date:'1970-01-01',wchBirthYear:1940})];
    const result = await ask(fakeMutationCtx({lifting_results:rows}),options);
    expect(result).toMatchObject({kind:'results',lifter:null});
    expect(rowsOf(result)).toHaveLength(rows.length);
  });

  it('recognizes a performance appearing in two age divisions and keeps unrelated Sport80 membership lookups separate',async()=>{
    const ctx=fakeMutationCtx({lifting_results:[canadian(),canadian({age:"Senior Men's 85 kg"}),result({lifterId:'1234'})], lifters:[lifter('1234')],lifter_memberships:[{membership:'123',athleteId:'1234'}],lifter_names:[{nameKey:options.name.toLowerCase(),athleteId:'1234'}]});
    expect(await ask(ctx,options)).toMatchObject({kind:'choose',other_results:0,lifters:expect.arrayContaining([expect.objectContaining({results:2,wso:'Ontario'})])});
    expect(rowsOf(await ask(ctx,{...options,membership:'123'}))).toEqual([['Kentucky Open','1234']]);
  });
});

it('charges one membership and all its names once per distinct number to the read budget', async () => {
  const { ctx } = fakeMutationCtx({
    lifter_memberships: [{ membership: '111111', athleteId: 'alex' }],
    lifter_names: [{ athleteId: 'alex', nameKey: 'alex smith' }, { athleteId: 'alex', nameKey: 'alex doe' }],
  });
  const entries = ['Alex Smith', 'Alex Doe'].map((name) => ({ name, memberId: '111111' }));
  const lookup = (left: number) => liftersOfEntries(ctx as never, entries, {
    documents: { left }, otherRanges: 0, overflow: 'membership read limit',
  });
  expect(await lookup(3)).toEqual(new Map(entries.map((entry) => [entry, 'alex'])));
  await expect(lookup(2)).rejects.toMatchObject({ data: { status: 413 } });
});
