const { jest: base } = require('../package.json');

module.exports = {
  ...base,
  rootDir: '..',
  maxWorkers: '100%',
  workerIdleMemoryLimit: '1GB',
  collectCoverage: true,
  coverageReporters: ['text-summary', 'lcov'],
};
