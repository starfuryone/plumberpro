// db/index.js — Postgres connection + repository helpers.
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
});

pool.on('error', (err) => {
  console.error('[db] unexpected pool error', err);
});

const query = (text, params) => pool.query(text, params);

// ---------- Customers ----------
async function findOrCreateCustomer(phone, name = null) {
  const existing = await query('SELECT * FROM customers WHERE phone = $1', [phone]);
  if (existing.rows.length) return existing.rows[0];

  const inserted = await query(
    'INSERT INTO customers (phone, name) VALUES ($1, $2) RETURNING *',
    [phone, name],
  );
  return inserted.rows[0];
}

async function updateCustomerName(customerId, name) {
  await query('UPDATE customers SET name = $1 WHERE id = $2', [name, customerId]);
}

// ---------- Conversations ----------
// Open = anything not 'closed'. We keep the most recently updated one.
async function getOrCreateConversation(customerId) {
  const open = await query(
    `SELECT * FROM conversations
       WHERE customer_id = $1 AND state <> 'closed'
       ORDER BY updated_at DESC
       LIMIT 1`,
    [customerId],
  );
  if (open.rows.length) {
    // Auto-expire stale sessions (>24h) per the guardrails in the spec.
    const updated = new Date(open.rows[0].updated_at).getTime();
    if (Date.now() - updated > 24 * 60 * 60 * 1000) {
      await query(
        `UPDATE conversations SET state = 'closed', updated_at = NOW() WHERE id = $1`,
        [open.rows[0].id],
      );
    } else {
      return open.rows[0];
    }
  }

  const created = await query(
    `INSERT INTO conversations (customer_id, state, context_json)
       VALUES ($1, 'idle', '{}'::jsonb) RETURNING *`,
    [customerId],
  );
  return created.rows[0];
}

async function saveConversation(conv) {
  await query(
    `UPDATE conversations
        SET state = $1, context_json = $2, updated_at = NOW()
      WHERE id = $3`,
    [conv.state, conv.context_json, conv.id],
  );
}

// ---------- Pricing ----------
async function getPriceRange(jobType) {
  const r = await query(
    'SELECT min_price, max_price FROM pricing_rules WHERE job_type = $1',
    [jobType],
  );
  if (!r.rows.length) {
    const fallback = await query(
      "SELECT min_price, max_price FROM pricing_rules WHERE job_type = 'general'",
    );
    return fallback.rows[0] || { min_price: 80, max_price: 200 };
  }
  return r.rows[0];
}

// ---------- Availability / Jobs ----------
async function getAvailableSlots(limit = 3) {
  const r = await query(
    `SELECT id, date, time_slot
       FROM availability
      WHERE is_booked = FALSE
        AND (date > CURRENT_DATE OR (date = CURRENT_DATE AND time_slot > CURRENT_TIME))
      ORDER BY date ASC, time_slot ASC
      LIMIT $1`,
    [limit],
  );
  return r.rows;
}

async function bookSlotAndCreateJob({ customerId, jobType, address, urgency, slotId, notes }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let scheduledTime = null;
    if (slotId) {
      const slot = await client.query(
        `SELECT id, date, time_slot, is_booked FROM availability WHERE id = $1 FOR UPDATE`,
        [slotId],
      );
      if (!slot.rows.length || slot.rows[0].is_booked) {
        throw new Error('SLOT_TAKEN');
      }
      scheduledTime = `${slot.rows[0].date.toISOString().slice(0, 10)} ${slot.rows[0].time_slot}`;
    }

    const job = await client.query(
      `INSERT INTO jobs (customer_id, type, address, urgency, scheduled_time, status, notes)
         VALUES ($1, $2, $3, $4, $5, 'confirmed', $6) RETURNING *`,
      [customerId, jobType, address, urgency, scheduledTime, notes || null],
    );

    if (slotId) {
      await client.query(
        `UPDATE availability SET is_booked = TRUE, job_id = $1 WHERE id = $2`,
        [job.rows[0].id, slotId],
      );
    }

    await client.query('COMMIT');
    return job.rows[0];
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  query,
  findOrCreateCustomer,
  updateCustomerName,
  getOrCreateConversation,
  saveConversation,
  getPriceRange,
  getAvailableSlots,
  bookSlotAndCreateJob,
};
