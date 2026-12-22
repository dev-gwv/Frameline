import { sql, type AnyColumn, type SQL } from 'drizzle-orm'

/** `column IN (ids)` with one bound value however long the list is (D1 allows 100 per statement). */
export const inIds = (column: AnyColumn, ids: readonly string[]): SQL => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`

/**
 * Changes only these keys of a JSON column, in one statement. Reading the whole object, changing it and writing it
 * back let two saves at once undo each other (a new PIN lost to a settings change).
 */
export function jsonSet(column: AnyColumn, patch: Record<string, unknown>): SQL {
  const parts = Object.entries(patch).filter(([, v]) => v !== undefined).map(([k, v]) => sql`, ${`$."${k}"`}, json(${JSON.stringify(v)})`)
  return parts.length ? sql`json_set(${column}${sql.join(parts)})` : sql`${column}`
}
