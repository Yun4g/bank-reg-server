import { assertSeparateTestDatabase } from './db';

describe('integration-test database guard', () => {
  const app = 'postgresql://u:p@db.example.com:5432/postgres';

  it('refuses the application database, even with a schema or search_path option', () => {
    expect(() => assertSeparateTestDatabase(app, app)).toThrow(/same database/);
    expect(() => assertSeparateTestDatabase(`${app}?schema=test&options=-c%20search_path%3Dtest`, app)).toThrow(/same database/);
    expect(() => assertSeparateTestDatabase('postgresql://other:x@DB.example.com/postgres', app)).toThrow(/same database/);
  });

  it('allows a different database or server', () => {
    expect(() => assertSeparateTestDatabase('postgresql://u:p@db.example.com:5432/monitor_test', app)).not.toThrow();
    expect(() => assertSeparateTestDatabase('postgresql://u:p@localhost:5432/postgres', app)).not.toThrow();
    expect(() => assertSeparateTestDatabase('postgresql://u:p@localhost/x', undefined)).not.toThrow();
  });
});
