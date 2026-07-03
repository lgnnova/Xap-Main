import { Pool } from "pg";

export const pool = new Pool({
  host: "localhost",
  port: 5432,
  user: "postgres",
  password: "postgres",
  database: "xap"
});

export async function initDb(): Promise<void> {
  const owner = await pool.query("SELECT id FROM players WHERE id = 1 LIMIT 1");
  if ((owner.rowCount ?? 0) === 0) return;

  const existing = await pool.query(
    "SELECT id FROM games WHERE owner_id = 1 AND name = $1 LIMIT 1",
    ["Baseplate"]
  );

  if ((existing.rowCount ?? 0) === 0) {
    await pool.query(
      `INSERT INTO games (owner_id, name, description)
       VALUES (1, 'Baseplate', 'The default Xap baseplate experience.')`
    );
    console.log("[DB] Seeded game: Baseplate (owner id 1)");
  }
}
