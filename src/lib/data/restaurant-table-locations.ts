import type { AdminMenuQuery } from './admin-menus'

export const TABLE_LOCATION_SCHEMA_SQL = `SELECT EXISTS (SELECT 1 FROM information_schema.columns
  WHERE table_schema='public' AND table_name='restaurant_tables' AND column_name='location_id') AS ready`

export async function restaurantTableLocationReady(query: AdminMenuQuery): Promise<boolean> {
  return (await query(TABLE_LOCATION_SCHEMA_SQL)).rows[0]?.ready === true
}
