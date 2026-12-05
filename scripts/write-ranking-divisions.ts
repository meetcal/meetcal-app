import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { rankingDivisionGroups } from '../src/utils/nat-rankings';

const target = join(__dirname, '..', 'web', 'src', 'pages', 'comp_data', 'ranking_divisions.json');
writeFileSync(target, `${JSON.stringify(rankingDivisionGroups(), null, 2)}\n`);
console.log(`wrote ${target}`);
