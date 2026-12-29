/** Restrict database integration tests to the local, disposable test database. */
export function integrationDatabaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Integration tests require the local print_helper_integration_test database.');
  }

  const database = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const username = decodeURIComponent(url.username);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    database !== 'print_helper_integration_test' ||
    username !== 'print_helper_local' ||
    !['localhost', '127.0.0.1', '::1'].includes(host)
  )
    throw new Error('Integration tests require the local print_helper_integration_test database.');

  return value;
}
