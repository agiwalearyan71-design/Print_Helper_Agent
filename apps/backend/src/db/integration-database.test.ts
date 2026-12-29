import { expect, it } from 'vitest';
import { integrationDatabaseUrl } from './integration-database.js';

const url = (database: string, host = '127.0.0.1', username = 'print_helper_local') =>
  `postgresql://${username}:test-only@${host}:5432/${database}`;

it('accepts only the local print_helper_integration_test database owned by print_helper_local', () => {
  expect(integrationDatabaseUrl(url('print_helper_integration_test'))).toBe(url('print_helper_integration_test'));
  expect(() => integrationDatabaseUrl(url('print_helper_dev'))).toThrow(/local print_helper_integration_test/);
  expect(() => integrationDatabaseUrl(url('print_helper_test'))).toThrow(/local print_helper_integration_test/);
  expect(() => integrationDatabaseUrl(url('print_helper_integration_test', 'remote.example'))).toThrow(
    /local print_helper_integration_test/,
  );
  expect(() => integrationDatabaseUrl(url('print_helper_integration_test', '127.0.0.1', 'other_user'))).toThrow(
    /local print_helper_integration_test/,
  );
});
it('skips integration setup when TEST_DATABASE_URL is not configured', () => {
  expect(integrationDatabaseUrl(undefined)).toBeUndefined();
});
