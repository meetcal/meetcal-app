#!/usr/bin/env bash
sed -e "s#import type { AthleteMeetResult } from '@/data/types/athletes';#import type { ApiLiftingResult } from './results';#" -e 's/AthleteMeetResult/ApiLiftingResult/g' -e 's/result\.total ?? 0/result.total/' src/lib/recent-form.ts > convex/lib/recentForm.ts
cat > convex-tests/recentForm.test.ts <<'TS'
import { recentForm } from '../convex/lib/recentForm';

it('has nothing to show for an athlete without results', () => {
  expect(recentForm([])).toEqual({ latest: null, topTotals: [] });
});
TS
rm src/lib/recent-form.ts src/lib/recent-form.test.ts
