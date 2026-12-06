/**
 * The rows of a raw `db.execute` result.
 *
 * postgres-js returns the rows as an array. PGlite returns an object with a
 * `rows` property. Code that runs on both goes through here.
 */
export function rowsOf<T = Record<string, unknown>>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  return (result as { rows: T[] }).rows;
}
