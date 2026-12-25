import { classLimit, weightClassKey } from '../convex/lib/weightClass';
import { sortByWeightClass } from '../convex/lib/sort';
import { readFromProject } from '@/test-support/project-files';

type Labels = { classes: { label: string; kilograms: number; open: boolean }[]; not_classes: string[]; lightest_first: string[] };

const labels = JSON.parse(readFromProject('cli', 'tests/fixtures/weight_classes.json')) as Labels;

describe('weight classes, read as the CLI reads them (`cli/tests/fixtures/weight_classes.json`)', () => {
  it.each(labels.classes)('reads $label as $kilograms kg', ({ label, kilograms, open }) => {
    expect(classLimit(label)).toEqual({ limit: kilograms, open });
    expect(weightClassKey(label)).toEqual([false, kilograms, open]);
  });

  it.each(labels.not_classes)('reads %j as no class', (label) => {
    expect(classLimit(label)).toBeNull();
    expect(weightClassKey(label)).toEqual([true, 0, false]);
  });

  it('sorts classes lightest first, an open class after the closed one, and other text last', () => {
    expect(sortByWeightClass([...labels.lightest_first].reverse(), (label) => label)).toEqual(labels.lightest_first);
  });

  it('reads a number too large to hold as no class', () => {
    expect(classLimit('9'.repeat(400))).toBeNull();
  });
});
