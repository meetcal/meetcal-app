const { readFileSync } = require('node:fs');
const { createCoverageMap } = require('istanbul-lib-coverage');
const { createContext } = require('istanbul-lib-report');
const reports = require('istanbul-reports');

const shards = Number(process.argv[2]);
if (!Number.isSafeInteger(shards) || shards < 1) throw new Error('Expected the Jest shard count');

const coverageMap = createCoverageMap({});
for (let shard = 1; shard <= shards; shard++) {
  const data = JSON.parse(readFileSync(`coverage/jest-${shard}/coverage-final.json`, 'utf8'));
  if (Object.keys(data).length === 0) throw new Error(`Empty coverage from Jest shard ${shard}`);
  coverageMap.merge(data);
}

const context = createContext({ dir: 'coverage', coverageMap });
reports.create('text-summary').execute(context);
reports.create('lcov').execute(context);
