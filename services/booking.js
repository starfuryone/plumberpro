// services/booking.js — slot formatting & booking helpers.
const { getAvailableSlots, bookSlotAndCreateJob, getPriceRange } = require('../db');

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatSlotLabel(slot) {
  const d = new Date(slot.date);
  const day = DAY_NAMES[d.getUTCDay()];
  const [h] = slot.time_slot.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  // Show "Today" / "Tomorrow" when relevant
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const slotDate = new Date(d);
  slotDate.setHours(0, 0, 0, 0);
  const dayDelta = Math.round((slotDate - today) / (1000 * 60 * 60 * 24));
  let dayLabel = day;
  if (dayDelta === 0) dayLabel = 'Today';
  else if (dayDelta === 1) dayLabel = 'Tomorrow';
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
