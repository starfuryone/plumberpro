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
// Open = anything not 'closed'. The unique partial index on
// (customer_id) WHERE state <> 'closed' guarantees at most one open
// conversation per customer, even under concurrent webhook delivery.
async function getOrCreateConversation(customerId) {
  const open = await query(
    `SELECT * FROM conversations
       WHERE customer_id = $1 AND state <> 'closed'
       ORDER BY updated_at DESC
       LIMIT 1`,
    [customerId],
  );
  if (open.rows.length) {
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

  // ON CONFLICT handles the race where another concurrent request just
  // inserted an open row for this customer; in that case we re-select it.
  const created = await query(
    `INSERT INTO conversations (customer_id, state, context_json)
       VALUES ($1, 'idle', '{}'::jsonb)
       ON CONFLICT (customer_id) WHERE state <> 'closed' DO NOTHING
       RETURNING *`,
    [customerId],
  );
  if (created.rows.length) return created.rows[0];

  const reselected = await query(
    `SELECT * FROM conversations
       WHERE customer_id = $1 AND state <> 'closed'
       ORDER BY updated_at DESC LIMIT 1`,
    [customerId],
  );
  return reselected.rows[0];
}

// Inserts a row in processed_messages; returns true if this is the first time
// we've seen this message_id (i.e. caller should process it), false if it's a
// duplicate that some prior request already handled.
async function markMessageProcessed(messageId) {
  if (!messageId) return true;
  const r = await query(
    `INSERT INTO processed_messages (message_id) VALUES ($1)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING message_id`,
    [messageId],
  );
  return r.rows.length > 0;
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
    let bookedSlot = null;
    if (slotId) {
      const slot = await client.query(
        `SELECT id, date, time_slot, is_booked FROM availability WHERE id = $1 FOR UPDATE`,
        [slotId],
      );
      if (!slot.rows.length || slot.rows[0].is_booked) {
        throw new Error('SLOT_TAKEN');
      }
      bookedSlot = slot.rows[0];
      scheduledTime = `${bookedSlot.date.toISOString().slice(0, 10)} ${bookedSlot.time_slot}`;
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
    // Return the slot row from inside the transaction so callers render the
    // confirmation label from the authoritative booking, not stale state.
    return { ...job.rows[0], slot: bookedSlot };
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
  markMessageProcessed,
  getPriceRange,
  getAvailableSlots,
  bookSlotAndCreateJob,
};
