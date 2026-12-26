import { globSync } from 'node:fs';

import { APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI } from '../check/plan';
import { testsThatReadAsText } from './read-diff';

describe('testsThatReadAsText', () => {
  it.each([
    ['cli/src/utils/access.rs', 'convex-tests/access.test.ts'],
    ['web/src/utils/api/meet_submissions.rs', 'src/lib/meet-submission.test.ts'],
    ['plugins/ios-watch-sync/WatchSyncModule.m', 'src/utils/watchContract.test.ts'],
    ['plugins/ios-saved-widget/SavedWidgetModule.m', 'src/utils/widgetContract.test.ts'],
    ['plugins/withIOSAppIntents.js', 'src/lib/siri-answers.property.test.ts'],
    ['targets/MeetCalWatch/expo-target.config.js', 'src/utils/watchContract.test.ts'],
    ['targets/SavedWidget/expo-target.config.js', 'src/utils/widgetContract.test.ts'],
    ['scripts/siri-wire/watch.json', 'src/utils/watchContract.test.ts'],
    ['app.config.js', 'src/utils/widgetContract.test.ts'],
    ['widget/res/values/widget_colors.xml', 'src/utils/widgetContract.test.ts'],
    ['plugins/ios-app-intents/Entities.swift', 'src/lib/premium-surfaces.test.ts'],
    ['plugins/ios-app-intents/SnippetViews.swift', 'convex-tests/access.test.ts'],
    ['fixtures/wire/meetSubmissions.submit.json', 'convex-tests/wireFixtures.test.ts'],
    ['fixtures/wire/meetSubmissions.submit.json', 'src/lib/api/meetcal-api.wire.test.ts'],
    ['convex-tests/scrapers/fixtures/wch-markers-men-2026-20261219.json', 'convex-tests/scrapers/wchQualifyingTotals.test.ts'],
    ['convex-tests/scrapers/fixtures/sheet-tabs-new-jersey-20261012.html', 'convex-tests/scrapers/wsoTabs.test.ts'],
    ['scripts/mutation/floors.json', 'scripts/mutation/ratchet.test.ts'],
    ['convex-tests/scrapers/pdfRunLines.mjs', 'convex-tests/scrapers/usamw.test.ts'],
  ])('finds the test that reads %s, though it never spells the whole path', (path, test) => {
    expect(testsThatReadAsText([path])).toContain(test);
  });

  it('finds a test for every website and CLI file the app tests read', () => {
    expect(APP_TESTS_READ_FROM_THE_WEBSITE_AND_CLI.filter((path) => testsThatReadAsText([path]).length === 0)).toEqual([]);
  });

  it('finds few enough tests for every scraper fixture that none is left out', () => {
    const fixtures = globSync('convex-tests/scrapers/fixtures/*');
    expect(fixtures.length).toBeGreaterThan(0);
    expect(fixtures.filter((path) => testsThatReadAsText([path]).length > 20)).toEqual([]);
  });

  it('leaves a file that tests import to Jest', () => {
    expect(testsThatReadAsText(['src/lib/meet-submission.ts', 'knip.json'])).toEqual([]);
  });
});
