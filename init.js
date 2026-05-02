// db/init.js — Run with `npm run db:init`. Applies schema and seeds availability.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool, query } = require('./index');

async function main() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  console.log('[init] applying schema...');
  await query(sql);

  console.log('[init] seeding 7 days of availability slots...');
  const dayHours = [9, 11, 13, 15]; // 9AM, 11AM, 1PM, 3PM
  for (let d = 0; d < 7; d++) {
    const date = new Date();
    date.setDate(date.getDate() + d);
    const dateStr = date.toISOString().slice(0, 10);
    for (const h of dayHours) {
      const time = `${String(h).padStart(2, '0')}:00:00`;
      await query(
        `INSERT INTO availability (date, time_slot, is_booked)
           VALUES ($1, $2, FALSE)
           ON CONFLICT (date, time_slot) DO NOTHING`,
        [dateStr, time],
      );
    }
  }

  console.log('[init] done.');
  await pool.end();
}

main().catch((e) => {
  console.error('[init] FAILED', e);
  process.exit(1);
});
