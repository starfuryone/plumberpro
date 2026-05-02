// services/booking.js — slot formatting & booking helpers.
const { getAvailableSlots, bookSlotAndCreateJob, getPriceRange } = require('../db');

const TZ = process.env.BUSINESS_TIMEZONE || 'America/New_York';

// Returns the YYYY-MM-DD calendar date in the business timezone.
function toBusinessDateString(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

// Renders a slot like "Today 2PM" / "Tomorrow 9AM" / "Tue 1PM" in the business
// timezone. The `slot.date` from Postgres comes back as a JS Date whose UTC
// midnight represents the calendar date stored in the DB; we normalize via the
// YYYY-MM-DD string to avoid TZ-shift bugs near midnight.
function formatSlotLabel(slot) {
  const slotDateStr = typeof slot.date === 'string'
    ? slot.date.slice(0, 10)
    : toBusinessDateString(new Date(slot.date));
  const todayStr = toBusinessDateString(new Date());
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const tomorrowStr = toBusinessDateString(tomorrow);

  let dayLabel;
  if (slotDateStr === todayStr) {
    dayLabel = 'Today';
  } else if (slotDateStr === tomorrowStr) {
    dayLabel = 'Tomorrow';
  } else {
    // Construct an unambiguous Date at noon UTC for that calendar date, then
    // ask Intl for the weekday in the business TZ.
    const d = new Date(`${slotDateStr}T12:00:00Z`);
    dayLabel = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(d);
  }

  const [h] = slot.time_slot.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${dayLabel} ${hour12}${ampm}`;
}

async function offerSlots() {
  const slots = await getAvailableSlots(3);
  if (!slots.length) {
    return {
      slots: [],
      text: "We're fully booked right now — want me to put you on the waitlist?",
    };
  }
  const labels = slots.map((s, i) => `${i + 1}) ${formatSlotLabel(s)}`);
  const text = `We have:\n${labels.join('\n')}\nReply 1, 2, or 3.`;
  return { slots, text };
}

function pickSlotByReply(reply, slots) {
  const trimmed = reply.trim();
  // Numeric pick
  const n = parseInt(trimmed, 10);
  if (!Number.isNaN(n) && n >= 1 && n <= slots.length) return slots[n - 1];
  // Match by label substring (e.g. "Tomorrow 1PM")
  const lower = trimmed.toLowerCase();
  for (const s of slots) {
    if (formatSlotLabel(s).toLowerCase() === lower) return s;
  }
  return null;
}

async function priceLine(jobType) {
  const range = await getPriceRange(jobType || 'general');
  return `$${Number(range.min_price).toFixed(0)}–$${Number(range.max_price).toFixed(0)}`;
}

async function priceTableString() {
  // Compact table for the AI prompt context.
  const types = ['leak', 'clogged_drain', 'toilet', 'water_heater', 'burst_pipe', 'faucet', 'general'];
  const parts = [];
  for (const t of types) {
    parts.push(`${t}: ${await priceLine(t)}`);
  }
  return parts.join('; ');
}

module.exports = {
  formatSlotLabel,
  offerSlots,
  pickSlotByReply,
  priceLine,
  priceTableString,
  bookSlotAndCreateJob,
};
