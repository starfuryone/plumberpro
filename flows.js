// services/flows.js — Conversation state machine.
//
// State graph:
//   idle
//     -> awaiting_name              (if we have no name on file)
//     -> emergency_address
//     -> emergency_issue
//     -> quote_job_type
//     -> quote_offer_book
//     -> booking_select_slot
//     -> booking_address
//     -> closed
//
const ai = require('./ai');
const { offerSlots, pickSlotByReply, priceLine, priceTableString, bookSlotAndCreateJob } = require('./booking');
const { updateCustomerName } = require('../db');

// --- Helpers ---------------------------------------------------------------

function setState(conv, state, patch = {}) {
  conv.state = state;
  conv.context_json = { ...(conv.context_json || {}), ...patch };
}

function transcript(conv) {
  return (conv.context_json?.history || []);
}

function appendHistory(conv, role, content) {
  const h = transcript(conv);
  h.push({ role, content });
  conv.context_json = { ...conv.context_json, history: h.slice(-12) };
}

// --- Flow entry points -----------------------------------------------------

async function startEmergencyFlow(conv) {
  setState(conv, 'emergency_address', { flow: 'emergency', urgency: 'emergency' });
  return "🚨 That sounds urgent. What's your address?";
}

async function startBookingFlow(conv) {
  const { slots, text } = await offerSlots();
  setState(conv, 'booking_select_slot', { flow: 'booking', slots });
  return text;
}

async function handleQuote(message, conv) {
  // Try to pull a job_type from the message.
  const ext = await ai.extract(message);
  const jobType = ext.job_type || 'general';
  const range = await priceLine(jobType);

  setState(conv, 'quote_offer_book', {
    flow: 'quote',
    job_type: jobType,
    last_quote: range,
  });

  const human = jobType === 'general'
    ? `Most jobs run ${range} depending on the situation.`
    : `${jobType.replace('_', ' ')} usually runs ${range}.`;
  return `${human} Want to book a visit, or send a photo for a better estimate?`;
}

// --- Continue flow (per state) --------------------------------------------

async function continueFlow(message, conv, customer) {
  switch (conv.state) {
    case 'awaiting_name': {
      const name = message.trim().slice(0, 80);
      await updateCustomerName(customer.id, name);
      setState(conv, 'idle', { name });
      return `Thanks ${name.split(' ')[0]}. How can we help today?`;
    }

    case 'emergency_address': {
      setState(conv, 'emergency_issue', { address: message.trim() });
      return "Got it. What's the issue — burst pipe, leak, no water, sewage?";
    }

    case 'emergency_issue': {
      const ext = await ai.extract(message);
      const jobType = ext.job_type || 'burst_pipe';
      const ctx = conv.context_json || {};
      const job = await bookSlotAndCreateJob({
        customerId: customer.id,
        jobType,
        address: ctx.address,
        urgency: 'emergency',
        slotId: null,
        notes: `Emergency: ${message.trim()}`,
      });
      setState(conv, 'closed', { last_job_id: job.id });
      return "🚨 Dispatching a plumber now. We'll call you shortly to confirm ETA.";
    }

    case 'quote_offer_book': {
      const m = message.trim().toLowerCase();
      if (/\b(photo|picture|pic|image|send.*photo)\b/.test(m)) {
        setState(conv, 'idle');
        return "Go ahead and send a photo — a technician will review it and follow up with a tighter estimate.";
      }
      const yes = /^(y|yes|sure|ok|okay|please|book|yep|yeah|si|sí)\b/.test(m);
      if (yes) return startBookingFlow(conv);
      if (/\b(no|not now|later)\b/.test(m)) {
        setState(conv, 'idle');
        return "No problem. Message us anytime when you're ready.";
      }
      // Free-text — let AI handle and stay in this state.
      const priceTable = await priceTableString();
      return ai.smartReply({ message, history: transcript(conv), priceTable });
    }

    case 'booking_select_slot': {
      const slots = conv.context_json?.slots || [];
      const picked = pickSlotByReply(message, slots);
      if (!picked) {
        return "Reply 1, 2, or 3 to pick a time slot — or type 'other' for more options.";
      }
      setState(conv, 'booking_address', { selected_slot: picked });
      return "What's the service address?";
    }

    case 'booking_address': {
      const ctx = conv.context_json || {};
      const slot = ctx.selected_slot;
      let job;
      try {
        job = await bookSlotAndCreateJob({
          customerId: customer.id,
          jobType: ctx.job_type || 'general',
          address: message.trim(),
          urgency: ctx.urgency || 'flexible',
          slotId: slot?.id,
        });
      } catch (e) {
        if (e.message === 'SLOT_TAKEN') {
          // Re-offer.
          return startBookingFlow(conv);
        }
        throw e;
      }
      setState(conv, 'closed', { last_job_id: job.id });
      const { formatSlotLabel } = require('./booking');
      // Use the slot returned from inside the booking transaction so the
      // confirmation label always matches what was actually committed.
      return `Booked for ${formatSlotLabel(job.slot || slot)}. We'll text you before arrival.`;
    }

    default: {
      // Fallback: hand control to the AI.
      const priceTable = await priceTableString();
      return ai.smartReply({ message, history: transcript(conv), priceTable });
    }
  }
}

module.exports = {
  startEmergencyFlow,
  startBookingFlow,
  handleQuote,
  continueFlow,
  appendHistory,
  setState,
};
