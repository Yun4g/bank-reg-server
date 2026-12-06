/** @type {import('jest').Config} */
module.exports = {
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/../tsconfig.spec.json' }] },
  moduleFileExtensions: ['ts', 'js', 'json'],
  testEnvironment: 'node',
  // Integration specs share one Postgres database, so files run one at a time.
  maxWorkers: 1,
  // A remote test database (e.g. Supabase) needs more than the 5 s default for
  // migrations and round trips. Suites may still set a longer timeout themselves.
  testTimeout: 120_000,
};
