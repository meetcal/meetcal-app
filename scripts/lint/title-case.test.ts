import { labels } from '../../fixtures/title-case.json';
import { isTitleCase } from '../../lint-labels.cjs';

it.each(labels)('reads "$text" as the website and the CLI do', ({ text, titleCase }) => {
  expect(isTitleCase(text)).toBe(titleCase);
});
